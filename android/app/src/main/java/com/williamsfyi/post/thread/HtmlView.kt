package com.williamsfyi.post.thread

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.williamsfyi.post.data.HtmlBody
import java.io.ByteArrayInputStream

/**
 * Shows an email's HTML the safe way: no JavaScript, no file or content access, no forms, links
 * opened in the browser, inline (cid:) images loaded from the mail server, and images on the web
 * only when [allowRemote] is true. Dark theme darkens the message to match.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun HtmlView(body: HtmlBody, allowRemote: Boolean, forceLight: Boolean = false, loadInline: (String) -> ByteArray?, modifier: Modifier = Modifier, textZoom: Int = 100, onLink: ((Uri) -> Unit)? = null, blockTrackers: Boolean = false) {
    val dark = isSystemInDarkTheme() && !forceLight
    val page = remember(body.html, blockTrackers) { wrap(if (blockTrackers) com.williamsfyi.post.data.Trackers.strip(body.html).html else body.html) }
    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                isVerticalScrollBarEnabled = false
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                settings.apply {
                    javaScriptEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    domStorageEnabled = false
                    loadWithOverviewMode = true
                    useWideViewPort = true
                    builtInZoomControls = true
                    displayZoomControls = false
                    setSupportZoom(true)
                    this.textZoom = textZoom
                }
                if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                    WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, dark)
                }
            }
        },
        update = { web ->
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(web.settings, dark)
            }
            web.settings.blockNetworkImage = !allowRemote
            if (web.settings.textZoom != textZoom) web.settings.textZoom = textZoom
            web.settings.loadsImagesAutomatically = true
            web.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    if (onLink != null && uri.scheme in setOf("http", "https")) { onLink(uri); return true }
                    if (uri.scheme in setOf("http", "https", "mailto", "tel")) {
                        runCatching { view.context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    }
                    return true
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val uri: Uri = request.url
                    return when (uri.scheme) {
                        "cid" -> {
                            val bytes = loadInline(uri.schemeSpecificPart.trim('<', '>'))
                            if (bytes != null) WebResourceResponse(null, null, ByteArrayInputStream(bytes))
                            else empty()
                        }
                        "http", "https" -> if (allowRemote && !(blockTrackers && com.williamsfyi.post.data.Trackers.isTracker(uri.toString()))) null else empty()
                        "about", "data" -> null
                        else -> empty()
                    }
                }
            }
            if (web.tag != Pair(page, allowRemote)) {
                web.tag = Pair(page, allowRemote)
                web.loadDataWithBaseURL("about:blank", page, "text/html", "utf-8", null)
            }
        },
    )
}

private fun empty() = WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))

/** Fits wide newsletters to the screen and keeps text readable. */
private fun wrap(html: String): String {
    val head = """<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;padding:0;word-wrap:break-word;overflow-wrap:anywhere;font-family:sans-serif;}
img{max-width:100%!important;height:auto!important;}
table{max-width:100%!important;}
pre{white-space:pre-wrap;}
blockquote{margin:0 0 0 8px;padding-left:8px;border-left:2px solid #9993;}
</style>"""
    val stripped = html.replace(Regex("(?is)<script.*?</script>"), "").replace(Regex("(?is)<meta[^>]+http-equiv[^>]*>"), "")
    return if (stripped.contains("<head", ignoreCase = true)) stripped.replaceFirst(Regex("(?i)<head[^>]*>"), "$0$head")
    else "<html><head>$head</head><body>$stripped</body></html>"
}

