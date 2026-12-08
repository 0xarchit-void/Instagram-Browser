package app.instagrambrowser

import android.content.Context
import android.view.Gravity
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged

internal class BrowserFind(context: Context, private val browser: BrowserSession, private val close: () -> Unit) :
    LinearLayout(context) {
    private val field = EditText(context).apply {
        setSingleLine()
        setHint(R.string.find_in_page)
        imeOptions = EditorInfo.IME_ACTION_SEARCH
        maxWidth = (360 * resources.displayMetrics.density).toInt()
    }
    private val result = TextView(context)
    private val previous = control("↑", R.string.previous_match) { browser.findNext(false) }
    private val next = control("↓", R.string.next_match) { browser.findNext(true) }
    private val done = control("×", R.string.done, close)

    init {
        orientation = VERTICAL
        val row = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(field, LayoutParams(0, -2, 1f))
            addView(previous)
            addView(next)
            addView(done)
        }
        addView(row, LayoutParams(-1, -2))
        addView(result, LayoutParams(-1, -2))
        result.accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        showResults(0, 0)
        field.doAfterTextChanged {
            val query = it.toString().take(256)
            showResults(0, 0)
            browser.find(query) { index, count, finished ->
                if (finished && query == field.text.toString().take(256)) showResults(index, count)
            }
        }
        field.setOnEditorActionListener { _, id, event ->
            if (id == EditorInfo.IME_ACTION_SEARCH ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_UP)) {
                browser.findNext(event?.isShiftPressed != true)
                true
            } else false
        }
    }

    fun focusInput() {
        field.requestFocus()
        field.post {
            if (field.isAttachedToWindow) context.getSystemService(InputMethodManager::class.java)
                ?.showSoftInput(field, InputMethodManager.SHOW_IMPLICIT)
        }
    }

    fun detach() {
        browser.clearFind()
        context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(field.windowToken, 0)
    }

    private fun showResults(index: Int, count: Int) {
        previous.isEnabled = count > 0
        next.isEnabled = count > 0
        result.text = when {
            field.text.isNullOrEmpty() -> ""
            count == 0 -> resources.getString(R.string.no_matches)
            else -> resources.getString(R.string.find_matches, index + 1, count)
        }
        result.visibility = if (result.text.isNullOrEmpty()) GONE else VISIBLE
    }

    private fun control(label: String, description: Int, action: () -> Unit) = Button(
        context, null, android.R.attr.borderlessButtonStyle
    ).apply {
        text = label
        contentDescription = resources.getString(description)
        minimumWidth = (48 * resources.displayMetrics.density).toInt()
        minWidth = minimumWidth
        setOnClickListener { action() }
    }
}
