package com.mynote.notes;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final String WEB_BACK_SCRIPT =
        "!document.dispatchEvent(new Event('backbutton', { cancelable: true }))";

    private volatile int safeTopDp = 0;
    private volatile int safeBottomDp = 0;
    private volatile int imeBottomDp = 0;
    private volatile boolean lightBars = true;
    private Object pendingWebBack;
    private final OnBackPressedCallback webBackCallback = new OnBackPressedCallback(true) {
        @Override
        public void handleOnBackPressed() {
            dispatchWebBack();
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MynoteNativePlugin.class);
        super.onCreate(savedInstanceState);
        enableEdgeToEdgeDisplay();
        if (getBridge() != null) {
            if (getBridge().getWebView() != null) {
                getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
            }
            getOnBackPressedDispatcher().addCallback(this, webBackCallback);
        }
        MynoteNativePlugin.recordOAuthIntent(getIntent());
        MynoteNativePlugin.recordShareIntent(this, getIntent());
    }

    @Override
    public void onResume() {
        super.onResume();
        applySystemBarsStyle(!lightBars);
        pushSafeAreaInsetsToWebView();
    }

    public int getSafeTopDp() {
        return safeTopDp;
    }

    public int getSafeBottomDp() {
        return safeBottomDp;
    }

    public int getImeBottomDp() {
        return imeBottomDp;
    }

    public void applySystemBarsStyle(boolean darkTheme) {
        lightBars = !darkTheme;
        Window window = getWindow();
        if (window == null) return;
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        View decor = window.getDecorView();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!darkTheme);
            controller.setAppearanceLightNavigationBars(!darkTheme);
        }
    }

    private void enableEdgeToEdgeDisplay() {
        Window window = getWindow();
        if (window == null) return;
        WindowCompat.setDecorFitsSystemWindows(window, false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }
        applySystemBarsStyle(false);

        View decor = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            float density = Math.max(1f, getResources().getDisplayMetrics().density);
            Insets topInsets = insets.getInsets(WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout());
            Insets navInsets = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
            Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());

            safeTopDp = Math.round(topInsets.top / density);
            safeBottomDp = Math.round(navInsets.bottom / density);
            imeBottomDp = Math.round(imeInsets.bottom / density);
            pushSafeAreaInsetsToWebView();
            return insets;
        });
        ViewCompat.requestApplyInsets(decor);
    }

    public void pushSafeAreaInsetsToWebView() {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        final String js = String.format(
            Locale.ROOT,
            "(function(){var d=document.documentElement;if(!d)return;var r=d.style;r.setProperty('--android-safe-top','%dpx');r.setProperty('--android-safe-bottom','%dpx');r.setProperty('--android-ime-bottom','%dpx');window.dispatchEvent(new Event('mynote:android-insets'));})();",
            safeTopDp,
            safeBottomDp,
            imeBottomDp
        );
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    @Override
    public void onPause() {
        // A WebView response from before an activity switch must not navigate on return.
        pendingWebBack = null;
        super.onPause();
    }

    private void dispatchWebBack() {
        // Repeated presses during an in-flight WebView decision must not close extra layers.
        if (pendingWebBack != null || isFinishing() || isDestroyed()) return;

        WebView webView = getBridge().getWebView();
        if (webView == null) {
            dispatchNativeBack();
            return;
        }

        Object request = new Object();
        pendingWebBack = request;
        webView.evaluateJavascript(WEB_BACK_SCRIPT, handled -> {
            if (pendingWebBack != request) return;
            pendingWebBack = null;
            if (!"true".equals(handled) && !isFinishing() && !isDestroyed() && hasWindowFocus()) {
                dispatchNativeBack();
            }
        });
    }

    private void dispatchNativeBack() {
        // Skip only our handler; preserve the remaining AndroidX stack and platform fallback.
        webBackCallback.setEnabled(false);
        try {
            getOnBackPressedDispatcher().onBackPressed();
        } finally {
            webBackCallback.setEnabled(true);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        MynoteNativePlugin.recordOAuthIntent(intent);
        MynoteNativePlugin.recordShareIntent(this, intent);
    }
}
