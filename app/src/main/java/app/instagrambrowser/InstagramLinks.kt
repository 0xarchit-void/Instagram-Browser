package app.instagrambrowser

import android.content.Intent
import android.net.Uri
import java.util.Locale

internal object InstagramLinks {
    private val urls = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)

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
