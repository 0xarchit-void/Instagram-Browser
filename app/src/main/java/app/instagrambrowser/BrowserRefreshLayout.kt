package app.instagrambrowser

import android.content.Context
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.ViewConfiguration
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import kotlin.math.abs

internal class BrowserRefreshLayout(context: Context, attrs: AttributeSet?) : SwipeRefreshLayout(context, attrs) {
    var canStart: ((Float, Float, (Boolean) -> Unit) -> Unit)? = null
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var x = 0f
    private var y = 0f
    private var gesture = 0
    private var allowed = false
    private var rejected = false

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
        if (!isEnabled) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val token = ++gesture
                x = event.x
                y = event.y
                allowed = false
                rejected = x < 2 * slop || x > width - 2 * slop || canChildScrollUp()
                if (!rejected) canStart?.invoke(x, y) { result ->
                    if (token == gesture && !rejected) allowed = result
                }
                return !rejected && super.onInterceptTouchEvent(event)
            }
            MotionEvent.ACTION_MOVE -> {
                if (rejected) return false
                val horizontal = abs(event.x - x)
                val vertical = event.y - y
                if (event.pointerCount != 1 || abs(vertical) > slop && vertical < 0 ||
                    horizontal > slop && horizontal >= vertical) {
                    rejected = true
                    return false
                }
                if (vertical > slop && !allowed) rejected = true
                return allowed && !rejected && super.onInterceptTouchEvent(event)
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                rejected = true
                return false
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                gesture++
                allowed = false
            }
        }
        return super.onInterceptTouchEvent(event)
    }

    // Page-owned nested scroll gestures stay in WebView.
    override fun onStartNestedScroll(child: android.view.View, target: android.view.View, axes: Int, type: Int) = false
}
