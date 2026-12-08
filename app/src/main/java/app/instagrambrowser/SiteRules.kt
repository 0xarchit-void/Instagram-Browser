package app.instagrambrowser

import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.util.Locale

internal object SiteRules {
    const val HOME = "https://www.instagram.com/"
    val pageOrigins = setOf("https://www.instagram.com", "https://instagram.com")
    private val pageHosts = setOf("www.instagram.com", "instagram.com", "accountscenter.instagram.com")
    private val mediaDomains = setOf("cdninstagram.com", "fbcdn.net")

    fun isHttps(uri: Uri): Boolean {
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        val host = uri.host ?: return false
        val authority = uri.encodedAuthority ?: return false
        return authority.equals(host, ignoreCase = true) || authority.equals("$host:443", ignoreCase = true)
    }

    fun isSite(uri: Uri) = isHttps(uri) && uri.normalizedHost in pageHosts

    fun hasWebIntegrations(uri: Uri) = isSite(uri) && origin(uri) in pageOrigins

    fun isMedia(uri: Uri): Boolean {
        if (!isHttps(uri)) return false
        val host = uri.normalizedHost
        if (host !in pageHosts && mediaDomains.none { host == it || host.endsWith(".$it") }) return false
        val path = uri.encodedPath.orEmpty().lowercase(Locale.ROOT)
        return path.substringAfterLast('.') !in streamExtensions &&
            uri.queryParameterNames.none { it.equals("bytestart", true) || it.equals("byteend", true) }
    }

    fun origin(uri: Uri) = "https://${uri.normalizedHost}"

    fun intercept(request: WebResourceRequest, preferences: BrowserPreferences): WebResourceResponse? {
        if (!request.isForMainFrame && preferences[Option.ORIGINAL]) return null
        val url = request.url
        if (request.isForMainFrame) return if (isSite(url)) null else emptyResponse(403, "Forbidden")
        val block = when (url.normalizedHost) {
            "securepubads.g.doubleclick.net", "g.doubleclick.net" ->
                preferences[Option.ADS] && url.encodedPath in advertisementPaths
            "www.google-analytics.com", "region1.google-analytics.com" ->
                preferences[Option.TRACKERS] && url.encodedPath in analyticsPaths
            else -> false
        }
        return if (block && isHttps(url)) emptyResponse(204, "No Content") else null
    }

    private val advertisementPaths = setOf("/gampad/ads", "/gampad/ad")
    private val analyticsPaths = setOf("/collect", "/g/collect", "/mp/collect")
    private val streamExtensions = setOf("mpd", "m3u8", "m4s")
    private val Uri.normalizedHost get() = host.orEmpty().lowercase(Locale.ROOT)

    private fun emptyResponse(code: Int, reason: String) = WebResourceResponse(
        "text/plain", "UTF-8", code, reason, mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(byteArrayOf())
    )
}
