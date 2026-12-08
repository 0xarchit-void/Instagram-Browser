package app.instagrambrowser

import android.content.Context
import android.widget.FrameLayout
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView

internal class BrowserToolsPanel(context: Context) {
    val view = ScrollView(context)
    private val actions = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        val padding = (16 * resources.displayMetrics.density).toInt()
        setPadding(padding, padding / 2, padding, padding)
    }

    init {
        view.addView(actions, FrameLayout.LayoutParams(-1, -2))
    }

    fun action(label: Int, enabled: Boolean = true, run: () -> Unit) {
        actions.addView(Button(view.context, null, android.R.attr.borderlessButtonStyle).apply {
            setText(label)
            isAllCaps = false
            gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
            minHeight = (48 * resources.displayMetrics.density).toInt()
            isEnabled = enabled
            setOnClickListener { run() }
        }, LinearLayout.LayoutParams(-1, -2))
    }
}
