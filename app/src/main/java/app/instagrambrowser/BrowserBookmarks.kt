package app.instagrambrowser

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.view.View
import android.widget.ArrayAdapter
import android.widget.ListView
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class BrowserBookmark(val url: Uri, val name: String)

internal class BrowserBookmarks(context: Context) {
    private val storage = context.applicationContext.getSharedPreferences("bookmarks", Context.MODE_PRIVATE)

    fun all(): List<BrowserBookmark> {
        val rows = runCatching { JSONArray(storage.getString("items", "[]")) }.getOrNull() ?: return emptyList()
        return buildList {
            for (index in 0 until minOf(rows.length(), LIMIT)) {
                val row = rows.optJSONObject(index) ?: continue
                val url = InstagramLinks.fromInput(row.optString("url"))?.let(InstagramLinks::bookmarkable) ?: continue
                val name = tidyName(row.optString("name")).ifBlank { url.path.orEmpty() }
                add(BrowserBookmark(url, name))
            }
        }.distinctBy { it.url }
    }

    fun save(url: Uri, name: String): Boolean {
        val link = InstagramLinks.bookmarkable(url) ?: return false
        val rows = all()
        val renamed = BrowserBookmark(link, tidyName(name).ifBlank { link.path.orEmpty() })
        val index = rows.indexOfFirst { it.url == link }
        if (index == -1 && rows.size >= LIMIT) return false
        write(if (index == -1) listOf(renamed) + rows else rows.map { if (it.url == link) renamed else it })
        return true
    }

    fun remove(url: Uri) = write(all().filterNot { it.url == url })

    fun canPin(context: Context): Boolean =
        context.getSystemService(ShortcutManager::class.java)?.isRequestPinShortcutSupported == true

    fun pin(context: Context, bookmark: BrowserBookmark): Boolean {
        val url = InstagramLinks.bookmarkable(bookmark.url) ?: return false
        val launcher = context.getSystemService(ShortcutManager::class.java) ?: return false
        if (!launcher.isRequestPinShortcutSupported) return false
        val intent = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(url)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val id = UUID.nameUUIDFromBytes(url.toString().toByteArray()).toString()
        val shortcut = ShortcutInfo.Builder(context, id).setShortLabel(bookmark.name.take(30))
            .setLongLabel(bookmark.name).setIcon(Icon.createWithResource(context, R.drawable.ic_launcher))
            .setIntent(intent).build()
        return runCatching { launcher.requestPinShortcut(shortcut, null) }.getOrDefault(false)
    }

    fun listView(context: Context, onActions: (BrowserBookmark) -> Unit): View {
        val entries = all()
        if (entries.isEmpty()) return android.widget.TextView(context).apply {
            text = "No bookmarks yet. Use Bookmark this page to add one."
            gravity = android.view.Gravity.CENTER
            setPadding(24, 24, 24, 24)
        }
        return ListView(context).apply {
            adapter = ArrayAdapter(context, android.R.layout.simple_list_item_1, entries.map { it.name })
            setOnItemClickListener { _, _, position, _ -> onActions(entries[position]) }
        }
    }

    private fun write(bookmarks: List<BrowserBookmark>) {
        val rows = JSONArray()
        for (entry in bookmarks) rows.put(JSONObject().put("url", entry.url.toString()).put("name", entry.name))
        storage.edit().putString("items", rows.toString()).apply()
    }

    private fun tidyName(value: String) = value.filterNot(Char::isISOControl).trim().take(80)

    companion object {
        private const val LIMIT = 100
    }
}
