package app.instagrambrowser

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.preferencesOf
import androidx.datastore.preferences.core.stringPreferencesKey
import org.json.JSONObject
import androidx.datastore.preferences.preferencesDataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import java.io.IOException
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map

private val Context.browserSettings by preferencesDataStore(
    "browser_settings",
    corruptionHandler = ReplaceFileCorruptionHandler { preferencesOf(Option.ORIGINAL.preferenceKey to true) }
)

internal enum class Option(val key: String, val label: String, val default: Boolean) {
    ORIGINAL("original", "Original Mode", false),
    ADS("ads", "Block advertisements", true),
    TRACKERS("trackers", "Block known trackers", true),
    DECLUTTER("declutter", "Declutter website", true),
    SUGGESTIONS("suggestions", "Hide suggested content", false),
    PROMOTIONS("promotions", "Hide app promotions", true),
    ANIMATION("animation", "Reduce decorative animation", false),
    BACKGROUND_VIDEO("background_video", "Pause video when leaving the app", false),
    SWIPE_TABS("swipe_tabs", "Swipe between Instagram tabs", false),
    ASK_FILENAME("ask_filename", "Ask for a filename before saving", false),
    HIDE_SIDEBAR("hide_sidebar", "Hide suggestions sidebar", false),
    HIDE_FOOTER("hide_footer", "Hide the home footer", false),
    HIDE_STORIES("hide_stories", "Hide the home Stories tray", false),
    HIDE_NOTES("hide_notes", "Hide the inbox Notes tray", false),
    HIDE_RECENT("hide_recent_searches", "Hide recent searches", false),
    FOLLOWING("following_home", "Prefer Following on Home", false),
    HIDE_SEARCH("hide_tab_search", "Hide the Search control", false),
    HIDE_EXPLORE("hide_tab_explore", "Hide the Explore control", false),
    HIDE_REELS("hide_tab_reels", "Hide the Reels control", false),
    HIDE_MESSAGES("hide_tab_messages", "Hide the Messages control", false),
    HIDE_NOTIFICATIONS("hide_tab_notifications", "Hide the Notifications control", false),
    HIDE_CREATE("hide_tab_create", "Hide the Create control", false),
    HIDE_META("hide_tab_meta", "Hide the Threads and Meta links", false),
    VIDEO_CONTROLS("video_controls", "Show on-player controls", false),
    FAST_HOLD("fast_hold", "Hold for 2× playback", false),
    NO_AUTOPLAY("no_autoplay", "Pause videos I haven’t started", false),
    NO_DOUBLE_LIKE("no_double_like", "Prevent double-tap likes on videos", false),
    AUTO_ADVANCE("auto_advance", "Auto-scroll after each Reel", false),
    STORY_HOLD("story_hold", "Offer a Hold control in Stories", false),
    FOCUS_LIMIT("focus_limit", "Use a daily browsing limit", false),
    REEL_COUNTER("reel_counter", "Count Reels viewed today", false),
    PULL_REFRESH("pull_refresh", "Pull down to refresh eligible pages", false),
    CAROUSEL_DRAG("carousel_drag", "Drag image carousels with a mouse or stylus", false),
    MESSAGE_GESTURES("message_gestures", "Swipe to reply and hold for message options", true),
    REEL_HOLD_MENU("reel_hold_menu", "Hold a Reel for its options", true),
    PHOTO_AUDIO("photo_audio", "Offer exposed audio clips on photo posts", false),
    CALL_TIMER("call_timer", "Show the timer for an identified connected call", false);

    val preferenceKey = booleanPreferencesKey(key)
}

internal enum class TextSetting(val key: String, val default: String, private val choices: Set<String> = emptySet()) {
    MUTES("feed_mutes", ""),
    VIDEO_SPEED("video_speed", "site", setOf("site", "0.5", "0.75", "1", "1.25", "1.5", "1.75", "2")),
    VIDEO_SOUND("video_sound", "site", setOf("site", "mute", "unmute")),
    VIDEO_VOLUME("video_volume", "site", setOf("site", "0", "25", "50", "75", "100")),
    VIDEO_REPEAT("video_repeat", "site", setOf("site", "loop", "once")),
    FOCUS_MINUTES("focus_minutes", "30", (5..240 step 5).map(Int::toString).toSet()),
    FOCUS_SCOPE("focus_scope", "reels", setOf("reels", "all")),
    DATE_FORMAT("date_format", "site", setOf("site", "date", "12", "24")),
    GRID("profile_grid", "site", setOf("site", "large", "compact")),
    TEXT_ZOOM("text_zoom", "100", setOf("75", "90", "100", "110", "125", "150", "175", "200")),
    APPEARANCE("appearance", "system", setOf("system", "light", "dark")),
    CONTROL_POSITION("control_position", "start", setOf("start", "end", "low_start", "low_end", "top_start", "top_end"));

    val preferenceKey = stringPreferencesKey(key)
    fun validate(value: String) = when (this) {
        MUTES -> value.length <= 2_000
        CONTROL_POSITION -> value in choices || floatingControlPosition(value) != null
        else -> value in choices
    }
}

internal fun floatingControlPosition(value: String): Pair<Int, Int>? {
    val parts = value.split(',', limit = 3)
    if (parts.size != 2 || parts.any { it.length !in 1..4 }) return null
    val x = parts[0].toIntOrNull()?.takeIf { it in 0..1000 } ?: return null
    val y = parts[1].toIntOrNull()?.takeIf { it in 0..1000 } ?: return null
    return x to y
}

internal data class BrowserPreferences(
    private val values: Map<Option, Boolean> = emptyMap(),
    private val texts: Map<TextSetting, String> = emptyMap()
) {
    operator fun get(option: Option) = values[option] ?: option.default

    fun modifies(option: Option) = !this[Option.ORIGINAL] && this[option]

    operator fun get(setting: TextSetting) = texts[setting] ?: setting.default

    fun with(option: Option, enabled: Boolean) = copy(values = values + (option to enabled))

    fun with(setting: TextSetting, value: String) =
        copy(texts = texts + (setting to (value.takeIf(setting::validate) ?: setting.default)))

    fun backup() = JSONObject().apply {
        put("version", 1)
        put("settings", JSONObject().apply {
            Option.entries.forEach { put(it.key, this@BrowserPreferences[it]) }
            TextSetting.entries.forEach { put(it.key, this@BrowserPreferences[it]) }
        })
    }.toString(2)

    fun pageSettings() = JSONObject().apply {
        Option.entries.forEach { put(it.key, modifies(it)) }
        TextSetting.entries.filter { it != TextSetting.CONTROL_POSITION }.forEach { put(it.key, this@BrowserPreferences[it]) }
        put("promotions", modifies(Option.DECLUTTER) && modifies(Option.PROMOTIONS))
    }.toString()

    companion object {
        const val MAX_BACKUP_BYTES = 32 * 1024

        fun importBackup(text: String): SettingsImport? = runCatching {
            val document = JSONObject(text)
            if (document.opt("version") != 1) return null
            val rows = document.optJSONObject("settings") ?: return null
            val options = mutableMapOf<Option, Boolean>()
            val texts = mutableMapOf<TextSetting, String>()
            for (option in Option.entries) {
                if (!rows.has(option.key)) continue
                options[option] = rows.get(option.key) as? Boolean ?: return null
            }
            for (setting in TextSetting.entries) {
                if (!rows.has(setting.key)) continue
                val value = rows.get(setting.key) as? String ?: return null
                if (!setting.validate(value)) return null
                texts[setting] = value
            }
            val known = options.size + texts.size
            if (known == 0) return null
            SettingsImport(options, texts, rows.length() - known)
        }.getOrNull()
    }
}

internal data class SettingsImport(
    val options: Map<Option, Boolean>,
    val texts: Map<TextSetting, String>,
    val unknown: Int
) {
    fun applyTo(current: BrowserPreferences): BrowserPreferences {
        var updated = current
        options.forEach { (item, value) -> updated = updated.with(item, value) }
        texts.forEach { (item, value) -> updated = updated.with(item, value) }
        return updated
    }
}

internal class PreferenceStore(context: Context) {
    private val store = context.applicationContext.browserSettings

    val values = store.data.map { preferences ->
        BrowserPreferences(
            Option.entries.associateWith { preferences[it.preferenceKey] ?: it.default },
            TextSetting.entries.associateWith { preferences[it.preferenceKey]?.takeIf(it::validate) ?: it.default }
        )
    }.catch { error ->
        if (error !is IOException) throw error
        emit(BrowserPreferences(mapOf(Option.ORIGINAL to true)))
    }

    suspend fun save(preferences: BrowserPreferences) {
        store.edit { stored ->
            Option.entries.forEach { stored[it.preferenceKey] = preferences[it] }
            TextSetting.entries.forEach { stored[it.preferenceKey] = preferences[it] }
        }
    }
}
