package app.instagrambrowser

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.time.LocalDate
import java.time.ZonedDateTime

internal class DailyUsage(context: Context, private val onLockChanged: (Boolean) -> Unit) {
    private val storage = context.getSharedPreferences("daily_usage", Context.MODE_PRIVATE)
    private val handler = Handler(Looper.getMainLooper())
    private val tick = Runnable { update() }
    private var day = LocalDate.now()
    private var used = 0L
    private var reelsUsed = 0L
    private var allowance = 0L
    private val reels = linkedSetOf<String>()
    private var preferences = BrowserPreferences()
    private var counting = false
    private var eligible = false
    private var canInterrupt = true
    private var reelsPage = false
    private var last = SystemClock.elapsedRealtime()
    private var rollover = nextMidnight()
    private var dirty = false

    var locked = false
        private set

    init {
        if (storage.getString("day", null) == day.toString()) {
            used = storage.getLong("used", 0L)
            reelsUsed = storage.getLong("reels_used", 0L)
            allowance = storage.getLong("allowance", 0L)
            reels.addAll(storage.getStringSet("reels", emptySet()).orEmpty().take(MAX_REELS))
        }
    }

    fun configure(value: BrowserPreferences, page: BrowserPage?, browsing: Boolean, canInterrupt: Boolean) {
        val segments = page?.uri?.pathSegments.orEmpty()
        val first = segments.firstOrNull()
        val countedPage = page != null && first !in uncountedRoutes &&
            !(first == "direct" && "call" in segments)
        val nextEligible = countedPage && value.modifies(Option.FOCUS_LIMIT)
        val nextCounting = browsing && nextEligible
        val nextReelsPage = first in reelRoutes || segments.getOrNull(1) == "reel"
        if (value == preferences && counting == nextCounting && eligible == nextEligible &&
            reelsPage == nextReelsPage && this.canInterrupt == canInterrupt) return
        updateClock()
        preferences = value
        counting = nextCounting
        eligible = nextEligible
        reelsPage = nextReelsPage
        this.canInterrupt = canInterrupt
        update()
    }

    fun recordReel(id: String) {
        if (!preferences.modifies(Option.REEL_COUNTER)) return
        updateClock()
        if (reels.size < MAX_REELS && reels.add(id)) {
            dirty = true
            if (!handler.hasCallbacks(tick)) handler.postDelayed(tick, 2_000)
        }
    }

    fun summary(): String {
        updateClock()
        val scopeTime = if (reelsOnly) reelsUsed else used
        return buildList {
            if (preferences.modifies(Option.FOCUS_LIMIT)) {
                add("${scopeTime / MINUTE} of ${budget / MINUTE} min used today")
            }
            if (preferences.modifies(Option.REEL_COUNTER)) {
                add(if (reels.size == MAX_REELS) "$MAX_REELS+ Reels today" else "${reels.size} Reels today")
            }
        }.joinToString(" · ")
    }

    val reelsOnly get() = preferences[TextSetting.FOCUS_SCOPE] == "reels"
    private val budget get() = preferences[TextSetting.FOCUS_MINUTES].toLong() * MINUTE + allowance

    fun extend() {
        updateClock()
        if (locked) {
            allowance += 5 * MINUTE
            dirty = true
        }
        update()
    }

    fun flush() {
        updateClock()
        persist()
    }

    fun dispose() {
        handler.removeCallbacks(tick)
        flush()
    }

    private fun update() {
        updateClock()
        handler.removeCallbacks(tick)
        val remaining = budget - if (reelsOnly) reelsUsed else used
        val applies = eligible && (!reelsOnly || reelsPage)
        val next = applies && remaining <= 0 && (locked || counting && canInterrupt)
        if (locked != next) {
            locked = next
            onLockChanged(next)
        }
        if (counting || locked) {
            val delay = if (!locked && applies && canInterrupt) remaining else MINUTE
            handler.postDelayed(tick, minOf(delay, MINUTE, rollover - last).coerceAtLeast(100L))
        }
        persist()
    }

    private fun updateClock() {
        val now = SystemClock.elapsedRealtime()
        val today = LocalDate.now()
        if (day != today) {
            day = today
            used = 0
            reelsUsed = 0
            allowance = 0
            reels.clear()
            last = maxOf(last, minOf(now, rollover))
            dirty = true
        }
        if (counting && !locked && now > last) {
            val delta = now - last
            used += delta
            if (reelsPage) reelsUsed += delta
            dirty = true
        }
        last = now
        rollover = nextMidnight()
    }

    private fun persist() {
        if (!dirty) return
        dirty = false
        storage.edit().putString("day", day.toString()).putLong("used", used)
            .putLong("reels_used", reelsUsed).putLong("allowance", allowance)
            .putStringSet("reels", reels.toSet()).apply()
    }

    private fun nextMidnight(): Long {
        val now = ZonedDateTime.now()
        val midnight = now.toLocalDate().plusDays(1).atStartOfDay(now.zone)
        return SystemClock.elapsedRealtime() + midnight.toInstant().toEpochMilli() - now.toInstant().toEpochMilli()
    }

    private companion object {
        const val MINUTE = 60_000L
        const val MAX_REELS = 1_000
        val reelRoutes = setOf("reel", "reels", "explore")
        val uncountedRoutes = setOf("accounts", "call", "challenge", "checkpoint", "oauth", "web")
    }
}
