// TicketManager for Windows.
//
// A small window around the TicketManager web app. On first start it asks for the server
// address (for example http://192.168.1.20:9080 or https://expenses.example.com), checks it,
// remembers it, and then opens the app. "File > Change server address" asks again.
//
// The webcam works for photographing bills: camera access is allowed for the TicketManager
// server only, and a plain http:// office address is treated as secure so the browser lets
// the camera start (browsers normally only allow cameras on https:// or localhost).

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');

/** The server address bundled at build time (TM_SERVER_URL), if any. */
function bundledDefault() {
  const candidates = [
    path.join(process.resourcesPath || '', 'default-server.json'),
    path.join(__dirname, '..', 'build', 'default-server.json'),
  ];
  for (const file of candidates) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (value && typeof value.serverUrl === 'string') return value.serverUrl;
    } catch {
      // not there: try the next one
    }
  }
  return '';
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(config) {
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(config, null, 2));
}

/** "192.168.1.20:9080" -> "http://192.168.1.20:9080". Returns null when it isn't an address. */
function normaliseUrl(input) {
  let text = String(input || '').trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

const config = readConfig();
const serverUrl = normaliseUrl(config.serverUrl) || null;

// Must be set before the app is ready, so a new address takes effect after a restart.
if (serverUrl && serverUrl.startsWith('http://')) {
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', serverUrl);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let setupWindow = null;

const sameServer = (url) => {
  try {
    return serverUrl !== null && new URL(url).origin === serverUrl;
  } catch {
    return false;
  }
};

function openSetup() {
  if (setupWindow) {
    setupWindow.focus();
    return;
  }
  setupWindow = new BrowserWindow({
    width: 560,
    height: 520,
    resizable: false,
    title: 'TicketManager: server address',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    parent: mainWindow ?? undefined,
    modal: Boolean(mainWindow),
    webPreferences: {
      preload: path.join(__dirname, 'setup-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  setupWindow.removeMenu();
  setupWindow.loadFile(path.join(__dirname, 'setup.html'));
  setupWindow.on('closed', () => {
    setupWindow = null;
    if (!mainWindow) app.quit();
  });
}

ipcMain.handle('setup:get', () => ({
  serverUrl: config.serverUrl || bundledDefault(),
  trustSelfSigned: Boolean(config.trustSelfSigned),
}));

ipcMain.handle('setup:test', async (_event, input, trustSelfSigned) => {
  const url = normaliseUrl(input);
  if (!url)
    return { ok: false, message: 'That is not a web address. Try http://192.168.1.20:9080' };
  try {
    // A separate session, so a self-signed certificate is accepted only for this check and
    // only when the person ticked the box.
    const probe = session.fromPartition(`probe-${Date.now()}`);
    const host = new URL(url).hostname;
    probe.setCertificateVerifyProc((request, callback) =>
      callback(trustSelfSigned && request.hostname === host ? 0 : -3),
    );
    const res = await probe.fetch(`${url}/api/v1/health`, { cache: 'no-store' });
    const body = await res.json().catch(() => null);
    if (body && typeof body.status === 'string') return { ok: true, url, status: body.status };
    return {
      ok: false,
      message: `The server answered, but it doesn't look like TicketManager (HTTP ${res.status}).`,
    };
  } catch (error) {
    const text = String(error && error.message ? error.message : error);
    if (/CERT|certificate/i.test(text)) {
      return {
        ok: false,
        message: `This computer doesn't trust the server's certificate yet. If your office uses its own certificate authority, download ${url.replace(/^https:/, 'http:')}/ca.crt, open it, choose Install Certificate > Local Machine > Trusted Root Certification Authorities, then restart TicketManager. For a self-signed certificate, tick the box below instead.`,
      };
    }
    return {
      ok: false,
      message: `Could not reach ${url}. Is the server running and is this computer on the same network?`,
    };
  }
});

ipcMain.handle('setup:save', (_event, input, trustSelfSigned) => {
  const url = normaliseUrl(input);
  if (!url) return false;
  writeConfig({ ...config, serverUrl: url, trustSelfSigned: Boolean(trustSelfSigned) });
  app.relaunch();
  app.exit(0);
  return true;
});

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Change server address…', click: () => openSetup() },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About TicketManager',
          click: () =>
            dialog.showMessageBox({
              type: 'info',
              title: 'About TicketManager',
              message: `TicketManager ${app.getVersion()}`,
              detail: `Server: ${serverUrl ?? 'not set'}\nSCORIGX Innovations Private Limited`,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function allowCameraForServer() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'clipboard-sanitized-write', 'notifications', 'fullscreen']);
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details.requestingUrl || webContents.getURL();
    if (!sameServer(origin) || !allowed.has(permission)) return callback(false);
    // Camera only: the app never needs the microphone.
    if (permission === 'media' && details.mediaTypes && details.mediaTypes.includes('audio')) {
      return callback(false);
    }
    callback(true);
  });
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return sameServer(requestingOrigin) && allowed.has(permission);
  });
}

function openMain() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 360,
    minHeight: 500,
    title: 'TicketManager',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#0b1324',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Links to other sites (WhatsApp, Google Maps, …) open in the normal browser. Pop-ups from the
  // app itself (PDF previews) open in a TicketManager window with the PDF viewer.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || url.startsWith('blob:') || sameServer(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          icon: path.join(__dirname, '..', 'build', 'icon.png'),
          webPreferences: { contextIsolation: true, sandbox: true, plugins: true },
        },
      };
    }
    if (/^(https?|mailto|tel):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (sameServer(url) || url.startsWith('https://accounts.google.com/')) return;
    event.preventDefault();
    if (/^(https?|mailto|tel):/i.test(url)) void shell.openExternal(url);
  });

  mainWindow.webContents.on('did-fail-load', async (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted by a new navigation */) return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'TicketManager',
      message: `Could not open ${serverUrl}`,
      detail: `${description} (${code}).\n\nCheck that the server is running and that this computer is on the same network.`,
      buttons: ['Try again', 'Change server address…', 'Exit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 0) mainWindow.loadURL(url || serverUrl);
    else if (response === 1) openSetup();
    else app.quit();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(serverUrl);
}

/** A self-signed server certificate is accepted only for the chosen server, and only if asked. */
function trustServerCertificate() {
  if (!config.trustSelfSigned || !serverUrl) return;
  const host = new URL(serverUrl).hostname;
  session.defaultSession.setCertificateVerifyProc((request, callback) =>
    callback(request.hostname === host ? 0 : -3),
  );
}

app.on('second-instance', () => {
  const win = mainWindow ?? setupWindow;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  buildMenu();
  trustServerCertificate();
  allowCameraForServer();
  if (serverUrl) openMain();
  else openSetup();
});

app.on('window-all-closed', () => app.quit());
