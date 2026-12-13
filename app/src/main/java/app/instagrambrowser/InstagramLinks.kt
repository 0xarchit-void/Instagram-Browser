package app.instagrambrowser

import android.content.Intent
import android.net.Uri
import java.util.Locale

internal object InstagramLinks {
    private val urls = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)

    private val contentPath = Regex("""^/(?:[A-Za-z0-9._]{1,30}/)?(?:p|reel|tv)/[A-Za-z0-9_-]{5,32}/?$""")
    private val reelPagerPath = Regex("""^/reels(?:/(?!audio(?:/|$))[A-Za-z0-9_-]+)?/?$""")
    private val profilePath = Regex("""^/([A-Za-z0-9._]{1,30})/?$""")
    private val reservedProfiles = setOf(
        "accounts", "accountscenter", "about", "api", "challenge", "checkpoint", "developer", "direct",
        "download", "explore", "following", "legal", "live", "notifications", "oauth", "p", "privacy",
        "reel", "reels", "settings", "stories", "terms", "tv", "web", "your_activity"
    )
    private val tracking = setOf("igsh", "igshid", "ig_rid", "ig_mid", "fbclid", "xmt", "_branch_match_id", "_branch_referrer")
    private val privateKeys = setOf("access_token", "auth_token", "sessionid", "csrf", "token", "signature", "code", "state")
    private val bookmarkPaths = setOf("/", "/explore", "/reels", "/following")

    fun cleanShareable(uri: Uri): Uri? {
        if (!SiteRules.hasWebIntegrations(uri)) return null
        val path = uri.encodedPath ?: return null
        val content = contentPath.matches(path) && path.trimEnd('/').substringAfterLast('/') != "audio" &&
            (uri.pathSegments.size != 3 || uri.pathSegments[0].lowercase(Locale.ROOT) !in reservedProfiles)
        val profile = profilePath.matches(path) && profileHandle(uri) != null
        val privateQuery = uri.queryParameterNames.any { it.lowercase(Locale.ROOT) in privateKeys }
        return if ((content || profile) && !privateQuery) clean(uri) else null
    }

    fun isReelPager(uri: Uri) = SiteRules.hasWebIntegrations(uri) && reelPagerPath.matches(uri.encodedPath.orEmpty())

    fun isReel(uri: Uri) = isReelPager(uri) || cleanShareable(uri)?.pathSegments?.let { parts ->
        parts.size in 2..3 && parts[parts.lastIndex - 1] == "reel"
    } == true

    fun profileHandle(uri: Uri): String? {
        if (!SiteRules.hasWebIntegrations(uri)) return null
        val parts = uri.encodedPath.orEmpty().trim('/').split('/')
        if (parts.size > 2 || parts.size == 2 && parts[1] !in setOf("reels", "tagged", "reposts")) return null
        return parts.first().takeIf { handle ->
            handle.matches(Regex("[A-Za-z0-9._]{1,30}")) && handle.lowercase(Locale.ROOT) !in reservedProfiles &&
                handle != "." && handle != ".."
        }
    }

    fun bookmarkable(uri: Uri): Uri? = cleanShareable(uri) ?: uri.takeIf {
        val path = it.encodedPath.orEmpty().trimEnd('/').ifEmpty { "/" }
        SiteRules.hasWebIntegrations(it) && path in bookmarkPaths &&
            (it.encodedQuery == null || path == "/" && it.encodedQuery == "variant=following")
    }?.let(::clean)

    private fun clean(uri: Uri): Uri {
        val query = uri.encodedQuery?.split('&')?.filter { pair ->
            val key = Uri.decode(pair.substringBefore('=')).lowercase(Locale.ROOT)
            key !in tracking && !key.startsWith("utm_")
        }?.joinToString("&")?.ifEmpty { null }
        return uri.buildUpon().encodedQuery(query).fragment(null).build()
    }

    fun fromIntent(intent: Intent): Uri? = when (intent.action) {
        Intent.ACTION_VIEW -> intent.data?.toString()?.let(::parse)
        Intent.ACTION_SEND -> runCatching { intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() }
            .getOrNull()?.take(8192)?.let { text ->
                urls.findAll(text).firstNotNullOfOrNull { parse(it.value.trimEnd(')', ']', ',', ';')) }
            }
        else -> null
    }

    fun fromInput(input: String): Uri? {
        val text = input.trim()
        return parse(if ("://" in text) text else "https://$text")
    }

    private fun parse(value: String): Uri? {
        if (value.length !in 1..4096 || value.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
        val uri = Uri.parse(value)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.lowercase(Locale.ROOT) ?: return null
        val authority = uri.encodedAuthority ?: return null
        val defaultPort = if (scheme == "http") 80 else 443
        if (!authority.equals(host, true) && !authority.equals("$host:$defaultPort", true)) return null
        return uri.buildUpon().scheme("https").authority(host).build().takeIf(SiteRules::isSite)
    }
}
