package app.instagrambrowser

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.webkit.CookieManager
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

internal data class MediaCandidate(val url: String, val label: String, val suggestedName: String? = null)
internal data class SavedMedia(val uri: Uri, val name: String, val mimeType: String)
internal data class TransferState(
    val name: String,
    val received: Long = 0,
    val total: Long = -1,
    val active: Boolean = true,
    val message: String? = null,
    val saved: Boolean = false
)

internal class MediaDownloads private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val resolver = appContext.contentResolver
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(10, TimeUnit.MINUTES)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
    private val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
    private val _state = MutableStateFlow<TransferState?>(null)
    val state = _state.asStateFlow()
    private val active = AtomicReference<Transfer?>()
    private val completed = LinkedHashMap<String, Uri>(32, 0.75f, true)

    private class DownloadFailure(val userMessage: String) : IOException()

    private class Transfer(val origin: String) {
        val cancelled = AtomicBoolean()
        val call = AtomicReference<Call?>()
    }

    private val cleanup = scope.launch {
        runCatching {
            queryFiles(pending = true).forEach { resolver.delete(it.uri, null, null) }
        }
    }

    fun start(candidates: List<MediaCandidate>, page: Uri, name: String?): Boolean {
        val items = candidates.distinctBy { it.url }
        if (!SiteRules.hasWebIntegrations(page) || items.size !in 1..MAX_MEDIA_ITEMS ||
            items.any { !SiteRules.isMedia(Uri.parse(it.url)) }) return false
        val stamp = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.ROOT).format(Date())
        val baseName = (name ?: items.singleOrNull()?.suggestedName).orEmpty()
            .substringBeforeLast('.')
            .replace(unsafeFilename, "_")
            .trim { it.isWhitespace() || it == '.' }
            .take(96)
            .ifBlank { "Instagram_$stamp" }
        val transfer = Transfer(SiteRules.origin(page))
        if (!active.compareAndSet(null, transfer)) return false
        _state.value = TransferState(baseName)
        scope.launch {
            cleanup.join()
            runTransfer(transfer, items, baseName)
        }
        return true
    }

    fun cancel() {
        val transfer = active.get() ?: return
        transfer.cancelled.set(true)
        transfer.call.get()?.cancel()
    }

    suspend fun savedFiles(): List<SavedMedia> = withContext(Dispatchers.IO) {
        cleanup.join()
        queryFiles(pending = false)
    }

    private fun queryFiles(pending: Boolean): List<SavedMedia> {
        val args = Bundle().apply {
            putString(
                android.content.ContentResolver.QUERY_ARG_SQL_SELECTION,
                "${MediaStore.Downloads.RELATIVE_PATH} = ? AND ${MediaStore.Downloads.OWNER_PACKAGE_NAME} = ?"
            )
            putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, arrayOf(FOLDER, appContext.packageName))
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "${MediaStore.Downloads._ID} DESC")
            if (pending) putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_ONLY)
        }
        val columns = arrayOf(MediaStore.Downloads._ID, MediaStore.Downloads.DISPLAY_NAME, MediaStore.Downloads.MIME_TYPE)
        return resolver.query(collection, columns, args, null)?.use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    add(SavedMedia(ContentUris.withAppendedId(collection, cursor.getLong(0)), cursor.getString(1), cursor.getString(2) ?: "*/*"))
                }
            }
        }.orEmpty()
    }

    private fun runTransfer(transfer: Transfer, items: List<MediaCandidate>, baseName: String) {
        var saved = 0
        var existing = 0
        var failed = 0
        var lastFailure: String? = null
        for ((index, candidate) in items.withIndex()) {
            if (transfer.cancelled.get()) break
            val name = if (items.size == 1) baseName else "$baseName-${index + 1}"
            try {
                if (saveItem(transfer, candidate, name)) saved++ else existing++
            } catch (error: Exception) {
                if (transfer.cancelled.get()) break
                failed++
                lastFailure = (error as? DownloadFailure)?.userMessage
                    ?: "The media could not be saved. Check your connection and available storage."
            }
        }
        val message = when {
            transfer.cancelled.get() && saved > 0 -> "Download cancelled. $saved saved."
            transfer.cancelled.get() -> "Download cancelled"
            items.size == 1 -> lastFailure ?: if (saved == 1) "Saved to Downloads" else "Already saved"
            failed == 0 && existing == 0 -> "Saved $saved images to Downloads"
            else -> "$saved saved, $existing already saved, $failed failed."
        }
        _state.update { it?.copy(active = false, message = message, saved = saved > 0) }
        active.compareAndSet(transfer, null)
    }

    private fun saveItem(transfer: Transfer, candidate: MediaCandidate, baseName: String): Boolean {
        var pending: Uri? = null
        try {
            val existing = completed[candidate.url]
            if (existing != null && resolver.query(existing, arrayOf(MediaStore.Downloads._ID), null, null, null)
                    ?.use { it.moveToFirst() } == true) {
                return false
            }
            var url = candidate.url.toHttpUrlOrNull() ?: throw IOException()
            repeat(6) {
                checkActive(transfer)
                val uri = Uri.parse(url.toString())
                if (!SiteRules.isMedia(uri) || url.username.isNotEmpty() || url.password.isNotEmpty()) throw IOException()
                val request = Request.Builder().url(url)
                if (SiteRules.origin(uri) == transfer.origin && SiteRules.hasWebIntegrations(uri)) {
                    CookieManager.getInstance().getCookie(url.toString())?.let { request.header("Cookie", it) }
                }
                val call = client.newCall(request.build())
                transfer.call.set(call)
                checkActive(transfer)
                call.execute().use { response ->
                    if (response.isRedirect) {
                        val location = response.header("Location") ?: throw IOException()
                        url = url.resolve(location) ?: throw IOException()
                    } else {
                        if (response.code != 200) {
                            val reason = when (response.code) {
                                401, 403, 404, 410 -> "The media link is unavailable. Reopen the post and try again."
                                206 -> "Instagram returned part of a stream instead of a complete file."
                                else -> "The download server returned HTTP ${response.code}."
                            }
                            throw DownloadFailure(reason)
                        }
                        val body = response.body
                        val responseType = body.contentType()?.let { "${it.type}/${it.subtype}" }
                            ?: throw DownloadFailure("Instagram did not identify the download as a media file.")
                        val reportedMime = mimeAliases[responseType] ?: responseType
                        val checkAudioTracks = candidate.label == "Audio" && reportedMime == "video/mp4"
                        val mime = if (checkAudioTracks) "audio/mp4" else reportedMime
                        val extension = mediaExtensions[mime]
                            ?: throw DownloadFailure("Instagram did not return a supported media file.")
                        val expected = when (candidate.label) {
                            "Image", "Cover image", "Profile picture" -> "image"
                            "Video" -> "video"
                            "Audio" -> "audio"
                            else -> null
                        }
                        if (expected != null && mime.substringBefore('/') != expected) {
                            throw DownloadFailure("Instagram returned a different file type than requested.")
                        }
                        val fileName = "$baseName.$extension"
                        val values = ContentValues().apply {
                            put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                            put(MediaStore.Downloads.MIME_TYPE, mime)
                            put(MediaStore.Downloads.RELATIVE_PATH, FOLDER)
                            put(MediaStore.Downloads.IS_PENDING, 1)
                        }
                        val output = resolver.insert(collection, values)
                            ?: throw DownloadFailure("Android couldn’t create a file in Downloads.")
                        pending = output
                        val total = body.contentLength()
                        _state.value = TransferState(fileName, total = total)
                        val received = body.byteStream().use { input ->
                            resolver.openOutputStream(output)?.use { sink ->
                                val buffer = ByteArray(64 * 1024)
                                var received = 0L
                                var lastUpdate = 0L
                                while (true) {
                                    checkActive(transfer)
                                    val count = input.read(buffer)
                                    if (count == -1) break
                                    sink.write(buffer, 0, count)
                                    received += count
                                    val now = android.os.SystemClock.elapsedRealtime()
                                    if (now - lastUpdate >= 250) {
                                        _state.value = TransferState(fileName, received, total)
                                        lastUpdate = now
                                    }
                                }
                                received
                            } ?: throw IOException()
                        }
                        checkActive(transfer)
                        if (received == 0L || (total >= 0 && received != total)) throw IOException()
                        if (checkAudioTracks && !hasOnlyAudio(output)) {
                            throw DownloadFailure("The file returned for audio contains a video track or has no readable audio.")
                        }
                        checkActive(transfer)
                        val publish = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                        if (resolver.update(output, publish, null, null) != 1) throw IOException()
                        checkActive(transfer)
                        pending = null
                        completed[candidate.url] = output
                        if (completed.size > 64) completed.remove(completed.keys.first())
                        return true
                    }
                }
            }
            throw IOException()
        } finally {
            transfer.call.set(null)
            pending?.let { runCatching { resolver.delete(it, null, null) } }
        }
    }

    private fun checkActive(transfer: Transfer) {
        if (transfer.cancelled.get()) throw IOException()
    }

    private fun hasOnlyAudio(uri: Uri): Boolean {
        return resolver.openFileDescriptor(uri, "r")?.use { descriptor ->
            val extractor = MediaExtractor()
            try {
                extractor.setDataSource(descriptor.fileDescriptor)
                val types = (0 until extractor.trackCount).map {
                    extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME).orEmpty()
                }
                types.any { it.startsWith("audio/") } && types.none { it.startsWith("video/") }
            } finally {
                extractor.release()
            }
        } ?: false
    }

    companion object {
        const val MAX_MEDIA_ITEMS = 20
        private const val FOLDER = "Download/Instagram Browser/"
        private val unsafeFilename = Regex("""[\p{Cntrl}/\\:*?"<>|]""")
        private val mediaExtensions = mapOf(
            "image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp",
            "image/gif" to "gif", "image/avif" to "avif",
            "video/mp4" to "mp4", "video/webm" to "webm", "video/quicktime" to "mov",
            "audio/mp4" to "m4a", "audio/aac" to "aac", "audio/mpeg" to "mp3",
            "audio/ogg" to "ogg", "audio/opus" to "opus", "audio/webm" to "webm",
            "audio/wav" to "wav", "audio/x-wav" to "wav", "audio/flac" to "flac"
        )
        private val mimeAliases = mapOf(
            "image/jpg" to "image/jpeg",
            "image/x-png" to "image/png",
            "audio/x-m4a" to "audio/mp4",
            "audio/x-flac" to "audio/flac"
        )
        private var instance: MediaDownloads? = null

        @Synchronized
        fun get(context: Context): MediaDownloads = instance ?: MediaDownloads(context).also { instance = it }
    }
}
