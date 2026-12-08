package app.instagrambrowser

import android.content.ContentResolver
import android.media.ExifInterface
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import java.io.IOException
import java.nio.ByteBuffer
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

internal data class PhotoDetails(val creator: String?, val date: String?)

internal class SavedMediaEdits(private val resolver: ContentResolver) {
    fun extractAac(source: Uri, destination: Uri, checkActive: () -> Unit) {
        val extractor = MediaExtractor()
        try {
            resolver.openAssetFileDescriptor(source, "r")?.use { extractor.setDataSource(it) } ?: throw IOException()
            if (extractor.drmInitData != null) throw IOException()
            val formats = (0 until extractor.trackCount).map { extractor.getTrackFormat(it) }
            val index = formats.indices.singleOrNull { formats[it].getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_AUDIO_AAC }
                ?: throw IOException()
            if (formats.none { it.getString(MediaFormat.KEY_MIME).orEmpty().startsWith("video/") }) throw IOException()
            extractor.selectTrack(index)
            checkActive()
            resolver.openFileDescriptor(destination, "w")?.use { fd ->
                val muxer = MediaMuxer(fd.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                try {
                    val track = muxer.addTrack(formats[index])
                    muxer.start()
                    writeAacSamples(extractor, muxer, track, checkActive)
                    muxer.stop()
                } finally {
                    muxer.release()
                }
            } ?: throw IOException()
        } finally {
            extractor.release()
        }
    }

    private fun writeAacSamples(
        source: MediaExtractor,
        muxer: MediaMuxer,
        track: Int,
        checkActive: () -> Unit
    ) {
        val buffer = ByteBuffer.allocateDirect(1024 * 1024)
        val info = MediaCodec.BufferInfo()
        val start = source.sampleTime
        var last = -1L
        while (source.sampleTrackIndex >= 0) {
            checkActive()
            val flags = source.sampleFlags
            if (flags and (MediaExtractor.SAMPLE_FLAG_ENCRYPTED or MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME) != 0 ||
                source.sampleSize !in 1L..buffer.capacity().toLong() || start < 0) throw IOException()
            buffer.clear()
            val size = source.readSampleData(buffer, 0)
            val timestamp = source.sampleTime - start
            if (size < 1 || timestamp <= last) throw IOException()
            val sync = if (flags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
            info.set(0, size, timestamp, sync)
            muxer.writeSampleData(track, buffer, info)
            last = timestamp
            if (!source.advance()) break
        }
        if (last < 0) throw IOException()
    }

    fun tagJpeg(source: Uri, destination: Uri, fields: PhotoDetails, checkActive: () -> Unit) {
        resolver.openInputStream(source)?.buffered()?.use { input ->
            input.mark(2)
            if (input.read() != 255 || input.read() != 216) throw IOException()
            input.reset()
            resolver.openOutputStream(destination)?.use { output ->
                val buffer = ByteArray(64 * 1024)
                var bytes = 0L
                while (true) {
                    checkActive()
                    val count = input.read(buffer)
                    if (count < 0) break
                    bytes += count
                    if (bytes > MAX_JPEG_BYTES) throw IOException()
                    output.write(buffer, 0, count)
                }
            } ?: throw IOException()
        } ?: throw IOException()
        checkActive()
        resolver.openFileDescriptor(destination, "rw")?.use { fd ->
            val exif = ExifInterface(fd.fileDescriptor)
            fields.creator?.let { exif.setAttribute(ExifInterface.TAG_ARTIST, it) }
            fields.date?.let { value ->
                if (value.length == 10) {
                    val text = "Published " + LocalDate.parse(value)
                    val existing = exif.getAttribute(ExifInterface.TAG_IMAGE_DESCRIPTION).orEmpty()
                    if (text !in existing.lineSequence()) {
                        val published = if (existing.isEmpty()) text else "$existing\n$text"
                        exif.setAttribute(ExifInterface.TAG_IMAGE_DESCRIPTION, published)
                    }
                } else {
                    val timestamp = OffsetDateTime.parse(value)
                    exif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, timestamp.format(exifDate))
                    exif.setAttribute(ExifInterface.TAG_OFFSET_TIME_ORIGINAL, timestamp.offset.id.replace("Z", "+00:00"))
                }
            }
            exif.saveAttributes()
            if (fields.creator != null && exif.getAttribute(ExifInterface.TAG_ARTIST) != fields.creator) throw IOException()
        } ?: throw IOException()
    }

    companion object {
        private const val MAX_JPEG_BYTES = 32L * 1024 * 1024
        private val exifDate = DateTimeFormatter.ofPattern("yyyy:MM:dd HH:mm:ss", Locale.ROOT)
    }
}
