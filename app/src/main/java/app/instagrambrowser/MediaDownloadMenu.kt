package app.instagrambrowser

import android.content.Context
import android.net.Uri
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

internal data class MediaOptions(
    val candidates: List<MediaCandidate> = emptyList(),
    val streamedVideo: Boolean = false,
    val requested: String? = null,
    val lookupFailed: Boolean = false,
    val selectedImages: Boolean = false
)

internal class MediaDownloadMenu(
    context: Context,
    private val trustedPage: () -> Uri?,
    private val offerDownload: (Uri, MediaOptions) -> Unit
) {
    private val script by lazy {
        context.assets.open("download-menu.js").bufferedReader().use { it.readText() }
    }
    private var attached = false
    private var documentScript: ScriptHandler? = null

    fun configure(view: WebView, enabled: Boolean) {
        if (enabled == attached) return
        if (!enabled) {
            documentScript?.remove()
            documentScript = null
            WebViewCompat.removeWebMessageListener(view, BRIDGE)
            attached = false
            return
        }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(view, BRIDGE, SiteRules.pageOrigins) { _, message, origin, mainFrame, _ ->
            val page = trustedPage() ?: return@addWebMessageListener
            if (!attached || !mainFrame || !SiteRules.hasWebIntegrations(origin) ||
                SiteRules.origin(page) != SiteRules.origin(origin)
            ) return@addWebMessageListener
            val body = message.data ?: return@addWebMessageListener
            deliver(page, body)
        }
        attached = true
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            documentScript = WebViewCompat.addDocumentStartJavaScript(view, script, SiteRules.pageOrigins)
        }
    }

    fun pageFinished(view: WebView) {
        if (attached && documentScript == null && trustedPage() != null) view.evaluateJavascript(script, null)
    }

    fun inspectVisible(view: WebView): Boolean {
        val page = trustedPage() ?: return false
        if (!attached) return false
        view.evaluateJavascript("window.__igBrowserDownloadMenu?.inspectVisible?.() ?? null") { result ->
            if (attached && trustedPage() == page && !deliver(page, result.orEmpty())) {
                offerDownload(page, MediaOptions())
            }
        }
        return true
    }

    private fun deliver(page: Uri, body: String): Boolean {
        if (body.length > 90_000) return false
        val payload = runCatching { JSONObject(body) }.getOrNull() ?: return false
        if (payload.optString("path") != page.encodedPath.orEmpty().ifEmpty { "/" }) return false
        val items = payload.optJSONArray("items") ?: return false
        val selectedImages = payload.optBoolean("selectedImages")
        val limit = if (selectedImages) MediaDownloads.MAX_MEDIA_ITEMS else 8
        if (items.length() > limit) return false
        val candidates = buildList {
            for (index in 0 until items.length()) {
                val item = items.optJSONObject(index) ?: continue
                val type = item.optString("type")
                val url = item.optString("url")
                if (type in mediaLabels && (!selectedImages || type == "Image") &&
                    url.length in 1..4096 && SiteRules.isMedia(Uri.parse(url))) {
                    add(MediaCandidate(url, type))
                }
            }
        }.distinctBy { it.url }
        val requested = payload.optString("requested").takeIf { it in mediaLabels }
        val options = if (requested == null) candidates else candidates.filter { it.label == requested }
        offerDownload(page, MediaOptions(
            options, payload.optBoolean("streamedVideo"), requested, payload.optBoolean("lookupFailed"), selectedImages
        ))
        return true
    }

    fun reset() {
        attached = false
        documentScript = null
    }

    private companion object {
        const val BRIDGE = "igBrowserDownload"
        val mediaLabels = setOf("Image", "Cover image", "Video", "Audio", "Profile picture")
    }
}
