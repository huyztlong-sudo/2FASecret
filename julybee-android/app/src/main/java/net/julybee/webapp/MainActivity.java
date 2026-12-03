package net.julybee.webapp;

import android.Manifest;
import android.app.Activity;
import android.app.Dialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.HashMap;

/**
 * A small, dependency-free WebView shell for https://julybee.net/.
 *
 * The app deliberately exposes no JavaScript bridge. Downloads, file uploads,
 * external URL schemes and full-screen video are handled natively.
 */
public final class MainActivity extends Activity {
    private static final String HOME_URL = "https://julybee.net/";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int STORAGE_PERMISSION_REQUEST = 1002;

    private final HashMap<WebView, Dialog> popupDialogs = new HashMap<>();

    private FrameLayout rootLayout;
    private FrameLayout fullscreenContainer;
    private WebView webView;
    private ProgressBar progressBar;
    private View errorView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private PendingDownload pendingDownload;
    private String lastFailedUrl;
    private int savedSystemUiVisibility;
    private boolean errorVisible;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.parseColor("#0F172A"));
        getWindow().setNavigationBarColor(Color.parseColor("#0F172A"));
        WebView.setWebContentsDebuggingEnabled(false);

        setContentView(buildUi());

        webView = new WebView(this);
        setupMainWebView(webView);
        rootLayout.addView(webView, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        if (savedInstanceState == null
                || webView.restoreState(savedInstanceState) == null) {
            loadHome();
        }
    }

    private View buildUi() {
        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#0F172A"));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgressTintList(ColorStateList.valueOf(Color.parseColor("#FBBF24")));
        rootLayout.addView(progressBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP));

        errorView = buildErrorView();
        errorView.setVisibility(View.GONE);
        rootLayout.addView(errorView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        fullscreenContainer = new FrameLayout(this);
        fullscreenContainer.setBackgroundColor(Color.BLACK);
        fullscreenContainer.setVisibility(View.GONE);
        rootLayout.addView(fullscreenContainer, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        return rootLayout;
    }

    private View buildErrorView() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setPadding(dp(32), dp(32), dp(32), dp(32));
        layout.setBackgroundColor(Color.parseColor("#0F172A"));

        TextView title = new TextView(this);
        title.setText(R.string.loading_error_title);
        title.setTextColor(Color.WHITE);
        title.setTextSize(23);
        title.setGravity(Gravity.CENTER);
        title.setTypeface(title.getTypeface(), Typeface.BOLD);
        layout.addView(title, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView message = new TextView(this);
        message.setText(R.string.loading_error_message);
        message.setTextColor(Color.parseColor("#CBD5E1"));
        message.setTextSize(16);
        message.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams messageParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        messageParams.topMargin = dp(10);
        layout.addView(message, messageParams);

        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                retryLoad();
            }
        });
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        retryParams.topMargin = dp(24);
        layout.addView(retry, retryParams);

        return layout;
    }

    private void setupMainWebView(WebView target) {
        applyWebSettings(target, true);
        target.setWebViewClient(new MainWebViewClient());
        target.setWebChromeClient(new MainWebChromeClient());
        target.setDownloadListener(new android.webkit.DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent,
                                        String contentDisposition, String mimeType,
                                        long contentLength) {
                queueDownload(url, userAgent, contentDisposition, mimeType);
            }
        });
    }

    private void applyWebSettings(WebView target, boolean allowMultipleWindows) {
        WebSettings settings = target.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        // Content URIs returned by the system file picker must remain readable.
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDefaultTextEncodingName("UTF-8");
        settings.setSupportMultipleWindows(allowMultipleWindows);
        settings.setJavaScriptCanOpenWindowsAutomatically(allowMultipleWindows);
        if (Build.VERSION.SDK_INT >= 26) {
            settings.setSafeBrowsingEnabled(true);
        }

        // Some login providers reject the default WebView user-agent token.
        String userAgent = settings.getUserAgentString();
        if (userAgent != null) {
            settings.setUserAgentString(userAgent
                    .replace("; wv", "")
                    .replace("Version/4.0 ", ""));
        }

        target.setScrollBarStyle(View.SCROLLBARS_INSIDE_OVERLAY);
        target.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        target.setBackgroundColor(Color.parseColor("#0F172A"));

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(target, true);
    }

    private void loadHome() {
        lastFailedUrl = null;
        showError(false);
        if (webView != null) {
            webView.loadUrl(HOME_URL);
        }
    }

    private void retryLoad() {
        showError(false);
        if (webView == null) {
            return;
        }
        String target = lastFailedUrl != null ? lastFailedUrl : HOME_URL;
        lastFailedUrl = null;
        webView.loadUrl(target);
    }

    private void showError(boolean show) {
        errorVisible = show;
        if (errorView != null) {
            errorView.setVisibility(show ? View.VISIBLE : View.GONE);
        }
        if (webView != null) {
            webView.setVisibility(show ? View.INVISIBLE : View.VISIBLE);
        }
        if (progressBar != null && show) {
            progressBar.setVisibility(View.GONE);
        }
    }

    private boolean handleUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme == null) {
            return false;
        }
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)
                || "about".equalsIgnoreCase(scheme) || "data".equalsIgnoreCase(scheme)
                || "blob".equalsIgnoreCase(scheme)) {
            return false;
        }
        openExternal(uri);
        return true;
    }

    private void openExternal(Uri uri) {
        try {
            Intent intent;
            if ("intent".equalsIgnoreCase(uri.getScheme())) {
                intent = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
            } else {
                intent = new Intent(Intent.ACTION_VIEW, uri);
            }
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException exception) {
            toast(getString(R.string.download_failed));
        } catch (Exception exception) {
            toast(getString(R.string.download_failed));
        }
    }

    private void queueDownload(String url, String userAgent,
                              String contentDisposition, String mimeType) {
        if (url == null) {
            return;
        }
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            toast(getString(R.string.download_failed));
            return;
        }

        PendingDownload download = new PendingDownload(
                url, userAgent, contentDisposition, mimeType);
        if (Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = download;
            requestPermissions(
                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    STORAGE_PERMISSION_REQUEST);
            return;
        }
        startDownload(download);
    }

    private void startDownload(PendingDownload download) {
        try {
            String fileName = URLUtil.guessFileName(
                    download.url, download.contentDisposition, download.mimeType);
            fileName = fileName.replace('/', '_').replace('\\', '_');

            DownloadManager.Request request = new DownloadManager.Request(
                    Uri.parse(download.url));
            request.setTitle(fileName);
            request.setDescription("JulyBee");
            request.setMimeType(download.mimeType != null
                    ? download.mimeType : "application/octet-stream");
            request.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS, "JulyBee/" + fileName);
            request.allowScanningByMediaScanner();
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(true);
            if (download.userAgent != null) {
                request.addRequestHeader("User-Agent", download.userAgent);
            }
            String cookies = CookieManager.getInstance().getCookie(download.url);
            if (cookies != null) {
                request.addRequestHeader("Cookie", cookies);
            }

            DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (manager == null) {
                throw new IllegalStateException("DownloadManager unavailable");
            }
            manager.enqueue(request);
            toast(getString(R.string.downloading));
        } catch (Exception exception) {
            toast(getString(R.string.download_failed));
        }
    }

    private boolean showFileChooser(ValueCallback<Uri[]> callback,
                                    WebChromeClient.FileChooserParams params) {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
        }
        filePathCallback = callback;

        Intent intent = null;
        try {
            intent = params.createIntent();
        } catch (Exception ignored) {
            // Fall through to a generic file picker.
        }
        if (intent == null) {
            intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.setType("*/*");
        }
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        try {
            startActivityForResult(
                    Intent.createChooser(intent, getString(R.string.choose_file)),
                    FILE_CHOOSER_REQUEST);
        } catch (ActivityNotFoundException exception) {
            filePathCallback = null;
            callback.onReceiveValue(null);
            toast(getString(R.string.download_failed));
            return false;
        }
        return true;
    }

    private boolean openPopup(Message resultMessage) {
        final Dialog dialog = new Dialog(this, android.R.style.Theme_Material_NoActionBar);
        FrameLayout container = new FrameLayout(this);
        container.setBackgroundColor(Color.BLACK);

        final WebView popup = new WebView(this);
        applyWebSettings(popup, false);
        popup.setWebViewClient(new PopupWebViewClient());
        popup.setWebChromeClient(new PopupWebChromeClient());
        container.addView(popup, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        Button close = new Button(this);
        close.setText("×");
        close.setTextSize(22);
        close.setContentDescription(getString(R.string.close));
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(
                dp(52), dp(52), Gravity.TOP | Gravity.END);
        closeParams.topMargin = dp(20);
        closeParams.rightMargin = dp(8);
        container.addView(close, closeParams);

        dialog.setContentView(container);
        dialog.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(android.content.DialogInterface ignored) {
                popup.stopLoading();
                popup.destroy();
                popupDialogs.remove(popup);
            }
        });
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });

        popupDialogs.put(popup, dialog);
        dialog.show();
        if (dialog.getWindow() != null) {
            dialog.getWindow().setLayout(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT);
        }

        WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMessage.obj;
        transport.setWebView(popup);
        resultMessage.sendToTarget();
        return true;
    }

    private void closePopup(WebView popup) {
        Dialog dialog = popupDialogs.get(popup);
        if (dialog != null) {
            dialog.dismiss();
        }
    }

    private void showCustomView(View view, WebChromeClient.CustomViewCallback callback) {
        if (customView != null) {
            callback.onCustomViewHidden();
            return;
        }
        customView = view;
        customViewCallback = callback;
        fullscreenContainer.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        fullscreenContainer.setVisibility(View.VISIBLE);
        if (webView != null) {
            webView.setVisibility(View.INVISIBLE);
        }
        if (progressBar != null) {
            progressBar.setVisibility(View.GONE);
        }
        if (errorView != null) {
            errorView.setVisibility(View.GONE);
        }

        savedSystemUiVisibility = getWindow().getDecorView().getSystemUiVisibility();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    private void hideCustomView() {
        if (customView == null) {
            return;
        }
        fullscreenContainer.removeAllViews();
        fullscreenContainer.setVisibility(View.GONE);
        customView = null;

        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }

        if (webView != null) {
            webView.setVisibility(errorVisible ? View.INVISIBLE : View.VISIBLE);
        }
        if (errorView != null && errorVisible) {
            errorView.setVisibility(View.VISIBLE);
        }
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(savedSystemUiVisibility);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] result = WebChromeClient.FileChooserParams.parseResult(
                        resultCode, data);
                filePathCallback.onReceiveValue(result);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != STORAGE_PERMISSION_REQUEST) {
            return;
        }
        PendingDownload download = pendingDownload;
        pendingDownload = null;
        if (download == null) {
            return;
        }
        if (grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startDownload(download);
        } else {
            toast(getString(R.string.storage_permission_needed));
        }
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            hideCustomView();
            return;
        }
        if (webView != null && webView.canGoBack() && !errorVisible) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        if (webView != null) {
            webView.saveState(outState);
        }
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }
        for (Dialog dialog : new ArrayList<>(popupDialogs.values())) {
            dialog.dismiss();
        }
        popupDialogs.clear();
        if (webView != null) {
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private static final class PendingDownload {
        final String url;
        final String userAgent;
        final String contentDisposition;
        final String mimeType;

        PendingDownload(String url, String userAgent,
                        String contentDisposition, String mimeType) {
            this.url = url;
            this.userAgent = userAgent;
            this.contentDisposition = contentDisposition;
            this.mimeType = mimeType;
        }
    }

    private final class MainWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleUri(request.getUrl());
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            showError(false);
            if (progressBar != null) {
                progressBar.setVisibility(View.VISIBLE);
            }
            super.onPageStarted(view, url, favicon);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (progressBar != null) {
                progressBar.setVisibility(View.GONE);
            }
            super.onPageFinished(view, url);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request,
                                    WebResourceError error) {
            if (request.isForMainFrame()) {
                lastFailedUrl = request.getUrl().toString();
                showError(true);
            }
            super.onReceivedError(view, request, error);
        }

        @Override
        public void onReceivedSslError(WebView view,
                                       android.webkit.SslErrorHandler handler,
                                       android.net.http.SslError error) {
            handler.cancel();
            lastFailedUrl = error.getUrl();
            showError(true);
            super.onReceivedSslError(view, handler, error);
        }

        @Override
        public boolean onRenderProcessGone(WebView view,
                                           android.webkit.RenderProcessGoneDetail detail) {
            if (view == webView) {
                rootLayout.removeView(webView);
                webView.destroy();
                webView = new WebView(MainActivity.this);
                setupMainWebView(webView);
                rootLayout.addView(webView, 0, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
                loadHome();
            }
            return true;
        }
    }

    private final class MainWebChromeClient extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            if (progressBar != null) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(
                        newProgress < 100 && !errorVisible ? View.VISIBLE : View.GONE);
            }
            super.onProgressChanged(view, newProgress);
        }

        @Override
        public boolean onShowFileChooser(WebView view,
                                         ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            return showFileChooser(callback, params);
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            showCustomView(view, callback);
        }

        @Override
        public void onHideCustomView() {
            hideCustomView();
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog,
                                      boolean isUserGesture, Message resultMsg) {
            return openPopup(resultMsg);
        }

        @Override
        public void onCloseWindow(WebView window) {
            closePopup(window);
        }
    }

    private final class PopupWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String scheme = uri.getScheme();
            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                return false;
            }
            return handleUri(uri);
        }
    }

    private final class PopupWebChromeClient extends WebChromeClient {
        @Override
        public void onCloseWindow(WebView window) {
            closePopup(window);
        }
    }
}
