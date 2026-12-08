package app.instagrambrowser

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.webkit.CookieManager
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody

internal data class MediaRendition(val url: String, val width: Int, val height: Int) {
    val pixels get() = width.toLong() * height
}

internal data class MediaCandidate(
    val url: String,
    val label: String,
    val suggestedName: String? = null,
    val width: Int = 0,
    val height: Int = 0,
    val alternatives: List<MediaRendition> = emptyList(),
    val creator: String? = null,
    val date: String? = null,
    val publicDetails: Boolean = false
) {
    fun rendition(source: MediaRendition) = copy(url = source.url, width = source.width, height = source.height)
}

internal data class TransferTicket(val id: Long, val completion: Deferred<String>)
internal data class SavedMedia(val uri: Uri, val name: String, val mimeType: String)
internal data class TransferState(
    val id: Long,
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
    private val transferIds = AtomicLong()
    private val metadata = appContext.getSharedPreferences("download_details", Context.MODE_PRIVATE)
    private val edits = SavedMediaEdits(resolver)
    private val completed = LinkedHashMap<String, Uri>(32, 0.75f, true)

    private class DownloadFailure(val userMessage: String) : IOException()

    private class Transfer(val id: Long, val origin: String) {
        val completion = CompletableDeferred<String>()
        val cancelled = AtomicBoolean()
        val call = AtomicReference<Call?>()

        fun cancel() {
            cancelled.set(true)
            call.get()?.cancel()
        }
    }

    private val cleanup = scope.launch {
        runCatching {
            queryFiles(pending = true).forEach { resolver.delete(it.uri, null, null) }
        }
    }

    fun start(candidates: List<MediaCandidate>, page: Uri, name: String?, archive: Boolean = false): TransferTicket? {
        val items = candidates.distinctBy { it.url }
        if (!SiteRules.hasWebIntegrations(page) || items.size !in 1..MAX_MEDIA_ITEMS ||
            items.any { !SiteRules.isMedia(Uri.parse(it.url), commentGif = it.label == "GIF") } ||
            archive && items.any { it.label !in setOf("Image", "Video") }) return null
        val stamp = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.ROOT).format(Date())
        val baseName = (name ?: items.singleOrNull()?.suggestedName).orEmpty()
            .substringBeforeLast('.')
            .replace(unsafeFilename, "_")
            .trim { it.isWhitespace() || it == '.' }
            .take(96)
            .ifBlank { "Instagram_$stamp" }
        val transfer = Transfer(transferIds.incrementAndGet(), SiteRules.origin(page))
        if (!active.compareAndSet(null, transfer)) return null
        _state.value = TransferState(transfer.id, baseName)
        scope.launch {
            cleanup.join()
            if (archive) runArchive(transfer, items, baseName) else runTransfer(transfer, items, baseName)
        }
        return TransferTicket(transfer.id, transfer.completion)
    }

    fun clearSessionWork() {
        cancel()
        synchronized(completed) { completed.clear() }
    }

    fun extractAac(file: SavedMedia): TransferTicket? {
        if (!file.mimeType.startsWith("video/")) return null
        return startEdit(file, "audio/mp4", "-audio.m4a", "No supported unencrypted AAC track could be copied.") { output, check ->
            edits.extractAac(file.uri, output, check)
        }
    }

    fun copyJpegWithDetails(file: SavedMedia, selected: PhotoDetails): TransferTicket? {
        val known = photoDetails(file) ?: return null
        if (selected.creator == null && selected.date == null ||
            selected.creator != null && selected.creator != known.creator ||
            selected.date != null && selected.date != known.date) return null
        return startEdit(file, "image/jpeg", "-details.jpg", "The JPEG details copy could not be saved.") { output, check ->
            edits.tagJpeg(file.uri, output, selected, check)
        }
    }

    fun photoDetails(file: SavedMedia): PhotoDetails? {
        if (file.mimeType != "image/jpeg" || file.uri.authority != collection.authority) return null
        val key = file.uri.lastPathSegment ?: return null
        val data = metadata.getString(key, null) ?: return null
        val tags = runCatching { org.json.JSONObject(data) }.getOrNull() ?: return null
        if (tags.optString("name") != file.name) return null
        val creator = tags.optString("creator").takeIf { it.isNotBlank() }
        val date = tags.optString("date").takeIf { it.isNotBlank() }
        return if (creator != null || date != null) PhotoDetails(creator, date) else null
    }

    private fun startEdit(
        file: SavedMedia,
        mime: String,
        suffix: String,
        failure: String,
        edit: (Uri, () -> Unit) -> Unit
    ): TransferTicket? {
        val transfer = Transfer(transferIds.incrementAndGet(), "")
        if (!active.compareAndSet(null, transfer)) return null
        val name = file.name.substringBeforeLast('.').replace(unsafeFilename, "_").take(96) + suffix
        _state.value = TransferState(transfer.id, name)
        scope.launch {
            cleanup.join()
            var output: Uri? = null
            val result = try {
                checkActive(transfer)
                if (!ownedFile(file)) throw IOException()
                val target = createOutput(name, mime)
                output = target
                edit(target) { checkActive(transfer) }
                publish(transfer, target)
                output = null
                true
            } catch (_: Exception) {
                false
            } finally {
                output?.let(::deleteOutput)
            }
            finish(transfer, when {
                result -> "Copy saved to Downloads"
                transfer.cancelled.get() -> "Copy cancelled"
                else -> failure
            }, result)
        }
        return TransferTicket(transfer.id, transfer.completion)
    }

    private fun ownedFile(file: SavedMedia): Boolean {
        if (file.uri.authority != collection.authority || file.uri.pathSegments.dropLast(1) != collection.pathSegments) return false
        val columns = arrayOf(MediaStore.Downloads.OWNER_PACKAGE_NAME, MediaStore.Downloads.RELATIVE_PATH, MediaStore.Downloads.IS_PENDING)
        return resolver.query(file.uri, columns, null, null, null)?.use { cursor ->
            cursor.moveToFirst() && cursor.getString(0) == appContext.packageName && cursor.getString(1) == FOLDER && cursor.getInt(2) == 0
        } == true
    }

    fun cancel(id: Long? = null) {
        val transfer = active.get() ?: return
        if (id != null && id != transfer.id) return
        transfer.cancel()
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
            failed == 0 && existing == 0 -> "Saved $saved files to Downloads"
            else -> "$saved saved, $existing already saved, $failed failed."
        }
        finish(transfer, message, saved > 0)
    }

    private fun runArchive(transfer: Transfer, items: List<MediaCandidate>, baseName: String) {
        try {
            saveArchive(transfer, items, baseName)
            finish(transfer, "Archive saved to Downloads", saved = true)
        } catch (error: Exception) {
            val message = if (transfer.cancelled.get()) "Download cancelled" else {
                (error as? DownloadFailure)?.userMessage ?: "The archive could not be saved."
            }
            finish(transfer, message, saved = false)
        }
    }

    private fun finish(transfer: Transfer, message: String, saved: Boolean) {
        _state.update { state ->
            state?.takeIf { it.id == transfer.id }?.copy(active = false, message = message, saved = saved) ?: state
        }
        active.compareAndSet(transfer, null)
        transfer.completion.complete(message)
    }

    private fun rememberDetails(uri: Uri, name: String, item: MediaCandidate) {
        if (!item.publicDetails || item.creator == null && item.date == null) return
        val key = uri.lastPathSegment ?: return
        val data = org.json.JSONObject().put("name", name).put("creator", item.creator).put("date", item.date)
        val stored = metadata.all.keys
        metadata.edit().apply {
            if (stored.size >= 256) stored.minByOrNull { it.toLongOrNull() ?: 0L }?.let { remove(it) }
            putString(key, data.toString())
        }.apply()
    }

    private fun saveItem(transfer: Transfer, candidate: MediaCandidate, baseName: String): Boolean {
        val existing = synchronized(completed) { completed[candidate.url] }
        if (existing != null && resolver.query(existing, arrayOf(MediaStore.Downloads._ID), null, null, null)
                ?.use { it.moveToFirst() } == true) return false
        withMedia(transfer, candidate) { body, mime, extension, checkAudio ->
            val fileName = "$baseName.$extension"
            val output = createOutput(fileName, mime)
            try {
                val total = body.contentLength()
                progress(transfer, fileName, 0, total)
                resolver.openOutputStream(output)?.use { sink ->
                    copyBody(transfer, body, sink, onProgress = { progress(transfer, fileName, it, total) })
                } ?: throw IOException()
                if (checkAudio && !hasOnlyAudio(output)) {
                    throw DownloadFailure("The file returned for audio contains a video track or has no readable audio.")
                }
                publish(transfer, output)
                if (mime == "image/jpeg") runCatching {
                    val name = resolver.query(output, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)
                        ?.use { if (it.moveToFirst()) it.getString(0) else null }
                    if (!name.isNullOrEmpty()) rememberDetails(output, name, candidate)
                }
                synchronized(completed) {
                    if (!transfer.cancelled.get()) {
                        completed[candidate.url] = output
                        if (completed.size > 64) completed.remove(completed.keys.first())
                    }
                }
            } catch (error: Exception) {
                deleteOutput(output)
                throw error
            }
        }
        return true
    }

    private fun saveArchive(transfer: Transfer, items: List<MediaCandidate>, baseName: String) {
        val name = "$baseName.zip"
        val output = createOutput(name, "application/zip")
        try {
            var received = 0L
            resolver.openOutputStream(output)?.let { stream ->
                ZipOutputStream(stream.buffered()).use { zip ->
                    zip.setLevel(Deflater.NO_COMPRESSION)
                    for ((index, candidate) in items.withIndex()) {
                        withMedia(transfer, candidate) { body, _, extension, checkAudio ->
                            if (checkAudio) throw IOException()
                            zip.putNextEntry(ZipEntry("${index + 1}.$extension"))
                            received += copyBody(transfer, body, zip, MAX_ARCHIVE_BYTES - received) {
                                progress(transfer, name, received + it, -1L)
                            }
                            zip.closeEntry()
                        }
                    }
                }
            } ?: throw IOException()
            publish(transfer, output)
        } catch (error: Exception) {
            deleteOutput(output)
            throw error
        }
    }

    private fun <T> withMedia(
        transfer: Transfer,
        candidate: MediaCandidate,
        action: (ResponseBody, String, String, Boolean) -> T
    ): T {
        var url = candidate.url.toHttpUrlOrNull() ?: throw IOException()
        try {
            repeat(6) {
                checkActive(transfer)
                val uri = Uri.parse(url.toString())
                if (!SiteRules.isMedia(uri, commentGif = candidate.label == "GIF") || url.username.isNotEmpty() || url.password.isNotEmpty()) throw IOException()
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
                        if (response.code != 200 || response.header("Content-Range") != null) {
                            val reason = when (response.code) {
                                401, 403, 404, 410 -> "The media link is unavailable. Reopen the post and try again."
                                200, 206 -> "Instagram returned part of a stream instead of a complete file."
                                else -> "The download server returned HTTP ${response.code}."
                            }
                            throw DownloadFailure(reason)
                        }
                        val body = response.body
                        val type = body.contentType()?.let { "${it.type}/${it.subtype}" }
                            ?: throw DownloadFailure("Instagram did not identify the download as a media file.")
                        val reported = mimeAliases[type] ?: type
                        val checkAudio = candidate.label == "Audio" && reported == "video/mp4"
                        val mime = if (checkAudio) "audio/mp4" else reported
                        val extension = mediaExtensions[mime]
                            ?: throw DownloadFailure("Instagram did not return a supported media file.")
                        val expected = when (candidate.label) {
                            "Image", "Cover image", "Profile picture", "GIF" -> "image"
                            "Video" -> "video"
                            "Audio" -> "audio"
                            else -> null
                        }
                        if ((expected != null && mime.substringBefore('/') != expected) ||
                            candidate.label == "GIF" && mime != "image/gif") {
                            throw DownloadFailure("Instagram returned a different file type than requested.")
                        }
                        return action(body, mime, extension, checkAudio)
                    }
                }
            }
            throw IOException()
        } finally {
            transfer.call.set(null)
        }
    }

    private fun copyBody(
        transfer: Transfer,
        body: ResponseBody,
        sink: OutputStream,
        limit: Long = Long.MAX_VALUE,
        onProgress: (Long) -> Unit
    ): Long {
        val total = body.contentLength()
        val tooLarge = "This selection exceeds the file size limit."
        if (total > limit) throw DownloadFailure(tooLarge)
        return body.byteStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            var received = 0L
            var lastUpdate = 0L
            while (true) {
                checkActive(transfer)
                val count = input.read(buffer)
                if (count == -1) break
                if (count > limit - received) throw DownloadFailure(tooLarge)
                sink.write(buffer, 0, count)
                received += count
                val now = android.os.SystemClock.elapsedRealtime()
                if (now - lastUpdate >= 250) {
                    onProgress(received)
                    lastUpdate = now
                }
            }
            if (received == 0L || (total >= 0 && received != total)) throw IOException()
            received
        }
    }

    private fun createOutput(name: String, mime: String): Uri {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, FOLDER)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        return resolver.insert(collection, values)
            ?: throw DownloadFailure("Android couldn’t create a file in Downloads.")
    }

    private fun publish(transfer: Transfer, output: Uri) {
        checkActive(transfer)
        val values = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        if (resolver.update(output, values, null, null) != 1) throw IOException()
    }

    private fun deleteOutput(output: Uri) {
        runCatching { resolver.delete(output, null, null) }
    }

    private fun progress(transfer: Transfer, name: String, received: Long, total: Long) {
        _state.value = TransferState(transfer.id, name, received, total)
    }

    suspend fun copyTo(file: SavedMedia, destination: Uri): Boolean = withContext(Dispatchers.IO) {
        if (destination.scheme != "content" || destination == file.uri) return@withContext false
        try {
            if (!ownedFile(file)) throw IOException()
            resolver.openInputStream(file.uri)?.use { input ->
                resolver.openOutputStream(destination, "wt")?.use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        coroutineContext.ensureActive()
                        val count = input.read(buffer)
                        if (count == -1) break
                        output.write(buffer, 0, count)
                    }
                    true
                } ?: throw IOException()
            } ?: throw IOException()
        } catch (error: Exception) {
            runCatching { DocumentsContract.deleteDocument(resolver, destination) }
            if (error is CancellationException) throw error
            false
        }
    }

    suspend fun preview(candidate: MediaCandidate, page: Uri): Bitmap? = suspendCancellableCoroutine { continuation ->
        val transfer = Transfer(0, SiteRules.origin(page))
        continuation.invokeOnCancellation { transfer.cancel() }
        scope.launch {
            continuation.resume(decodePreview(candidate, transfer))
        }
    }

    private fun decodePreview(candidate: MediaCandidate, transfer: Transfer): Bitmap? {
        return try {
            withMedia(transfer, candidate) { body, mime, _, _ ->
                if (!mime.startsWith("image/")) throw IOException()
                val bytes = ByteArrayOutputStream()
                copyBody(transfer, body, bytes, 12L * 1024 * 1024) { }
                checkActive(transfer)
                val raw = bytes.toByteArray()
                val sizing = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(raw, 0, raw.size, sizing)
                if (sizing.outWidth <= 0 || sizing.outHeight <= 0) throw IOException()
                var sample = 1
                while (maxOf(sizing.outWidth, sizing.outHeight) / sample > 2048) sample *= 2
                BitmapFactory.decodeByteArray(raw, 0, raw.size, BitmapFactory.Options().apply { inSampleSize = sample })
            }
        } catch (_: Exception) {
            null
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
        private const val MAX_ARCHIVE_BYTES = 256L * 1024 * 1024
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
