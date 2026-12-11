package ru.etupulse.app

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var backend: EtuBackend
    private val executor = Executors.newCachedThreadPool()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        backend = EtuBackend(applicationContext)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            settings.allowFileAccessFromFileURLs = true
            settings.allowUniversalAccessFromFileURLs = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            overScrollMode = WebView.OVER_SCROLL_NEVER

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    if (uri.scheme == "http" || uri.scheme == "https") {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                        return true
                    }
                    return false
                }
            }

            addJavascriptInterface(BridgeInterface(), "EtuAndroid")
        }

        setContentView(webView)
        webView.loadUrl("file:///android_asset/www/index.html")
    }

    override fun onBackPressed() {
        if (this::webView.isInitialized) {
            webView.evaluateJavascript("window.__etuHandleBack ? window.__etuHandleBack() : false") { result ->
                if (result != "true") {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        finish()
                    }
                }
            }
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private inner class BridgeInterface {
        @JavascriptInterface
        fun request(id: String, method: String, url: String, body: String?) {
            executor.execute {
                val (status, jsonText) = backend.handle(method, url, body ?: "")
                val b64 = Base64.encodeToString(
                    jsonText.toByteArray(StandardCharsets.UTF_8),
                    Base64.NO_WRAP
                )
                val safeId = id.replace("'", "")
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.__etuNativeResolveBase64('$safeId', $status, '$b64')",
                        null
                    )
                }
            }
        }
    }
}
