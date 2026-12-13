package app.instagrambrowser

import android.app.AlertDialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.InputFilter
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged

internal class SettingsPanel(
    private val context: Context,
    preferences: BrowserPreferences,
    private val onAction: (Action) -> Unit,
    private val onNavigate: () -> Unit,
    private val usageSummary: String
) {
    enum class Action {
        TOOLS, DOWNLOADS, SAVE_MEDIA, REFRESH, OPEN_LINK, CLEAR_CACHE, CLEAR_SESSION, CLEAR_DATA, BACKUP, ABOUT
    }

    enum class Section(val title: Int, val summary: Int) {
        PLAYBACK(R.string.settings_playback, R.string.settings_playback_summary),
        FEED(R.string.settings_feed, R.string.settings_feed_summary),
        NAVIGATION(R.string.settings_navigation, R.string.settings_navigation_summary),
        APPEARANCE(R.string.display_options, R.string.settings_appearance_summary),
        USAGE(R.string.settings_usage, R.string.settings_usage_summary),
        DOWNLOADS(R.string.downloads, R.string.settings_downloads_summary),
        PRIVACY(R.string.settings_privacy, R.string.settings_privacy_summary)
    }

    val view = ScrollView(context).apply { isFillViewport = true }
    private val rows = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(4), dp(16), dp(24))
    }
    private val enabledRules = mutableListOf<Pair<View, () -> Boolean>>()
    private val scrollPositions = mutableMapOf<Section?, Int>()
    private var canSaveMedia = false
    private var canClearCache = false
    private var canClearData = false
    private var clearDataHelp: TextView? = null
    var section: Section? = null
        private set
    val title get() = section?.title ?: R.string.settings
    var draft = preferences
        private set

    init {
        view.addView(rows)
        render()
    }

    fun open(next: Section?) {
        rememberScroll()
        section = next
        render()
        onNavigate()
    }

    fun rememberScroll() {
        scrollPositions[section] = view.scrollY
    }

    fun restoreScroll() {
        view.scrollTo(0, scrollPositions[section] ?: 0)
    }

    fun updateAvailability(canSave: Boolean, canClearCache: Boolean, canClearData: Boolean) {
        canSaveMedia = canSave
        this.canClearCache = canClearCache
        this.canClearData = canClearData
        updateEnabled()
    }

    private fun render() {
        rows.removeAllViews()
        enabledRules.clear()
        clearDataHelp = null
        when (section) {
            null -> overview()
            Section.PLAYBACK -> playback()
            Section.FEED -> feed()
            Section.NAVIGATION -> navigation()
            Section.APPEARANCE -> appearance()
            Section.USAGE -> usage()
            Section.DOWNLOADS -> downloads()
            Section.PRIVACY -> privacy()
        }
        updateEnabled()
    }

    private fun overview() {
        heading(R.string.settings_quick_actions)
        action(R.string.browser_tools, Action.TOOLS)
        action(R.string.save_visible_media, Action.SAVE_MEDIA) { canSaveMedia && !draft[Option.ORIGINAL] }
        action(R.string.refresh_instagram, Action.REFRESH)
        heading(R.string.settings_categories)
        for (item in Section.entries) {
            val row = LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(64)
                setPadding(dp(12), dp(9), dp(10), dp(9))
                background = RippleDrawable(
                    ColorStateList.valueOf(themeColor(android.R.attr.colorControlHighlight)),
                    GradientDrawable().apply {
                        setColor((themeColor(android.R.attr.colorForeground) and 0x00FFFFFF) or 0x0B000000)
                        cornerRadius = dp(12).toFloat()
                    },
                    null
                )
                isFocusable = true
                contentDescription = context.getString(R.string.settings_category_label,
                    context.getString(item.title), context.getString(item.summary))
                accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = Button::class.java.name
                    }
                }
                setOnClickListener { open(item) }
            }
            val details = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
            details.addView(TextView(context).apply {
                setText(item.title)
                setTextAppearance(android.R.style.TextAppearance_Material_Body1)
                setTypeface(typeface, Typeface.BOLD)
            })
            details.addView(TextView(context).apply {
                setText(item.summary)
                setTextAppearance(android.R.style.TextAppearance_Material_Body1)
                setTextColor(themeColor(android.R.attr.textColorSecondary))
                setTextSize(13f)
                setPadding(0, dp(2), 0, 0)
            })
            row.addView(details, LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(TextView(context).apply {
                text = if (rows.layoutDirection == View.LAYOUT_DIRECTION_RTL) "‹" else "›"
                setTextColor(themeColor(android.R.attr.textColorSecondary))
                setTextSize(23f)
                gravity = Gravity.CENTER
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(dp(28), -2))
            rows.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(6) })
        }
    }

    private fun playback() {
        heading(R.string.settings_video)
        toggle(Option.VIDEO_CONTROLS)
        toggle(Option.FAST_HOLD)
        toggle(Option.NO_AUTOPLAY)
        toggle(Option.BACKGROUND_VIDEO)
        choice(TextSetting.VIDEO_SPEED, "Default speed", listOf("site" to "Instagram default") +
            listOf("0.5", "0.75", "1", "1.25", "1.5", "1.75", "2").map { it to "${it}×" }, ::customPlayer)
        choice(TextSetting.VIDEO_SOUND, "Sound", listOf("site" to "Instagram default", "mute" to "Muted", "unmute" to "Unmuted"), ::customPlayer)
        choice(TextSetting.VIDEO_VOLUME, "Volume", listOf("site" to "Device controls") +
            listOf("0", "25", "50", "75", "100").map { it to "$it% when supported" }, ::customPlayer)
        choice(TextSetting.VIDEO_REPEAT, "Repeat video", listOf("site" to "Instagram default", "loop" to "Loop", "once" to "Play once"), ::customPlayer)
        heading(R.string.settings_reels)
        help(R.string.settings_gesture_hint)
        toggle(Option.AUTO_ADVANCE)
        toggle(Option.NO_DOUBLE_LIKE)
        heading(R.string.settings_other_media)
        toggle(Option.STORY_HOLD)
        toggle(Option.PHOTO_AUDIO)
        toggle(Option.CALL_TIMER)
    }

    private fun feed() {
        heading(R.string.settings_feed_posts)
        toggle(Option.ADS)
        toggle(Option.FOLLOWING)
        toggle(Option.DECLUTTER)
        toggle(Option.SUGGESTIONS, enabled = ::declutter)
        val input = EditText(context).apply {
            hint = context.getString(R.string.settings_filter_hint)
            filters = arrayOf(InputFilter.LengthFilter(2_000))
            setText(draft[TextSetting.MUTES])
            doAfterTextChanged { draft = draft.with(TextSetting.MUTES, it.toString()) }
        }
        rows.addView(input, LinearLayout.LayoutParams(-1, -2))
        enabledRules.add(input to ::declutter)
        heading(R.string.settings_sections)
        for (option in listOf(Option.HIDE_STORIES, Option.HIDE_NOTES, Option.HIDE_RECENT, Option.HIDE_SIDEBAR,
            Option.HIDE_FOOTER, Option.PROMOTIONS)) toggle(option, enabled = ::declutter)
    }

    private fun navigation() {
        heading(R.string.settings_gestures)
        toggle(Option.SWIPE_TABS)
        toggle(Option.MESSAGE_GESTURES)
        toggle(Option.REEL_HOLD_MENU) { enhanced() && !draft[Option.FAST_HOLD] }
        toggle(Option.PULL_REFRESH)
        toggle(Option.CAROUSEL_DRAG)
        heading(R.string.settings_tabs)
        help(R.string.settings_tabs_hint)
        for (option in listOf(Option.HIDE_SEARCH, Option.HIDE_EXPLORE, Option.HIDE_REELS, Option.HIDE_MESSAGES,
            Option.HIDE_NOTIFICATIONS, Option.HIDE_CREATE, Option.HIDE_META)) toggle(option, enabled = ::declutter)
        heading(R.string.settings_links)
        action(R.string.open_instagram_links, Action.OPEN_LINK)
    }

    private fun appearance() {
        heading(R.string.settings_browser_display)
        choice(TextSetting.APPEARANCE, "Browser theme", listOf("system" to "System", "light" to "Light", "dark" to "Dark")) { true }
        choice(TextSetting.TEXT_ZOOM, "Page text size", listOf("75", "90", "100", "110", "125", "150", "175", "200").map { it to "$it%" }) { true }
        choice(TextSetting.CONTROL_POSITION, "Floating Settings button", floatingPositions, enabled = { true })
        help(R.string.settings_floating_hint)
        heading(R.string.settings_instagram_display)
        choice(TextSetting.DATE_FORMAT, "Post dates", listOf("site" to "Instagram default", "date" to "Date",
            "12" to "Date and 12-hour time", "24" to "Date and 24-hour time"))
        choice(TextSetting.GRID, "Profile grid", listOf("site" to "Instagram default", "large" to "Large tiles", "compact" to "Compact tiles"))
        toggle(Option.ANIMATION)
    }

    private fun usage() {
        heading(R.string.settings_today)
        if (usageSummary.isNotBlank()) {
            rows.addView(TextView(context).apply {
                text = usageSummary
                setPadding(dp(8), dp(4), dp(8), dp(8))
            }, LinearLayout.LayoutParams(-1, -2))
        }
        toggle(Option.REEL_COUNTER)
        heading(R.string.settings_limit)
        toggle(Option.FOCUS_LIMIT)
        choice(TextSetting.FOCUS_MINUTES, "Time per day", (5..240 step 5).map { it.toString() to "$it min" }) {
            draft.modifies(Option.FOCUS_LIMIT)
        }
        choice(TextSetting.FOCUS_SCOPE, "Apply to", listOf("reels" to "Reels and Explore", "all" to "All Instagram")) {
            draft.modifies(Option.FOCUS_LIMIT)
        }
    }

    private fun downloads() {
        action(R.string.settings_saved_files, Action.DOWNLOADS)
        action(R.string.save_visible_media, Action.SAVE_MEDIA) { canSaveMedia && !draft[Option.ORIGINAL] }
        heading(R.string.download_preferences)
        toggle(Option.ASK_FILENAME) { true }
    }

    private fun privacy() {
        heading(R.string.settings_website_mode)
        toggle(Option.ORIGINAL) { true }
        help(R.string.settings_original_hint)
        toggle(Option.TRACKERS)
        heading(R.string.browser_data)
        action(R.string.clear_cache, Action.CLEAR_CACHE) { canClearCache }
        action(R.string.clear_login_session, Action.CLEAR_SESSION)
        action(R.string.clear_browsing_data, Action.CLEAR_DATA) { canClearData }
        clearDataHelp = help(R.string.clear_browsing_data_help)
        heading(R.string.settings_support)
        action(R.string.settings_backup, Action.BACKUP)
        action(R.string.about, Action.ABOUT)
    }

    private fun heading(label: Int) {
        rows.addView(TextView(context).apply {
            setText(label)
            setTextAppearance(android.R.style.TextAppearance_Material_Body1)
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(themeColor(android.R.attr.colorAccent))
            setPadding(dp(8), dp(14), dp(8), dp(6))
            isAccessibilityHeading = true
        }, LinearLayout.LayoutParams(-1, -2))
    }

    private fun help(label: Int) = TextView(context).apply {
        setText(label)
        setTextColor(themeColor(android.R.attr.textColorSecondary))
        setPadding(dp(8), dp(3), dp(8), dp(10))
        rows.addView(this, LinearLayout.LayoutParams(-1, -2))
    }

    private fun button(enabled: () -> Boolean) = Button(context, null, android.R.attr.borderlessButtonStyle).apply {
        isAllCaps = false
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        setPadding(dp(8), dp(8), dp(8), dp(8))
        rows.addView(this, LinearLayout.LayoutParams(-1, -2))
        enabledRules.add(this to enabled)
    }

    private fun action(label: Int, action: Action, enabled: () -> Boolean = { true }) {
        button(enabled).apply {
            setText(label)
            setOnClickListener { rememberScroll(); onAction(action) }
        }
    }

    private fun choice(setting: TextSetting, title: String, choices: List<Pair<String, String>>, enabled: () -> Boolean = ::enhanced) {
        val control = button(enabled)
        fun updateLabel() {
            val value = choices.find { it.first == draft[setting] }?.second ?: context.getString(R.string.settings_custom_position)
            control.text = context.getString(R.string.settings_choice_label, title, value)
        }
        updateLabel()
        control.setOnClickListener {
            AlertDialog.Builder(context).setTitle(title)
                .setSingleChoiceItems(choices.map { it.second }.toTypedArray(), choices.indexOfFirst { it.first == draft[setting] }) { dialog, which ->
                    draft = draft.with(setting, choices[which].first)
                    updateLabel()
                    dialog.dismiss()
                }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }
    }

    private fun toggle(option: Option, enabled: () -> Boolean = ::enhanced) {
        val control = Switch(context).apply {
            text = option.label
            minHeight = dp(48)
            switchPadding = dp(12)
            setPadding(dp(8), dp(8), dp(8), dp(8))
            isChecked = draft[option]
            setOnCheckedChangeListener { _, checked ->
                draft = draft.with(option, checked)
                updateEnabled()
            }
        }
        rows.addView(control, LinearLayout.LayoutParams(-1, -2))
        enabledRules.add(control to enabled)
    }

    private fun updateEnabled() {
        for ((view, enabled) in enabledRules) view.isEnabled = enabled()
        clearDataHelp?.visibility = if (canClearData) View.GONE else View.VISIBLE
    }

    private fun enhanced() = !draft[Option.ORIGINAL]
    private fun declutter() = draft.modifies(Option.DECLUTTER)
    private fun customPlayer() = draft.modifies(Option.VIDEO_CONTROLS)
    private fun dp(value: Int) = (value * context.resources.displayMetrics.density + .5f).toInt()

    private fun themeColor(attribute: Int): Int {
        val value = TypedValue()
        context.theme.resolveAttribute(attribute, value, true)
        return if (value.resourceId != 0) context.getColorStateList(value.resourceId).defaultColor else value.data
    }

    companion object {
        val floatingPositions = listOf(
            "start" to "Lower start", "end" to "Lower end", "top_start" to "Upper start", "top_end" to "Upper end",
            "low_start" to "Bottom start", "low_end" to "Bottom end"
        )
    }
}
