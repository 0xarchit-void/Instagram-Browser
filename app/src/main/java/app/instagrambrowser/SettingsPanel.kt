package app.instagrambrowser

import android.content.Context
import android.view.LayoutInflater
import android.view.View
import android.widget.ScrollView
import android.widget.LinearLayout
import android.widget.EditText
import android.widget.Button
import android.app.AlertDialog
import android.text.InputFilter
import androidx.core.widget.doAfterTextChanged
import android.widget.Switch

internal class SettingsPanel(
    context: Context,
    preferences: BrowserPreferences,
    onAction: (Action) -> Unit,
    usageSummary: String
) {
    enum class Action {
        TOOLS, DOWNLOADS, SAVE_MEDIA, REFRESH, OPEN_LINK, CLEAR_CACHE, CLEAR_SESSION, CLEAR_DATA, BACKUP, ABOUT
    }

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
    private val declutterControls = view.findViewById<LinearLayout>(R.id.settings_declutter_controls)
    private val declutterOptions = listOf(
        Option.HIDE_SIDEBAR, Option.HIDE_FOOTER, Option.HIDE_STORIES, Option.HIDE_NOTES, Option.HIDE_RECENT,
        Option.HIDE_SEARCH, Option.HIDE_EXPLORE, Option.HIDE_REELS, Option.HIDE_MESSAGES,
        Option.HIDE_NOTIFICATIONS, Option.HIDE_CREATE, Option.HIDE_META
    )
    private val optionalToggles = mutableMapOf<Option, Switch>()
    private val muteInput = EditText(context)
    private val choices = mutableMapOf<TextSetting, Button>()
    private val nativeChoices = setOf(TextSetting.TEXT_ZOOM, TextSetting.APPEARANCE, TextSetting.CONTROL_POSITION)
    var draft = preferences
        private set

    init {
        downloads.setOnClickListener {
            scrollOnReturn = view.scrollY
            onAction(Action.DOWNLOADS)
        }
        view.findViewById<View>(R.id.settings_tools).setOnClickListener { onAction(Action.TOOLS) }
        view.findViewById<View>(R.id.settings_backup).setOnClickListener { onAction(Action.BACKUP) }
        view.findViewById<View>(R.id.settings_about).setOnClickListener { onAction(Action.ABOUT) }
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
        for (option in declutterOptions) addSwitch(declutterControls, option)
        muteInput.hint = "Hide words, phrases or @accounts"
        muteInput.filters = arrayOf(InputFilter.LengthFilter(2_000))
        muteInput.setText(draft[TextSetting.MUTES])
        muteInput.doAfterTextChanged { draft = draft.with(TextSetting.MUTES, it.toString()) }
        declutterControls.addView(muteInput, LinearLayout.LayoutParams(-1, -2))
        val navigation = view.findViewById<LinearLayout>(R.id.settings_navigation_controls)
        listOf(Option.FOLLOWING, Option.PULL_REFRESH, Option.CAROUSEL_DRAG).forEach { addSwitch(navigation, it) }
        val display = view.findViewById<LinearLayout>(R.id.settings_display_controls)
        addChoice(display, TextSetting.DATE_FORMAT, "Post dates",
            listOf("site" to "Instagram default", "date" to "Date", "12" to "Date and 12-hour time", "24" to "Date and 24-hour time"))
        addChoice(display, TextSetting.GRID, "Profile grid",
            listOf("site" to "Instagram default", "large" to "Large tiles", "compact" to "Compact tiles"))
        addChoice(display, TextSetting.TEXT_ZOOM, "Page text size",
            listOf("75", "90", "100", "110", "125", "150", "175", "200").map { it to "$it%" })
        addChoice(display, TextSetting.APPEARANCE, "Browser appearance",
            listOf("system" to "System", "light" to "Light", "dark" to "Dark"))
        addChoice(display, TextSetting.CONTROL_POSITION, "Browser button position",
            listOf("start" to "Start", "end" to "End", "low_start" to "Low start", "low_end" to "Low end"))
        val shortcuts = view.findViewById<LinearLayout>(R.id.settings_shortcut_controls)
        listOf(Option.SHORTCUT_SAVE, Option.SHORTCUT_LINK, Option.SHORTCUT_ZOOM, Option.SHORTCUT_PLAY)
            .forEach { addSwitch(shortcuts, it) }
        val playback = view.findViewById<LinearLayout>(R.id.settings_playback_controls)
        listOf(Option.VIDEO_CONTROLS, Option.FAST_HOLD, Option.NO_AUTOPLAY, Option.NO_DOUBLE_LIKE,
            Option.AUTO_ADVANCE, Option.STORY_HOLD, Option.PHOTO_AUDIO, Option.CALL_TIMER, Option.FOCUS_LIMIT, Option.REEL_COUNTER).forEach { addSwitch(playback, it) }
        addChoice(playback, TextSetting.VIDEO_SPEED, "Default video speed",
            listOf("site" to "Instagram default") + listOf("0.5", "0.75", "1", "1.25", "1.5", "1.75", "2").map { it to "${it}×" })
        addChoice(playback, TextSetting.VIDEO_SOUND, "Video sound",
            listOf("site" to "Instagram default", "mute" to "Muted", "unmute" to "Unmuted"))
        addChoice(playback, TextSetting.VIDEO_VOLUME, "Video volume",
            listOf("site" to "Device controls") + listOf("0", "25", "50", "75", "100").map { it to "$it% when supported" })
        addChoice(playback, TextSetting.VIDEO_REPEAT, "Repeat video",
            listOf("site" to "Instagram default", "loop" to "Loop", "once" to "Play once"))
        addChoice(playback, TextSetting.FOCUS_MINUTES, "Daily browsing limit",
            (5..240 step 5).map { it.toString() to "$it min" })
        addChoice(playback, TextSetting.FOCUS_SCOPE, "Limit applies to",
            listOf("reels" to "Reels and Explore", "all" to "All Instagram"))
        if (usageSummary.isNotEmpty()) playback.addView(android.widget.TextView(context).apply { text = usageSummary })
        updateToggles()
    }

    private fun addChoice(parent: LinearLayout, setting: TextSetting, title: String, values: List<Pair<String, String>>) {
        val context = parent.context
        val control = Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            isAllCaps = false
            gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
        }
        fun showValue() {
            control.text = "$title · ${values.first { it.first == draft[setting] }.second}"
        }
        showValue()
        control.setOnClickListener {
            AlertDialog.Builder(context).setTitle(title)
                .setSingleChoiceItems(values.map { it.second }.toTypedArray(), values.indexOfFirst { it.first == draft[setting] }) { dialog, which ->
                    draft = draft.with(setting, values[which].first)
                    showValue()
                    dialog.dismiss()
                }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }
        parent.addView(control, LinearLayout.LayoutParams(-1, -2))
        choices[setting] = control
    }

    private fun addSwitch(parent: LinearLayout, option: Option) {
        val control = Switch(view.context, null, android.R.attr.switchStyle).apply {
            text = option.label
            minHeight = (48 * resources.displayMetrics.density).toInt()
            isChecked = draft[option]
            setOnCheckedChangeListener { _, checked -> draft = draft.with(option, checked) }
        }
        parent.addView(control, LinearLayout.LayoutParams(-1, -2))
        optionalToggles[option] = control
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
        muteInput.isEnabled = draft.modifies(Option.DECLUTTER)
        for ((setting, control) in choices) {
            control.isEnabled = !draft[Option.ORIGINAL] || setting in nativeChoices
        }
        for ((option, toggle) in optionalToggles) {
            toggle.isEnabled = if (option in declutterOptions) draft.modifies(Option.DECLUTTER) else !draft[Option.ORIGINAL]
        }
        for ((option, toggle) in toggles) {
            toggle.isEnabled = when (option) {
                Option.ORIGINAL, Option.ASK_FILENAME -> true
                Option.PROMOTIONS, Option.SUGGESTIONS -> draft.modifies(Option.DECLUTTER)
                else -> !draft[Option.ORIGINAL]
            }
        }
    }
}
