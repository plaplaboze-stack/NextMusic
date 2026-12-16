package com.pulsemusic.host;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.media.*;
import android.os.*;
import android.util.Rational;
import android.view.View;
import android.webkit.*;
import android.widget.FrameLayout;
import java.lang.ref.WeakReference;
import java.util.*;

public class MainActivity extends Activity {
    private static WeakReference<MainActivity> instanceRef;
    private FrameLayout rootLayout;
    private WebView webView;
    private WebView activePopup;
    private volatile boolean isPlaying = false;

    public static void dispatchJs(final String fn) {
        MainActivity act = instanceRef != null ? instanceRef.get() : null;
        if (act != null && act.webView != null) act.webView.post(() -> act.webView.evaluateJavascript("if(typeof window." + fn + "==='function') window." + fn + "();", null));
    }

    private class MediaWebView extends WebView {
        public MediaWebView(Context c) { super(c); }
        @Override protected void onWindowVisibilityChanged(int visibility) { super.onWindowVisibilityChanged(View.VISIBLE); }
    }

    private class PulseBridge {
        @JavascriptInterface public void syncState(final String title, final String artist, final boolean playing) {
            isPlaying = playing;
            if (MediaKeepAliveService.isNativeActive()) return;
            startService(new Intent(MainActivity.this, MediaKeepAliveService.class).setAction(MediaKeepAliveService.ACTION_UPDATE).putExtra("title", title).putExtra("artist", artist).putExtra("playing", playing));
        }
        @JavascriptInterface public String getYtCookies() {
            try {
                String c1 = CookieManager.getInstance().getCookie("https://music.youtube.com");
                String c2 = CookieManager.getInstance().getCookie("https://www.youtube.com");
                if (c1 != null && !c1.isEmpty()) return c1;
                return c2 != null ? c2 : "";
            } catch (Throwable ignored) { return ""; }
        }
        @JavascriptInterface public void openYtMusicLogin() {
            runOnUiThread(() -> {
                final WebView popup = new WebView(MainActivity.this);
                popup.setBackgroundColor(Color.parseColor("#07070a"));
                WebSettings pws = popup.getSettings();
                pws.setJavaScriptEnabled(true); pws.setDomStorageEnabled(true); pws.setDatabaseEnabled(true);
                pws.setUserAgentString(pws.getUserAgentString().replace("; wv", ""));
                CookieManager.getInstance().setAcceptCookie(true);
                CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true);
                popup.setWebViewClient(new WebViewClient() {
                    @Override public void onPageFinished(WebView view, String url) {
                        CookieManager.getInstance().flush();
                        if (url != null && url.startsWith("https://music.youtube.com")) {
                            String ck = getYtCookies();
                            if (ck.contains("SAPISID")) {
                                closePopup(popup);
                                MainActivity.dispatchJs("__onYtMusicCookiesReady");
                            }
                        }
                    }
                });
                activePopup = popup;
                rootLayout.addView(popup, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                popup.loadUrl("https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com%2F");
            });
        }
    }

    private void closePopup(final WebView p) {
        if (p == null) return;
        rootLayout.removeView(p);
        if (activePopup == p) activePopup = null;
        p.destroy();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instanceRef = new WeakReference<>(this);
        LocalServer.ensureStarted(this);

        List<String> perms = new ArrayList<>();
        // RECORD_AUDIO jest wymagane przez android.media.audiofx.Visualizer (real-time FFT na przycisku play).
        // Wczesniej manifest je deklarowal, ale nikt o nie nie prosil -> hasHardwareVis zawsze false
        // i animacja spadala na offline spec_b64 (analiza ~15s po starcie utworu).
        if (checkSelfPermission("android.permission.RECORD_AUDIO") != 0) perms.add("android.permission.RECORD_AUDIO");
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != 0) perms.add("android.permission.POST_NOTIFICATIONS");
            if (checkSelfPermission("android.permission.READ_MEDIA_AUDIO") != 0) perms.add("android.permission.READ_MEDIA_AUDIO");
        } else if (checkSelfPermission("android.permission.READ_EXTERNAL_STORAGE") != 0) perms.add("android.permission.READ_EXTERNAL_STORAGE");
        if (!perms.isEmpty()) {
            // UX (P0 #22): najpierw wytlumacz po co RECORD_AUDIO, dopiero potem systemowy dialog.
            boolean needRationale = checkSelfPermission("android.permission.RECORD_AUDIO") != 0
                && !getSharedPreferences("pm_prefs", MODE_PRIVATE).getBoolean("record_audio_rationale_shown", false);
            if (needRationale) {
                getSharedPreferences("pm_prefs", MODE_PRIVATE).edit().putBoolean("record_audio_rationale_shown", true).apply();
                new AlertDialog.Builder(this)
                    .setTitle("Analiza widma na żywo")
                    .setMessage("NextMusic prosi o mikrofon tylko po to, żeby narysować równoczesne słupki FFT na przycisku Odtwarzaj (Android Visualizer API wymaga tego uprawnienia). Nic nie jest nagrywane ani wysyłane.")
                    .setPositiveButton("OK", (d, w) -> requestPermissions(perms.toArray(new String[0]), 101))
                    .setNegativeButton("Pomiń", (d, w) -> {
                        perms.remove("android.permission.RECORD_AUDIO");
                        if (!perms.isEmpty()) requestPermissions(perms.toArray(new String[0]), 101);
                    })
                    .show();
            } else {
                requestPermissions(perms.toArray(new String[0]), 101);
            }
        }

        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (Build.VERSION.SDK_INT >= 29 && am != null) try { am.setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL); } catch (Throwable ignored) {}

        Intent svc = new Intent(this, MediaKeepAliveService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#07070a"));

        webView = new MediaWebView(this);
        webView.clearCache(true);
        webView.setBackgroundColor(Color.parseColor("#07070a"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true); ws.setDomStorageEnabled(true); ws.setDatabaseEnabled(true);
        ws.setSupportMultipleWindows(true); ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setMediaPlaybackRequiresUserGesture(false); ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUserAgentString(ws.getUserAgentString().replace("; wv", ""));

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new PulseBridge(), "PulseNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) { CookieManager.getInstance().flush(); }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                final WebView popup = new WebView(MainActivity.this);
                popup.setBackgroundColor(Color.parseColor("#07070a"));
                WebSettings pws = popup.getSettings();
                pws.setJavaScriptEnabled(true); pws.setDomStorageEnabled(true); pws.setDatabaseEnabled(true);
                pws.setSupportMultipleWindows(true); pws.setJavaScriptCanOpenWindowsAutomatically(true);
                pws.setUserAgentString(pws.getUserAgentString().replace("; wv", ""));
                CookieManager.getInstance().setAcceptCookie(true);
                CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true);
                popup.setWebViewClient(new WebViewClient());
                popup.setWebChromeClient(new WebChromeClient() {
                    @Override public void onCloseWindow(WebView window) { closePopup(popup); }
                });
                activePopup = popup;
                rootLayout.addView(popup, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(popup);
                resultMsg.sendToTarget();
                return true;
            }
        });

        rootLayout.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(rootLayout);
        sMediaWebView = new java.lang.ref.WeakReference<>(webView);
        webView.addJavascriptInterface(new PulseMediaBridge(), "PulseAndroidMedia");
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 701);
        }
        webView.loadUrl("http://localhost:8000");
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == 101 || requestCode == 701) {
            try { MediaKeepAliveService.tryReattachVisualizer(); } catch (Throwable ignored) {}
        }
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (isPlaying && activePopup == null && Build.VERSION.SDK_INT >= 26) try { enterPictureInPictureMode(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16, 9)).build()); } catch (Throwable ignored) {}
    }
    @Override public void onBackPressed() {
        if (activePopup != null) { if (activePopup.canGoBack()) activePopup.goBack(); else closePopup(activePopup); return; }
        if (webView != null && webView.canGoBack()) webView.goBack(); else moveTaskToBack(true);
    }
    @Override protected void onPause() { CookieManager.getInstance().flush(); super.onPause(); }
    @Override protected void onDestroy() { if (isFinishing()) stopService(new Intent(this, MediaKeepAliveService.class)); super.onDestroy(); }

    private static java.lang.ref.WeakReference<android.webkit.WebView> sMediaWebView;

    public static void sendMediaCommand(final String cmd, final long seekMs) {
        final android.webkit.WebView wv = sMediaWebView != null ? sMediaWebView.get() : null;
        if (wv == null) return;
        wv.post(() -> wv.evaluateJavascript(
            "window.__onNativeMediaCmd && window.__onNativeMediaCmd('" + cmd + "'," + seekMs + ");",
            null
        ));
    }

    public class PulseMediaBridge {
        @android.webkit.JavascriptInterface
        public void updateMedia(String title, String artist, String thumb, boolean playing, long durationMs, long positionMs) {
            if (MediaKeepAliveService.isNativeActive()) return;
            try {
                android.content.Intent i = new android.content.Intent(MainActivity.this, MediaNotificationService.class);
                i.setAction(MediaNotificationService.ACTION_UPDATE);
                i.putExtra("title", title != null ? title : "");
                i.putExtra("artist", artist != null ? artist : "");
                i.putExtra("thumb", thumb != null ? thumb : "");
                i.putExtra("playing", playing);
                i.putExtra("duration", durationMs);
                i.putExtra("position", positionMs);
                if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(i);
                else startService(i);
            } catch (Exception ignored) {}
        }
    }

}