package app.instagrambrowser

import android.content.Context
import android.util.AttributeSet
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.ImageButton
import kotlin.math.abs
import kotlin.math.roundToInt

internal class FloatingSettingsButton(context: Context, attrs: AttributeSet) : ImageButton(context, attrs) {
    var onPositionChanged: (String) -> Unit = {}

    private var placement = TextSetting.CONTROL_POSITION.default
    private val inset = dp(4)
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var tracking = false
    private var dragging = false
    private var moved = false
    private var downX = 0f
    private var downY = 0f
    private var originX = 0f
    private var originY = 0f
    private val parentLayout = OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> reposition() }
    private val startDrag = Runnable {
        if (tracking && isShown) {
            dragging = true
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        }
    }

    fun setPlacement(value: String) {
        placement = value
        reposition()
    }

    fun reposition() {
        if (dragging || !isLaidOut) return
        val bounds = dragBounds() ?: return
        val custom = floatingControlPosition(placement)
        if (custom != null) {
            x = bounds.left + bounds.width() * custom.first / 1000
            y = bounds.top + bounds.height() * custom.second / 1000
            return
        }
        val end = placement.endsWith("end")
        val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
        x = if (end != rtl) bounds.right else bounds.left
        y = when {
            placement.startsWith("top_") -> bounds.top
            placement.startsWith("low_") -> (bounds.bottom - dp(50)).coerceAtLeast(bounds.top)
            else -> (bounds.bottom - dp(60)).coerceAtLeast(bounds.top)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        (parent as? View)?.addOnLayoutChangeListener(parentLayout)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        reposition()
    }

    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, visibility)
        if (tracking && visibility != View.VISIBLE) {
            finishTouch()
            reposition()
        }
    }

    override fun onDetachedFromWindow() {
        finishTouch()
        (parent as? View)?.removeOnLayoutChangeListener(parentLayout)
        super.onDetachedFromWindow()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!isEnabled) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                tracking = true
                downX = event.rawX
                downY = event.rawY
                originX = x
                originY = y
                isPressed = true
                drawableHotspotChanged(event.x, event.y)
                postDelayed(startDrag, ViewConfiguration.getLongPressTimeout().toLong())
            }
            MotionEvent.ACTION_MOVE -> if (tracking) trackMotion(event)
            MotionEvent.ACTION_UP -> if (tracking) {
                trackMotion(event)
                val click = !dragging && !moved
                val position = if (dragging && moved) savedPlacement() else null
                finishTouch()
                if (position != null) onPositionChanged(position)
                else reposition()
                if (click) performClick()
            }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> {
                finishTouch()
                reposition()
            }
        }
        return true
    }

    override fun performClick() = super.performClick()

    private fun trackMotion(event: MotionEvent) {
        val dx = event.rawX - downX
        val dy = event.rawY - downY
        if (!moved && (abs(dx) > slop || abs(dy) > slop)) moved = true
        if (!moved) return
        if (dragging) {
            val bounds = dragBounds() ?: return
            x = (originX + dx).coerceIn(bounds.left, bounds.right)
            y = (originY + dy).coerceIn(bounds.top, bounds.bottom)
        } else {
            removeCallbacks(startDrag)
            isPressed = false
        }
    }

    private fun finishTouch() {
        removeCallbacks(startDrag)
        tracking = false
        dragging = false
        moved = false
        isPressed = false
    }

    private fun savedPlacement(): String? {
        val bounds = dragBounds() ?: return null
        val horizontal = if (bounds.width() == 0f) 0 else ((x - bounds.left) * 1000 / bounds.width()).roundToInt()
        val vertical = if (bounds.height() == 0f) 0 else ((y - bounds.top) * 1000 / bounds.height()).roundToInt()
        return "$horizontal,$vertical"
    }

    private fun dragBounds(): android.graphics.RectF? {
        val host = parent as? View ?: return null
        val left = (host.paddingLeft + inset).toFloat()
        val top = (host.paddingTop + inset).toFloat()
        return android.graphics.RectF(
            left, top,
            (host.width - host.paddingRight - width - inset).toFloat().coerceAtLeast(left),
            (host.height - host.paddingBottom - height - inset).toFloat().coerceAtLeast(top)
        )
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
}
