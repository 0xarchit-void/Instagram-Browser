package app.instagrambrowser

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.preferencesOf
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
    ASK_FILENAME("ask_filename", "Ask for a filename before saving", false);

    val preferenceKey = booleanPreferencesKey(key)
}

internal data class BrowserPreferences(private val values: Map<Option, Boolean> = emptyMap()) {
    operator fun get(option: Option) = values[option] ?: option.default

    fun modifies(option: Option) = !this[Option.ORIGINAL] && this[option]

    fun with(option: Option, enabled: Boolean) = BrowserPreferences(values + (option to enabled))
}

internal class PreferenceStore(context: Context) {
    private val store = context.applicationContext.browserSettings

    val values = store.data.map { preferences ->
        BrowserPreferences(Option.entries.associateWith { preferences[it.preferenceKey] ?: it.default })
    }.catch { error ->
        if (error !is IOException) throw error
        emit(BrowserPreferences(mapOf(Option.ORIGINAL to true)))
    }

    suspend fun save(preferences: BrowserPreferences) {
        store.edit { stored ->
            Option.entries.forEach { stored[it.preferenceKey] = preferences[it] }
        }
    }
}
