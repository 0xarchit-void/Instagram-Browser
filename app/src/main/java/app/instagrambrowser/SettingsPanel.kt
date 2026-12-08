package app.instagrambrowser

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import android.widget.ScrollView
import android.widget.Switch

internal class SettingsPanel(
    context: Context,
    preferences: BrowserPreferences,
    onAction: (Action) -> Unit
) {
    enum class Action { DOWNLOADS, SAVE_MEDIA, REFRESH, OPEN_LINK, CLEAR_CACHE, CLEAR_SESSION, CLEAR_DATA }

    val view = LayoutInflater.from(context).inflate(R.layout.settings_panel, null) as ScrollView
    private val downloads = view.findViewById<View>(R.id.settings_downloads)
    private val saveMedia = view.findViewById<View>(R.id.settings_save_media)
    private val clearCache = view.findViewById<View>(R.id.settings_clear_cache)
    private val clearData = view.findViewById<View>(R.id.settings_clear_data)
    private val clearDataHelp = view.findViewById<View>(R.id.settings_clear_data_help)
    private val toggles = mapOf(
        Option.ORIGINAL to R.id.settings_original,
        Option.ADS to R.id.settings_ads,
        Option.TRACKERS to R.id.settings_trackers,
        Option.DECLUTTER to R.id.settings_declutter,
        Option.PROMOTIONS to R.id.settings_promotions,
        Option.SUGGESTIONS to R.id.settings_suggestions,
        Option.ANIMATION to R.id.settings_animation,
        Option.BACKGROUND_VIDEO to R.id.settings_background_video,
        Option.SWIPE_TABS to R.id.settings_swipe_tabs,
        Option.ASK_FILENAME to R.id.settings_ask_filename
    ).mapValues { (_, id) -> view.findViewById<Switch>(id) }
    private var canSaveMedia = false
    private var scrollOnReturn = 0
    var draft = preferences
        private set

    init {
        downloads.setOnClickListener {
            scrollOnReturn = view.scrollY
            onAction(Action.DOWNLOADS)
        }
        saveMedia.setOnClickListener { onAction(Action.SAVE_MEDIA) }
        clearCache.setOnClickListener { onAction(Action.CLEAR_CACHE) }
        clearData.setOnClickListener { onAction(Action.CLEAR_DATA) }
        view.findViewById<View>(R.id.settings_clear_session).setOnClickListener { onAction(Action.CLEAR_SESSION) }
        view.findViewById<View>(R.id.settings_refresh).setOnClickListener { onAction(Action.REFRESH) }
        view.findViewById<View>(R.id.settings_open_link).setOnClickListener { onAction(Action.OPEN_LINK) }

        for ((option, toggle) in toggles) {
            toggle.text = option.label
            toggle.isChecked = draft[option]
            toggle.setOnCheckedChangeListener { _, checked ->
                draft = draft.with(option, checked)
                if (option == Option.ORIGINAL || option == Option.DECLUTTER) updateToggles()
            }
        }
        updateToggles()
    }

    fun updateAvailability(canSave: Boolean, canClearCache: Boolean, canClearData: Boolean) {
        canSaveMedia = canSave
        saveMedia.isEnabled = canSaveMedia && !draft[Option.ORIGINAL]
        clearCache.isEnabled = canClearCache
        clearData.isEnabled = canClearData
        clearDataHelp.visibility = if (canClearData) View.GONE else View.VISIBLE
    }

    fun restoreFromDownloads() {
        if (!view.isInTouchMode) downloads.requestFocus()
        view.scrollTo(0, scrollOnReturn)
    }

    private fun updateToggles() {
        saveMedia.isEnabled = canSaveMedia && !draft[Option.ORIGINAL]
        for ((option, toggle) in toggles) {
            toggle.isEnabled = when (option) {
                Option.ORIGINAL, Option.ASK_FILENAME -> true
                Option.PROMOTIONS, Option.SUGGESTIONS -> draft.modifies(Option.DECLUTTER)
                else -> !draft[Option.ORIGINAL]
            }
        }
    }
}
