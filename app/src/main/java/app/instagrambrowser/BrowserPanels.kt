package app.instagrambrowser

import android.view.LayoutInflater
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.doOnPreDraw

internal class BrowserPanels(
    private val container: FrameLayout,
    private val onVisibilityChanged: (Boolean) -> Unit
) {
    private var onBack: (() -> Unit)? = null
    private var onDetach: (() -> Unit)? = null
    val isOpen get() = onBack != null

    fun show(
        title: Int,
        body: View,
        onBack: () -> Unit,
        onDetach: (() -> Unit)? = null,
        onShown: (() -> Unit)? = null,
        backLabel: Int = R.string.done
    ) {
        val wasOpen = isOpen
        this.onDetach?.invoke()
        this.onDetach = onDetach
        this.onBack = onBack
        clearContent()
        val root = LayoutInflater.from(container.context).inflate(R.layout.browser_panel, container, false)
        root.accessibilityPaneTitle = container.resources.getString(title)
        root.findViewById<TextView>(R.id.panel_title).setText(title)
        val done = root.findViewById<TextView>(R.id.panel_done)
        done.setText(backLabel)
        done.setOnClickListener { back() }
        root.findViewById<FrameLayout>(R.id.panel_body).addView(body, FrameLayout.LayoutParams(-1, -1))
        container.addView(root)
        container.visibility = View.VISIBLE
        if (!wasOpen) onVisibilityChanged(true)
        root.doOnPreDraw {
            onShown?.invoke()
            if (!root.isInTouchMode && !root.hasFocus()) done.requestFocus()
        }
    }

    fun back() = onBack?.invoke()

    fun dismiss() {
        if (!isOpen) return
        onBack = null
        onDetach?.invoke()
        onDetach = null
        container.visibility = View.GONE
        clearContent()
        onVisibilityChanged(false)
    }

    private fun clearContent() {
        container.findViewById<FrameLayout>(R.id.panel_body)?.removeAllViews()
        container.removeAllViews()
    }
}
