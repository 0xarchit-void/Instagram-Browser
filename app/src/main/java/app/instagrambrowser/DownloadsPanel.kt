package app.instagrambrowser

import android.content.Context
import android.text.format.Formatter
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.TextView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal class DownloadsPanel(
    private val context: Context,
    private val scope: CoroutineScope,
    private val downloads: MediaDownloads,
    openFile: (SavedMedia) -> Unit
) {
    val view = LayoutInflater.from(context).inflate(R.layout.downloads_panel, null)
    private val status = view.findViewById<TextView>(R.id.download_status)
    private val progress = view.findViewById<ProgressBar>(R.id.download_progress)
    private val cancel = view.findViewById<View>(R.id.download_cancel)
    private val list = view.findViewById<ListView>(R.id.download_files)
    private val listState = view.findViewById<View>(R.id.download_list_state)
    private val listMessage = view.findViewById<TextView>(R.id.download_list_message)
    private val retry = view.findViewById<View>(R.id.download_list_retry)
    private val files = SavedFilesAdapter()
    private var observing: Job? = null
    private var querying: Job? = null
    private var displayedTransfer: Long? = null

    init {
        list.adapter = files
        list.setOnItemClickListener { _, _, position, _ -> openFile(files.getItem(position)) }
        cancel.setOnClickListener { displayedTransfer?.let { downloads.cancel(it) } }
        retry.setOnClickListener { loadFiles() }
    }

    fun start() {
        val initial = downloads.state.value
        loadFiles()
        observing = scope.launch {
            var last = initial
            downloads.state.collect { state ->
                renderTransfer(state)
                if (state?.saved == true && state !== last) loadFiles()
                last = state
            }
        }
    }

    fun stop() {
        observing?.cancel()
        querying?.cancel()
        observing = null
        querying = null
    }

    private fun renderTransfer(state: TransferState?) {
        val active = state?.takeIf { it.active }
        displayedTransfer = active?.id
        val label = if (active != null) {
            context.getString(R.string.download_size, active.name, Formatter.formatShortFileSize(context, active.received))
        } else state?.message.orEmpty()
        if (status.text != label) status.text = label
        status.visibility = if (label.isBlank()) View.GONE else View.VISIBLE
        progress.visibility = if (active == null) View.GONE else View.VISIBLE
        cancel.visibility = progress.visibility
        if (active != null) {
            progress.isIndeterminate = active.total <= 0
            if (active.total > 0) {
                progress.progress = (100.0 * active.received / active.total).toInt().coerceIn(0, 100)
            }
        }
    }

    private fun loadFiles() {
        querying?.cancel()
        if (files.count == 0) showListMessage(R.string.loading_downloads)
        querying = scope.launch {
            val saved = try {
                downloads.savedFiles()
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                showListMessage(R.string.downloads_unavailable, canRetry = true)
                return@launch
            }
            files.replace(saved)
            if (saved.isEmpty()) {
                showListMessage(R.string.no_downloads)
            } else {
                listState.visibility = View.GONE
                list.visibility = View.VISIBLE
            }
        }
    }

    private fun showListMessage(message: Int, canRetry: Boolean = false) {
        list.visibility = View.GONE
        listMessage.setText(message)
        retry.visibility = if (canRetry) View.VISIBLE else View.GONE
        listState.visibility = View.VISIBLE
    }

    private inner class SavedFilesAdapter : BaseAdapter() {
        private var rows = emptyList<SavedMedia>()

        fun replace(saved: List<SavedMedia>) {
            if (rows == saved) return
            rows = saved
            notifyDataSetChanged()
        }

        override fun getCount() = rows.size
        override fun getItem(position: Int) = rows[position]
        override fun getItemId(position: Int) = position.toLong()

        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val row = convertView as? TextView
                ?: LayoutInflater.from(context).inflate(android.R.layout.simple_list_item_1, parent, false) as TextView
            row.text = getItem(position).name
            return row
        }
    }
}
