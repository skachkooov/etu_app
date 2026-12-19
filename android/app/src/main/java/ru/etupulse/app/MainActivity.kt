package ru.etupulse.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var backend: EtuBackend
    private lateinit var notifPermissionLauncher: ActivityResultLauncher<String>
    private val executor = Executors.newCachedThreadPool()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        notifPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) {
                NotificationHelper.rescheduleAll(applicationContext)
            }
        }

        backend = EtuBackend(applicationContext) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                runOnUiThread {
                    notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
        }

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            @Suppress("DEPRECATION")
            settings.allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            settings.allowUniversalAccessFromFileURLs = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            overScrollMode = WebView.OVER_SCROLL_NEVER

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    val scheme = uri.scheme?.lowercase()
                    if (scheme == "http" || scheme == "https" || scheme == "mailto" || scheme == "tel") {
                        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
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

    override fun onResume() {
        super.onResume()
        if (this::webView.isInitialized) {
            NotificationHelper.rescheduleLessons(applicationContext)
        }
    }

    @Suppress("DEPRECATION")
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
        private val allowedMethods = setOf("GET", "POST", "PATCH", "DELETE")

        @JavascriptInterface
        fun request(id: String, method: String, url: String, body: String?) {
            val safeId = id.filter { it.isLetterOrDigit() || it == '_' || it == '-' }
            if (safeId.isEmpty()) return
            val upper = method.uppercase()
            if (upper !in allowedMethods || !url.startsWith("/api/")) {
                reply(safeId, 400, """{"error":"Недопустимый запрос"}""")
                return
            }
            executor.execute {
                val (status, jsonText) = backend.handle(upper, url, body ?: "")
                reply(safeId, status, jsonText)
            }
        }

        private fun reply(safeId: String, status: Int, jsonText: String) {
            val b64 = Base64.encodeToString(
                jsonText.toByteArray(StandardCharsets.UTF_8),
                Base64.NO_WRAP
            )
            runOnUiThread {
                webView.evaluateJavascript(
                    "window.__etuNativeResolveBase64('$safeId', $status, '$b64')",
                    null
                )
            }
        }
    }
}
