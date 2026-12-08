package app.instagrambrowser

import android.content.Context
import android.net.Uri
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

internal data class MediaOptions(
    val candidates: List<MediaCandidate> = emptyList(),
    val streamedVideo: Boolean = false,
    val requested: String? = null,
    val lookupFailed: Boolean = false,
    val batch: Boolean = false,
    val preview: Boolean = false,
    val token: Int? = null
)

internal class MediaDownloadMenu(
    context: Context,
    private val trustedPage: () -> BrowserPage?,
    private val enabled: () -> Boolean,
    private val offerDownload: (BrowserPage, MediaOptions) -> Unit
) {
    private val assets = context.assets
    private var script = ""

    fun prepareScript() {
        script = assets.open("download-menu.js").bufferedReader().use { it.readText() }
    }
    private var attached: WebView? = null
    private var installed = false

    fun attach(view: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(view, BRIDGE, SiteRules.pageOrigins) { sender, message, origin, mainFrame, _ ->
            val page = trustedPage() ?: return@addWebMessageListener
            if (!enabled() || attached !== sender || sender !== view || !mainFrame || !SiteRules.hasWebIntegrations(origin) ||
                SiteRules.origin(page.uri) != SiteRules.origin(origin)
            ) return@addWebMessageListener
            if (message.type != androidx.webkit.WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val body = message.data ?: return@addWebMessageListener
            deliver(page, body)
        }
        attached = view
    }

    fun stop(view: WebView) {
        if (attached !== view) return
        view.evaluateJavascript("window.__igBrowserDownloadMenu?.stop()", null)
        installed = false
    }

    fun install(view: WebView, page: BrowserPage) {
        if (attached !== view || !enabled()) return
        val url = JSONObject.quote(page.uri.toString())
        val setup = if (installed) "" else script
        view.evaluateJavascript("""
            (() => {
                if (location.href !== $url) return;
                $setup
                window.__igBrowserDownloadMenu?.bind($url, ${page.generation});
                return !!window.__igBrowserDownloadMenu;
            })();
        """.trimIndent()) { ready ->
            if (enabled() && attached === view && trustedPage() == page && ready == "true") installed = true
        }
    }

    fun newDocument() {
        installed = false
    }

    fun inspectVisible(view: WebView): Boolean {
        val page = trustedPage() ?: return false
        if (attached !== view || !enabled()) return false
        view.evaluateJavascript("window.__igBrowserDownloadMenu?.inspectVisible?.() ?? null") { result ->
            if (enabled() && attached === view && trustedPage() == page && !deliver(page, result.orEmpty())) {
                offerDownload(page, MediaOptions())
            }
        }
        return true
    }

    fun inspectAt(view: WebView, x: Float, y: Float, receive: (BrowserPage, MediaOptions?) -> Unit): Boolean {
        val page = trustedPage() ?: return false
        if (attached !== view || !enabled() || view.width < 1 || view.height < 1 || !x.isFinite() || !y.isFinite()) return false
        view.evaluateJavascript(
            "window.__igBrowserDownloadMenu?.inspectAt($x,$y,${view.width},${view.height}) ?? null"
        ) { result ->
            if (enabled() && attached === view && trustedPage() == page) receive(page, parse(page, result.orEmpty()))
        }
        return true
    }

    fun verify(view: WebView, page: BrowserPage, token: Int?, urls: List<String>, receive: (Boolean) -> Unit) {
        if (trustedPage() != page) {
            receive(false)
            return
        }
        if (token == null) {
            receive(true)
            return
        }
        if (attached !== view) {
            receive(false)
            return
        }
        val files = org.json.JSONArray(urls).toString()
        view.evaluateJavascript("window.__igBrowserDownloadMenu?.verify($token, $files) === true") { result ->
            receive(enabled() && attached === view && trustedPage() == page && result == "true")
        }
    }

    private fun deliver(page: BrowserPage, body: String): Boolean {
        val options = parse(page, body) ?: return false
        offerDownload(page, options)
        return true
    }

    private fun parse(page: BrowserPage, body: String): MediaOptions? {
        if (body.length > 110_000) return null
        val payload = runCatching { JSONObject(body) }.getOrNull() ?: return null
        if (payload.optString("href") != page.uri.toString() || payload.optLong("generation", -1) != page.generation) return null
        val items = payload.optJSONArray("items") ?: return null
        val batch = payload.optBoolean("batch")
        val token = payload.optInt("token").takeIf { it > 0 }
        if (items.length() > if (batch) MediaDownloads.MAX_MEDIA_ITEMS else 8) return null
        if (items.length() > 0 && token == null) return null
        val requested = payload.optString("requested").takeIf { it in mediaLabels }
        val candidates = buildList {
            for (index in 0 until items.length()) {
                val row = items.optJSONObject(index) ?: return null
                val type = row.optString("type")
                val url = row.optString("url")
                if (type !in mediaLabels || batch && type !in setOf("Image", "Video") || !validFile(url, type == "GIF")) return null
                if (requested != null && type != requested) continue
                val dimensions = rendition(row, url)
                val alternatives = row.optJSONArray("alternatives")
                val exposed = if (alternatives == null || batch) emptyList() else buildList {
                    for (i in 0 until minOf(5, alternatives.length())) {
                        val source = alternatives.optJSONObject(i) ?: continue
                        val src = source.optString("url")
                        if (src != url && validFile(src)) {
                            val size = rendition(source, src)
                            if (size.pixels > 0 && size.pixels != dimensions.pixels) add(size)
                        }
                    }
                }.distinctBy { it.pixels }.sortedByDescending { it.pixels }
                val creator = row.optString("creator").takeIf(creatorName::matches)
                val date = row.optString("date").takeIf(dateValue::matches)
                val slide = row.optInt("index").takeIf { it in 1..MediaDownloads.MAX_MEDIA_ITEMS }
                val name = listOfNotNull(creator, date?.take(10), slide?.let { "slide-$it" }).joinToString("_")
                val public = type == "Image" && page.uri.pathSegments.firstOrNull() !in setOf("direct", "stories") &&
                    row.optBoolean("publicDetails")
                add(MediaCandidate(url, type, name.ifBlank { null }, dimensions.width, dimensions.height,
                    exposed, creator, date, public))
            }
        }.distinctBy { it.url }
        return MediaOptions(candidates, payload.optBoolean("streamedVideo"), requested,
            payload.optBoolean("lookupFailed"), batch,
            payload.optBoolean("preview"), token)
    }

    private fun validFile(url: String, commentGif: Boolean = false) = url.length in 1..4096 &&
        url.none { it.isWhitespace() || it.isISOControl() || it == '\\' } && SiteRules.isMedia(Uri.parse(url), commentGif)

    private fun rendition(row: JSONObject, url: String) = MediaRendition(
        url, row.optInt("width").takeIf { it in 1..16384 } ?: 0, row.optInt("height").takeIf { it in 1..16384 } ?: 0
    )

    fun reset() {
        attached = null
        installed = false
    }

    private companion object {
        const val BRIDGE = "igBrowserDownload"
        val creatorName = Regex("[A-Za-z0-9._]{1,30}")
        val dateValue = Regex("""\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?""")
        val mediaLabels = setOf("Image", "Cover image", "Video", "Audio", "Profile picture", "GIF")
    }
}
