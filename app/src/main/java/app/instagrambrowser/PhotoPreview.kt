package app.instagrambrowser

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import kotlin.math.min

internal class PhotoPreview(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val bounds = RectF()
    private var photo: Bitmap? = null
    private var zoom = 1f
    private var offsetX = 0f
    private var offsetY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            val next = (zoom * detector.scaleFactor).coerceIn(1f, 5f)
            val ratio = next / zoom
            offsetX = detector.focusX - width / 2f - (detector.focusX - width / 2f - offsetX) * ratio
            offsetY = detector.focusY - height / 2f - (detector.focusY - height / 2f - offsetY) * ratio
            zoom = next
            invalidate()
            return true
        }
    })

    init {
        minimumHeight = (300 * resources.displayMetrics.density).toInt()
        contentDescription = "Image preview. Pinch to zoom and drag to move."
        setBackgroundColor(android.graphics.Color.BLACK)
    }

    fun setPhoto(bitmap: Bitmap) {
        photo = bitmap
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val bitmap = photo ?: return
        val factor = min(width.toFloat() / bitmap.width, height.toFloat() / bitmap.height) * zoom
        val imageWidth = bitmap.width * factor
        val imageHeight = bitmap.height * factor
        val maxX = ((imageWidth - width) / 2).coerceAtLeast(0f)
        val maxY = ((imageHeight - height) / 2).coerceAtLeast(0f)
        offsetX = offsetX.coerceIn(-maxX, maxX)
        offsetY = offsetY.coerceIn(-maxY, maxY)
        val left = (width - imageWidth) / 2 + offsetX
        val top = (height - imageHeight) / 2 + offsetY
        bounds.set(left, top, left + imageWidth, top + imageHeight)
        canvas.drawBitmap(bitmap, null, bounds, paint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (photo == null) return false
        pinch.onTouchEvent(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                parent.requestDisallowInterceptTouchEvent(true)
                lastX = event.x
                lastY = event.y
            }
            MotionEvent.ACTION_POINTER_UP -> {
                val next = if (event.actionIndex == 0) 1 else 0
                lastX = event.getX(next)
                lastY = event.getY(next)
            }
            MotionEvent.ACTION_MOVE -> if (!pinch.isInProgress && event.pointerCount == 1) {
                offsetX += event.x - lastX
                offsetY += event.y - lastY
                lastX = event.x
                lastY = event.y
                invalidate()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> parent.requestDisallowInterceptTouchEvent(false)
        }
        return true
    }
}
