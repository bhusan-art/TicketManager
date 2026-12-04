package com.scorigx.ticketmanager;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * TicketManager for Android: the TicketManager web app in a full-screen window.
 *
 * On first start it asks for the server address (for example http://192.168.1.20:9080) and
 * remembers it. Long-press the app icon and pick "Change server address" to change it later.
 *
 * Bills: "Take a photo" opens the phone camera, "choose a file" opens the file picker (with the
 * camera as an extra choice). PDFs and exports open in the phone's own viewer.
 */
public class MainActivity extends Activity {

    private static final String PREFS = "ticketmanager";
    private static final String KEY_SERVER = "server_url";
    private static final String ACTION_CHANGE_SERVER = "com.scorigx.ticketmanager.CHANGE_SERVER";

    private static final int REQ_FILE = 1;
    private static final int REQ_CAMERA = 2;
    private static final int REQ_PERMISSION_CAMERA_CAPTURE = 3;
    private static final int REQ_PERMISSION_CAMERA_WEB = 4;

    private WebView webView;
    private String serverUrl;

    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private File cameraFile;
    private PermissionRequest pendingWebPermission;
    private AlertDialog openDialog;

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        keepClearOfSystemBars(root);
        setUpWebView();

        serverUrl = savedServer();
        if (serverUrl == null || isChangeServer(getIntent())) {
            askForServer(serverUrl);
        } else if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(serverUrl);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (isChangeServer(intent)) askForServer(serverUrl);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    private static boolean isChangeServer(Intent intent) {
        return intent != null && ACTION_CHANGE_SERVER.equals(intent.getAction());
    }

    /** Android 15 draws apps edge to edge: keep the page clear of the status bar and keyboard. */
    private void keepClearOfSystemBars(View root) {
        if (Build.VERSION.SDK_INT < 35) return;
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    // ---------------------------------------------------------------- server address

    private String savedServer() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String url = normalise(prefs.getString(KEY_SERVER, null));
        return url;
    }

    /** "192.168.1.20:9080" becomes "http://192.168.1.20:9080". Null when it isn't an address. */
    static String normalise(String input) {
        if (input == null) return null;
        String text = input.trim();
        if (text.isEmpty()) return null;
        if (!text.matches("(?i)^https?://.*")) text = "http://" + text;
        try {
            URL url = new URL(text);
            if (url.getHost() == null || url.getHost().isEmpty()) return null;
            String port = url.getPort() == -1 ? "" : ":" + url.getPort();
            return url.getProtocol().toLowerCase(Locale.ROOT) + "://" + url.getHost() + port;
        } catch (Exception e) {
            return null;
        }
    }

    private void askForServer(String current) {
        if (openDialog != null && openDialog.isShowing()) return;
        int pad = dp(20);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, dp(8), pad, 0);

        TextView help = new TextView(this);
        help.setText("Type the address you open TicketManager with in the browser, for example "
                + "http://192.168.1.20:9080 on the office Wi-Fi, or https://expenses.yourcompany.com");
        box.addView(help);

        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        input.setSingleLine(true);
        input.setHint("http://192.168.1.20:9080");
        String prefill = current != null ? current : BuildConfig.DEFAULT_SERVER_URL;
        input.setText(prefill);
        input.setSelection(input.getText().length());
        box.addView(input);

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("TicketManager server")
                .setView(box)
                .setCancelable(current != null)
                .setPositiveButton("Connect", null);
        if (current != null) builder.setNegativeButton("Cancel", null);
        AlertDialog dialog = builder.create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(v -> {
                    String url = normalise(input.getText().toString());
                    if (url == null) {
                        input.setError("That is not a web address");
                        return;
                    }
                    checkServer(url, dialog);
                }));
        input.setOnEditorActionListener((v, actionId, event) -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            return true;
        });
        openDialog = dialog;
        dialog.show();
    }

    /** True when the server's certificate isn't trusted (rather than the connection failing). */
    private static boolean isTrustProblem(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof java.security.cert.CertificateException
                    || t instanceof java.security.cert.CertPathValidatorException) return true;
        }
        return false;
    }

    /** Calls /api/v1/health so a typo is caught before the address is saved. */
    private void checkServer(String url, AlertDialog dialog) {
        Toast.makeText(this, "Checking " + url + "…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            String problem = null;
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(url + "/api/v1/health").openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                int code = conn.getResponseCode();
                java.io.InputStream body = code < 400 ? conn.getInputStream() : conn.getErrorStream();
                String text = body == null ? "" : new String(readAll(body), "UTF-8");
                if (!text.contains("\"status\"")) {
                    problem = "The server answered, but it doesn't look like TicketManager (HTTP " + code + ").";
                }
            } catch (javax.net.ssl.SSLPeerUnverifiedException e) {
                problem = "The server's certificate is for a different name than " + url
                        + ". Use the address your admin gave you.";
            } catch (javax.net.ssl.SSLException e) {
                if (isTrustProblem(e)) {
                    problem = "This phone doesn't trust the server's certificate yet. Open "
                            + url.replaceFirst("^https://", "http://") + "/ca.crt in Chrome, then "
                            + "Settings > Security > Encryption & credentials > Install a certificate "
                            + "> CA certificate, and try again.";
                } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    // Android 9 and older can't check a TLS 1.3-only server from here, but the
                    // app's web view (kept up to date by Play Store) can, so go ahead.
                    problem = null;
                } else {
                    problem = "Could not make a secure connection to " + url + ". Ask your admin "
                            + "to check the server's HTTPS settings.";
                }
            } catch (IOException e) {
                problem = "Could not reach " + url + ". Is the server running, and is the phone on "
                        + "the same Wi-Fi as the server?";
            }
            final String error = problem;
            new Handler(Looper.getMainLooper()).post(() -> {
                if (error == null) {
                    useServer(url);
                    dialog.dismiss();
                } else {
                    new AlertDialog.Builder(this)
                            .setTitle("Can't connect")
                            .setMessage(error)
                            .setPositiveButton("Edit address", null)
                            .setNegativeButton("Use it anyway", (d, w) -> {
                                useServer(url);
                                dialog.dismiss();
                            })
                            .show();
                }
            });
        }).start();
    }

    private void useServer(String url) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_SERVER, url).apply();
        boolean changed = !url.equals(serverUrl);
        serverUrl = url;
        if (changed) webView.clearHistory();
        webView.loadUrl(url);
    }

    // ---------------------------------------------------------------- web view

    private void setUpWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + " TicketManagerAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        webView.addJavascriptInterface(new Bridge(), "TicketManagerApp");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isOurServer(uri.toString()) || "blob".equals(uri.getScheme())) return false;
                openOutside(uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (isOurServer(url)) view.evaluateJavascript(SAVE_BLOBS_SCRIPT, null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                showLoadError(String.valueOf(error.getDescription()));
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                if (params.isCaptureEnabled()) {
                    withCameraPermission(REQ_PERMISSION_CAMERA_CAPTURE, MainActivity.this::openCamera);
                } else {
                    openPicker(params);
                }
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> answerWebPermission(request));
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, length) -> {
            if (url.startsWith("blob:")) {
                // Normally caught by SAVE_BLOBS_SCRIPT; this is the fallback.
                webView.evaluateJavascript("window.__tmSaveBlob && window.__tmSaveBlob("
                        + quote(url) + "," + quote(URLUtil.guessFileName(url, contentDisposition, mimeType))
                        + ")", null);
                return;
            }
            try {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                req.addRequestHeader("cookie", CookieManager.getInstance().getCookie(url));
                req.addRequestHeader("User-Agent", userAgent);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                        URLUtil.guessFileName(url, contentDisposition, mimeType));
                ((DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE)).enqueue(req);
                Toast.makeText(this, "Downloading…", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                openOutside(Uri.parse(url));
            }
        });
    }

    private boolean isOurServer(String url) {
        if (serverUrl == null || url == null) return false;
        return url.equals(serverUrl) || url.startsWith(serverUrl + "/") || url.startsWith(serverUrl + "?");
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show();
        }
    }

    private void showLoadError(String description) {
        if (openDialog != null && openDialog.isShowing()) return;
        openDialog = new AlertDialog.Builder(this)
                .setTitle("Can't open TicketManager")
                .setMessage("Could not reach " + serverUrl + " (" + description + ").\n\n"
                        + "Check that the server is running and that the phone is on the same "
                        + "network as the server.")
                .setPositiveButton("Try again", (d, w) -> webView.loadUrl(serverUrl))
                .setNeutralButton("Change server", (d, w) -> new Handler(Looper.getMainLooper())
                        .post(() -> askForServer(serverUrl)))
                .setCancelable(false)
                .show();
    }

    // ---------------------------------------------------------------- camera and files

    private void withCameraPermission(int requestCode, Runnable then) {
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            then.run();
        } else {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, requestCode);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQ_PERMISSION_CAMERA_CAPTURE) {
            if (granted) openCamera();
            else {
                cameraDenied();
                finishFileChoice(null);
            }
        } else if (requestCode == REQ_PERMISSION_CAMERA_WEB && pendingWebPermission != null) {
            if (granted) pendingWebPermission.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else {
                pendingWebPermission.deny();
                cameraDenied();
            }
            pendingWebPermission = null;
        }
    }

    private void cameraDenied() {
        Toast.makeText(this, "Camera permission is off. Turn it on in Settings > Apps > "
                + "TicketManager > Permissions, or choose a file instead.", Toast.LENGTH_LONG).show();
    }

    /** The web page asked for the camera (the in-app webcam window). Camera only, never the mic. */
    private void answerWebPermission(PermissionRequest request) {
        boolean wantsVideo = false;
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsVideo = true;
        }
        if (!wantsVideo || !isOurServer(request.getOrigin().toString().replaceAll("/$", ""))) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            pendingWebPermission = request;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_PERMISSION_CAMERA_WEB);
        }
    }

    private Intent cameraIntent() {
        try {
            File dir = new File(getCacheDir(), "camera");
            if (!dir.isDirectory() && !dir.mkdirs()) return null;
            String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
            cameraFile = new File(dir, "bill-" + stamp + ".jpg");
            cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".files", cameraFile);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
            intent.setClipData(ClipData.newRawUri("bill", cameraUri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return intent;
        } catch (Exception e) {
            return null;
        }
    }

    private void openCamera() {
        Intent intent = cameraIntent();
        try {
            if (intent == null) throw new ActivityNotFoundException();
            startActivityForResult(intent, REQ_CAMERA);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No camera app found", Toast.LENGTH_SHORT).show();
            finishFileChoice(null);
        }
    }

    private void openPicker(WebChromeClient.FileChooserParams params) {
        List<String> mimes = new ArrayList<>();
        for (String type : params.getAcceptTypes()) {
            if (type == null) continue;
            for (String part : type.split(",")) {
                String t = part.trim();
                if (t.isEmpty()) continue;
                if (t.startsWith(".")) {
                    String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.substring(1));
                    if (m != null) mimes.add(m);
                } else {
                    mimes.add(t);
                }
            }
        }
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.setType(mimes.size() == 1 ? mimes.get(0) : "*/*");
        if (mimes.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
        if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        Intent chooser = Intent.createChooser(pick, "Add a bill");
        boolean imagesAllowed = mimes.isEmpty();
        for (String m : mimes) if (m.startsWith("image/")) imagesAllowed = true;
        cameraFile = null;
        cameraUri = null;
        // The camera is offered beside the file picker once camera access has been given.
        if (imagesAllowed && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            Intent camera = cameraIntent();
            if (camera != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camera});
        }
        try {
            startActivityForResult(chooser, REQ_FILE);
        } catch (ActivityNotFoundException e) {
            finishFileChoice(null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_CAMERA) {
            finishFileChoice(resultCode == RESULT_OK && cameraHasPhoto() ? new Uri[]{cameraUri} : null);
        } else if (requestCode == REQ_FILE) {
            if (resultCode != RESULT_OK) {
                finishFileChoice(null);
            } else if ((data == null || (data.getData() == null && data.getClipData() == null)) && cameraHasPhoto()) {
                finishFileChoice(new Uri[]{cameraUri});
            } else if (data != null && data.getClipData() != null) {
                ClipData clip = data.getClipData();
                Uri[] uris = new Uri[clip.getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
                finishFileChoice(uris);
            } else if (data != null && data.getData() != null) {
                finishFileChoice(new Uri[]{data.getData()});
            } else {
                finishFileChoice(null);
            }
        }
    }

    private boolean cameraHasPhoto() {
        return cameraFile != null && cameraFile.exists() && cameraFile.length() > 0;
    }

    private void finishFileChoice(Uri[] result) {
        if (fileCallback != null) fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    // ---------------------------------------------------------------- PDFs and exports

    /**
     * The web app makes PDFs and CSV exports in the page (blob: links), which Android's download
     * manager can't fetch. This script hands them to the app, which opens them in the phone's
     * own viewer (from where they can be saved or shared).
     */
    private static final String SAVE_BLOBS_SCRIPT = "(function(){"
            + "if(window.__tmSaveBlob)return;"
            // Remember the blobs the page makes, so they can be handed over without fetching
            // (the page's security policy doesn't allow fetching blob: addresses).
            + "var blobs={};var make=URL.createObjectURL;"
            + "URL.createObjectURL=function(o){var u=make.apply(URL,arguments);try{blobs[u]=o;}catch(e){}return u;};"
            + "var send=function(b,name){var fr=new FileReader();fr.onload=function(){"
            + "TicketManagerApp.saveFile(String(fr.result).split(',')[1]||'',b.type||'application/octet-stream',name||'file');};"
            + "fr.readAsDataURL(b);};"
            + "window.__tmSaveBlob=function(url,name){var b=blobs[url];"
            + "if(b){send(b,name);return;}"
            + "fetch(url).then(function(r){return r.blob();}).then(function(x){send(x,name);});};"
            + "var click=HTMLAnchorElement.prototype.click;"
            + "HTMLAnchorElement.prototype.click=function(){"
            + "if(this.href&&this.href.indexOf('blob:')===0){window.__tmSaveBlob(this.href,this.download||'file');return;}"
            + "return click.apply(this,arguments);};"
            // An empty pop-up (used to show a PDF in a new tab) can't work in a phone app; returning
            // null makes the page download the file instead, which then opens in the PDF viewer.
            + "var open=window.open;"
            + "window.open=function(u){if(!u||u==='about:blank')return null;return open.apply(window,arguments);};"
            + "})();";

    private static String quote(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    private final class Bridge {
        @JavascriptInterface
        public void saveFile(String base64, String mimeType, String name) {
            runOnUiThread(() -> {
                if (!isOurServer(webView.getUrl())) return;
                try {
                    File dir = new File(getCacheDir(), "files");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
                    String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                    File file = new File(dir, safe);
                    try (FileOutputStream out = new FileOutputStream(file)) {
                        out.write(Base64.decode(base64, Base64.DEFAULT));
                    }
                    Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", file);
                    Intent view = new Intent(Intent.ACTION_VIEW);
                    view.setDataAndType(uri, mimeType);
                    view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(view, safe));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Could not open the file", Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    // ---------------------------------------------------------------- helpers

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static byte[] readAll(java.io.InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toByteArray();
    }
}
