const form = document.getElementById('form');
const url = document.getElementById('url');
const selfSigned = document.getElementById('selfsigned');
const statusLine = document.getElementById('status');
const buttons = [document.getElementById('test'), document.getElementById('save')];

function show(text, kind) {
  statusLine.textContent = text;
  statusLine.className = kind || '';
}

async function check() {
  buttons.forEach((b) => (b.disabled = true));
  show('Checking…');
  try {
    const result = await window.setup.test(url.value, selfSigned.checked);
    if (result.ok) show(`Connected to ${result.url}.`, 'ok');
    else show(result.message, 'error');
    return result;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

document.getElementById('test').addEventListener('click', () => void check());

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await check();
  if (result.ok) {
    show('Opening TicketManager…', 'ok');
    await window.setup.save(url.value, selfSigned.checked);
  }
});

window.setup.get().then((config) => {
  url.value = config.serverUrl || '';
  selfSigned.checked = config.trustSelfSigned;
  url.focus();
});
