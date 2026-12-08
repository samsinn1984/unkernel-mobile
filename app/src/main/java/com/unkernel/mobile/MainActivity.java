package com.unkernel.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

import org.json.JSONObject;

public class MainActivity extends Activity {

    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean loaded;
    private boolean pageReady;
    private String lastStatus = "";
    private String pushedProxy;

    private final Runnable proxyTick = new Runnable() {
        @Override
        public void run() {
            if (web != null && pageReady) {
                String proxy = SystemProxy.detect(MainActivity.this);
                if (!proxy.equals(pushedProxy)) {
                    pushedProxy = proxy;
                    web.evaluateJavascript("window.setSystemProxy&&setSystemProxy("
                            + JSONObject.quote(proxy) + ")", null);
                }
            }
            handler.postDelayed(this, 4000);
        }
    };

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (loaded || isFinishing() || isDestroyed()) return;
            int port = NodeService.port;
            if (port > 0) {
                loaded = true;
                web.loadUrl("http://127.0.0.1:" + port + "/");
                return;
            }
            String status = NodeService.status;
            if (!status.equals(lastStatus)) {
                lastStatus = status;
                web.evaluateJavascript("window.setStatus&&setStatus(" + JSONObject.quote(status) + ")", null);
            }
            handler.postDelayed(this, 300);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        }

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0f1117"));
        // Android's autofill popup shows up on long-press and hides the copy
        // menu the page provides for the terminal canvas.
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                // let the next tick hand the page the current Wi-Fi proxy
                pageReady = true;
                pushedProxy = null;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.i("Unkernel", "console: " + message.message()
                        + " (" + message.sourceId() + ":" + message.lineNumber() + ")");
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                        .setNegativeButton(android.R.string.cancel, (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
                if (defaultValue != null) input.setText(defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setView(input)
                        .setPositiveButton(android.R.string.ok,
                                (dialog, which) -> result.confirm(input.getText().toString()))
                        .setNegativeButton(android.R.string.cancel, (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }
        });
        setContentView(web);
        web.loadDataWithBaseURL(null, loadingPage(), "text/html", "utf-8", null);

        Intent intent = new Intent(this, NodeService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
        else startService(intent);

        handler.postDelayed(poll, 200);
        handler.postDelayed(proxyTick, 4000);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(poll);
        handler.removeCallbacks(proxyTick);
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private static String loadingPage() {
        return "<!doctype html><html><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<style>"
                + "html,body{margin:0;height:100%;background:#0f1117;color:#c9d1e0;"
                + "font-family:sans-serif;-webkit-user-select:none}"
                + "body{display:flex;flex-direction:column;align-items:center;justify-content:center}"
                + ".spin{width:34px;height:34px;border:3px solid #2a3244;border-top-color:#4ade80;"
                + "border-radius:50%;animation:s 1s linear infinite;margin-bottom:20px}"
                + "@keyframes s{to{transform:rotate(360deg)}}"
                + "#t{font-size:14px;color:#8b93a7;text-align:center;padding:0 28px;line-height:1.6}"
                + "</style></head><body>"
                + "<div class=\"spin\"></div><div id=\"t\">Starting unkernel\u2026</div>"
                + "<script>function setStatus(s){document.getElementById('t').textContent=s;}</script>"
                + "</body></html>";
    }
}
