package app.instagrambrowser

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class SettingsBackup(context: Context) {
    private val resolver = context.applicationContext.contentResolver

    suspend fun read(uri: Uri): SettingsImport? = withContext(Dispatchers.IO) {
        if (uri.scheme != "content") return@withContext null
        try {
            val bytes = resolver.openInputStream(uri)?.use { it.readNBytes(BrowserPreferences.MAX_BACKUP_BYTES + 1) }
            if (bytes == null || bytes.size > BrowserPreferences.MAX_BACKUP_BYTES) return@withContext null
            val text = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
            BrowserPreferences.importBackup(text)
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        }
    }

    suspend fun write(uri: Uri, content: String): Boolean = withContext(Dispatchers.IO) {
        if (uri.scheme != "content") return@withContext false
        val saved = runCatching {
            resolver.openOutputStream(uri, "wt")?.use { it.write(content.toByteArray(Charsets.UTF_8)) } ?: throw IOException()
        }.isSuccess
        if (!saved) runCatching { DocumentsContract.deleteDocument(resolver, uri) }
        saved
    }
}
