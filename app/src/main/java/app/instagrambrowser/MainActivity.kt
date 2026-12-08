package app.instagrambrowser

import android.app.AlertDialog
import android.app.PictureInPictureParams
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ClipDescription
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.graphics.Rect
import android.util.Rational
import android.net.Uri
import android.os.Bundle
import android.os.PersistableBundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.CookieManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONTokener

class MainActivity : ComponentActivity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var browser: BrowserSession
    private lateinit var chrome: BrowserChrome
    private lateinit var store: PreferenceStore
    private lateinit var usage: DailyUsage
    private var resumed = false
    private val downloads by lazy(LazyThreadSafetyMode.NONE) { MediaDownloads.get(this) }
    private lateinit var root: FrameLayout
    private lateinit var content: FrameLayout
    private lateinit var browserHost: FrameLayout
    private lateinit var refreshLayout: BrowserRefreshLayout
    private lateinit var findHost: FrameLayout
    private lateinit var focusExtend: View
    private var find: BrowserFind? = null
    private var contextualDialog: AlertDialog? = null
    private val bookmarks by lazy(LazyThreadSafetyMode.NONE) { BrowserBookmarks(this) }
    private val settingsBackup by lazy(LazyThreadSafetyMode.NONE) { SettingsBackup(this) }
    private var settingsExport: String? = null
    private val exportSettings = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val backup = settingsExport
        settingsExport = null
        if (uri != null && backup != null) scope.launch {
            toast(if (settingsBackup.write(uri, backup)) "Settings exported." else "Couldn’t export settings.")
        }
    }
    private val importSettings = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            val backup = settingsBackup.read(uri)
            if (backup == null) toast("The settings file is invalid or too large.")
            else previewSettings(backup)
        }
    }
    private lateinit var fullscreenHost: FrameLayout
    private lateinit var panels: BrowserPanels
    private lateinit var settingsButton: View
    private lateinit var recovery: View
    private lateinit var focusLock: View
    private lateinit var focusHome: Button
    private var browserFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
    private lateinit var recoveryMessage: TextView
    private lateinit var loadingIndicator: View
    private val showLoading = Runnable { loadingIndicator.visibility = View.VISIBLE }
    private var waitingForPage = false
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var fullscreenControls: View? = null
    private var pipStarting = false
    private var pipAllowed = false
    private var preferences = BrowserPreferences()
    private var settingsPanel: SettingsPanel? = null
    private var prefsReady = false
    private var resetting = false
    private var keyboardVisible = false
    private var pendingLink: Uri? = null
    private var downloadDialog: AlertDialog? = null
    private var previewJob: Job? = null
    private var pendingFileCopy: SavedMedia? = null
    private val saveCopy = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val file = pendingFileCopy
        pendingFileCopy = null
        val target = result.data?.data
        if (file != null && target != null && result.resultCode == RESULT_OK) {
            scope.launch {
                toast(if (downloads.copyTo(file, target)) "Copy saved." else "Couldn’t save a copy.")
            }
        }
    }

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            when {
                fullscreenCallback != null -> exitFullscreen()
                panels.isOpen -> panels.back()
                usage.locked -> leaveFocusPage()
                find != null -> closeFind()
                browser.canGoBack -> browser.goBack { if (!moveTaskToBack(true)) finish() }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContentView(R.layout.activity_main)
        root = findViewById(R.id.root)
        content = findViewById(R.id.content)
        browserHost = findViewById(R.id.browser_host)
        refreshLayout = findViewById(R.id.browser_refresh)
        findHost = findViewById(R.id.find_host)
        fullscreenHost = findViewById(R.id.fullscreen_host)
        recovery = findViewById(R.id.recovery)
        focusLock = findViewById(R.id.focus_lock)
        focusHome = findViewById(R.id.focus_home)
        focusExtend = findViewById(R.id.focus_extend)
        focusLock.accessibilityPaneTitle = getString(R.string.daily_limit_reached)
        focusLock.isFocusableInTouchMode = true
        recoveryMessage = findViewById(R.id.recovery_message)
        loadingIndicator = findViewById(R.id.browser_loading)
        settingsButton = findViewById(R.id.browser_settings)
        browserFocusability = browserHost.descendantFocusability
        usage = DailyUsage(this, ::showFocusLock)
        panels = BrowserPanels(findViewById(R.id.panel)) { open ->
            updateControls()
            if (!open && !settingsButton.isInTouchMode) settingsButton.requestFocus()
        }
        settingsButton.setOnClickListener { showSettings() }
        focusHome.setOnClickListener { leaveFocusPage() }
        focusExtend.setOnClickListener { usage.extend() }
        findViewById<View>(R.id.retry).setOnClickListener { browser.refresh() }
        root.setOnApplyWindowInsetsListener { _, insets -> applyInsets(insets) }
        root.requestApplyInsets()
        onBackPressedDispatcher.addCallback(this, back)

        store = PreferenceStore(this)
        chrome = BrowserChrome(this) { browser.pageContext }
        browser = BrowserSession(
            browserHost, chrome::clientFor, ::openExternalLink, ::showRecovery, ::updateLoading,
            ::updateControls, ::resetChrome, ::offerDownload, ::rememberPlayback, usage::recordReel,
            ::rememberReelAutoScroll, ::runShortcut, ::showContextActions
        )
        refreshLayout.canStart = browser::refreshTarget
        refreshLayout.setOnChildScrollUpCallback { _, _ -> browser.canScrollUp() }
        refreshLayout.setOnRefreshListener {
            if (browser.canPullToRefresh && refreshLayout.isEnabled) browser.refresh()
            else refreshLayout.isRefreshing = false
        }
        settingsExport = savedInstanceState?.getString(SETTINGS_EXPORT)
        if (savedInstanceState == null) pendingLink = incomingLink(intent)
        savedInstanceState?.getBundle(FILE_COPY)?.let { pending ->
            val uri = pending.getParcelable("uri", Uri::class.java)
            val name = pending.getString("name")
            val mime = pending.getString("mime")
            if (uri != null && name != null && mime != null) pendingFileCopy = SavedMedia(uri, name, mime)
        }
        scope.launch {
            preferences = store.values.first()
            withContext(Dispatchers.IO) { browser.prepareScripts() }
            browser.preferencesChanged(preferences)
            applyAppearance()
            prefsReady = true
            val link = pendingLink
            pendingLink = null
            browser.start(savedInstanceState?.getBundle(WEB_STATE), link)
            updateControls()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val link = incomingLink(intent) ?: return
        if (prefsReady && !resetting) openInBrowser(link) else pendingLink = link
    }

    private fun incomingLink(intent: Intent): Uri? {
        if (intent.action != Intent.ACTION_VIEW && intent.action != Intent.ACTION_SEND) return null
        return InstagramLinks.fromIntent(intent).also {
            if (it == null) toast(getString(R.string.instagram_links_only))
        }
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        browser.resume()
        updateControls()
    }

    override fun onPause() {
        resumed = false
        browser.pause(keepPlayback = isInPictureInPictureMode || pipStarting)
        updateControls()
        usage.flush()
        super.onPause()
    }

    override fun onStop() {
        if (!isInPictureInPictureMode) browser.endPictureInPicture()
        browser.stop()
        if (browser.canClearCache) scope.launch(Dispatchers.IO) { CookieManager.getInstance().flush() }
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        val webState = Bundle()
        if (browser.saveState(webState) != null) outState.putBundle(WEB_STATE, webState)
        pendingFileCopy?.let { file ->
            outState.putBundle(FILE_COPY, Bundle().apply {
                putParcelable("uri", file.uri)
                putString("name", file.name)
                putString("mime", file.mimeType)
            })
        }
        settingsExport?.let { outState.putString(SETTINGS_EXPORT, it) }
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        loadingIndicator.removeCallbacks(showLoading)
        closeFind(restoreFocus = false)
        panels.dismiss()
        scope.cancel()
        resetChrome()
        browser.dispose()
        usage.dispose()
        super.onDestroy()
    }

    private fun applyInsets(insets: WindowInsets): WindowInsets {
        val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsets.Type.ime())
        content.updatePadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
        val cutout = insets.getInsets(WindowInsets.Type.displayCutout())
        fullscreenHost.updatePadding(cutout.left, cutout.top, cutout.right, cutout.bottom)
        val imeVisible = insets.isVisible(WindowInsets.Type.ime())
        if (keyboardVisible != imeVisible) {
            keyboardVisible = imeVisible
            updateControls()
        }
        return WindowInsets.CONSUMED
    }

    private fun View.updatePadding(left: Int, top: Int, right: Int, bottom: Int) {
        if (paddingLeft != left || paddingTop != top || paddingRight != right || paddingBottom != bottom) {
            setPadding(left, top, right, bottom)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (::browser.isInitialized) updateControls()
    }

    private fun showFocusLock(locked: Boolean) {
        focusHome.setText(if (usage.reelsOnly) R.string.focus_home else R.string.focus_exit)
        if (locked && fullscreenCallback != null) exitFullscreen()
        focusLock.visibility = if (locked) View.VISIBLE else View.GONE
        if (locked) {
            closeFind()
            if (focusLock.isInTouchMode) focusLock.requestFocus() else focusExtend.requestFocus()
        }
        browser.setFocusLocked(locked)
        updatePageVisibility()
        updateBack()
        updateRefresh()
    }

    private fun leaveFocusPage() {
        if (usage.reelsOnly) openInBrowser(Uri.parse(SiteRules.HOME))
        else if (!moveTaskToBack(true)) finish()
    }

    private fun updateControls() {
        val hasPanel = panels.isOpen
        val fullscreen = fullscreenCallback != null
        settingsButton.visibility = if (prefsReady && !keyboardVisible && !hasPanel && !fullscreen && !resetting && find == null) {
            View.VISIBLE
        } else View.INVISIBLE
        if (::browser.isInitialized) {
            browser.setCovered(hasPanel || fullscreen || find != null || !hasWindowFocus() || recovery.visibility != View.GONE)
            usage.configure(preferences, browser.pageContext, resumed && !hasPanel && hasWindowFocus(),
                canInterrupt = !keyboardVisible && !isInPictureInPictureMode && !pipStarting)
        }
        updatePageVisibility()
        updateBack()
        updateRefresh()
    }

    private fun updateRefresh() {
        if (!::browser.isInitialized) return
        val enabled = preferences.modifies(Option.PULL_REFRESH) && !panels.isOpen && !usage.locked &&
            fullscreenCallback == null && find == null && !keyboardVisible && !resetting
        if (!enabled && refreshLayout.isRefreshing) refreshLayout.isRefreshing = false
        if (refreshLayout.isEnabled != enabled) refreshLayout.isEnabled = enabled
    }

    private fun updateBack() {
        val enabled = panels.isOpen || fullscreenCallback != null || usage.locked || find != null ||
            (::browser.isInitialized && browser.canGoBack)
        if (back.isEnabled != enabled) back.isEnabled = enabled
    }

    private fun updatePageVisibility() {
        val hidePage = panels.isOpen || usage.locked
        browserHost.importantForAccessibility = if (hidePage) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        browserHost.descendantFocusability = if (hidePage) ViewGroup.FOCUS_BLOCK_DESCENDANTS else browserFocusability
    }

    private fun showRecovery(message: String?) {
        if (message == null && recovery.visibility == View.GONE) return
        recovery.visibility = if (message == null) View.GONE else View.VISIBLE
        recoveryMessage.text = message.orEmpty()
        browserHost.visibility = if (message == null) View.VISIBLE else View.INVISIBLE
    }

    private fun updateLoading(active: Boolean) {
        if (!active) refreshLayout.isRefreshing = false
        if (waitingForPage == active) return
        waitingForPage = active
        loadingIndicator.removeCallbacks(showLoading)
        if (!active) {
            loadingIndicator.visibility = View.GONE
        }
        else if (loadingIndicator.visibility != View.VISIBLE) loadingIndicator.postDelayed(showLoading, 300)
    }

    private fun openExternalLink(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            toast("No browser is available to open this link.")
        }
    }

    internal fun enterFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (fullscreenCallback != null) {
            callback.onCustomViewHidden()
            return
        }
        closeFind()
        fullscreenCallback = callback
        fullscreenHost.addView(view, FrameLayout.LayoutParams(-1, -1))
        val controls = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = Gravity.END
            addView(Button(context).apply {
                setText(R.string.exit_fullscreen)
                setOnClickListener { exitFullscreen() }
            })
        }
        fullscreenControls = controls
        fullscreenHost.addView(controls, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END))
        if (packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) && WebView.getCurrentWebViewPackage() != null) {
            val pip = Button(this).apply {
                setText(R.string.pip)
                visibility = View.GONE
                setOnClickListener { enterManualPip(view) }
            }
            controls.addView(pip)
            fun updatePip() {
                browser.fullscreenVideoSize { size ->
                    if (fullscreenCallback === callback && size != null) {
                        pipAllowed = true
                        pip.visibility = View.VISIBLE
                    }
                }
            }
            controls.post(::updatePip)
            controls.postDelayed(::updatePip, 450)
        }
        fullscreenHost.visibility = View.VISIBLE
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsets.Type.systemBars())
        }
        updateControls()
    }

    private fun enterManualPip(videoView: View) {
        val callback = fullscreenCallback ?: return
        if (!pipAllowed || !resumed || pipStarting || isInPictureInPictureMode) return
        browser.fullscreenVideoSize { size ->
            if (fullscreenCallback !== callback || !resumed || size == null) return@fullscreenVideoSize
            val rect = Rect()
            if (!videoView.getGlobalVisibleRect(rect) || rect.isEmpty) return@fullscreenVideoSize
            val ratio = (size.first.toFloat() / size.second).coerceIn(.43f, 2.32f)
            val params = PictureInPictureParams.Builder().setAutoEnterEnabled(false)
                .setAspectRatio(Rational((ratio * 1000).toInt(), 1000)).setSourceRectHint(rect).build()
            pipStarting = true
            fullscreenControls?.visibility = View.INVISIBLE
            val entered = runCatching { enterPictureInPictureMode(params) }.getOrDefault(false)
            if (!entered) {
                pipStarting = false
                fullscreenControls?.visibility = View.VISIBLE
                toast("Picture in picture is unavailable for this video.")
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        pipStarting = false
        fullscreenControls?.visibility = if (isInPictureInPictureMode) View.INVISIBLE else View.VISIBLE
        if (!isInPictureInPictureMode && !resumed) {
            root.post {
                if (!resumed && !this.isInPictureInPictureMode) browser.endPictureInPicture()
            }
        }
        updateControls()
    }

    internal fun exitFullscreen() {
        val callback = fullscreenCallback ?: return
        fullscreenCallback = null
        fullscreenControls = null
        pipAllowed = false
        fullscreenHost.removeAllViews()
        fullscreenHost.visibility = View.GONE
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        window.insetsController?.show(WindowInsets.Type.systemBars())
        callback.onCustomViewHidden()
        updateControls()
    }

    private fun resetChrome() {
        closeFind(restoreFocus = false)
        contextualDialog?.dismiss()
        downloadDialog?.dismiss()
        chrome.reset()
        exitFullscreen()
    }

    private fun showSettings() {
        val settings = SettingsPanel(this, preferences, ::handleSettingsAction, usage.summary())
        settingsPanel = settings
        showSettings(settings, returning = false)
    }

    private fun showSettings(settings: SettingsPanel, returning: Boolean) {
        settings.updateAvailability(
            canSave = !preferences[Option.ORIGINAL] && browser.trustedPage != null,
            canClearCache = browser.canClearCache,
            canClearData = browser.canClearBrowserData
        )
        panels.show(
            R.string.settings,
            settings.view,
            onBack = { closePanel() },
            onShown = if (returning) settings::restoreFromDownloads else null
        )
    }

    private fun handleSettingsAction(action: SettingsPanel.Action) {
        when (action) {
            SettingsPanel.Action.TOOLS -> {
                closePanel()
                showTools()
            }
            SettingsPanel.Action.BACKUP -> {
                closePanel()
                showBackupOptions()
            }
            SettingsPanel.Action.ABOUT -> {
                closePanel()
                showAbout()
            }
            SettingsPanel.Action.DOWNLOADS -> showDownloads()
            SettingsPanel.Action.SAVE_MEDIA -> {
                closePanel()
                if (!browser.inspectVisibleMedia()) toast("Open an Instagram post with Original Mode off.")
            }
            SettingsPanel.Action.REFRESH -> closePanel(refreshPage = true)
            SettingsPanel.Action.OPEN_LINK -> showLinkOptions()
            SettingsPanel.Action.CLEAR_CACHE -> {
                browser.clearCache()
                toast("Browser cache cleared.")
            }
            SettingsPanel.Action.CLEAR_SESSION -> {
                confirm("Clear login session?", "Instagram login cookies will be removed from this device.") {
                    resetBrowser(full = false)
                }
            }
            SettingsPanel.Action.CLEAR_DATA -> {
                confirm("Clear all browsing data?", "This removes the browsing history, cache, site storage, and login session.") {
                    resetBrowser(full = true)
                }
            }
        }
    }

    private fun closePanel(refreshPage: Boolean = false) {
        val changed = settingsPanel?.draft
        settingsPanel = null
        panels.dismiss()
        if (changed != null) applyPreferences(changed)
        if (refreshPage) browser.refresh()
    }

    private fun rememberPlayback(setting: TextSetting, value: String) {
        if (panels.isOpen || !resumed) return
        applyPreferences(preferences.with(setting, value))
    }

    private fun rememberReelAutoScroll(enabled: Boolean) {
        if (panels.isOpen || !resumed || usage.locked || resetting) return
        applyPreferences(preferences.with(Option.AUTO_ADVANCE, enabled))
    }

    private fun applyPreferences(changed: BrowserPreferences) {
        if (changed == preferences) return
        val previous = preferences
        preferences = changed
        browser.preferencesChanged(changed)
        if (previous[TextSetting.APPEARANCE] != changed[TextSetting.APPEARANCE] ||
            previous[TextSetting.CONTROL_POSITION] != changed[TextSetting.CONTROL_POSITION]) applyAppearance()
        updateControls()
        scope.launch {
            try {
                store.save(changed)
            } catch (_: IOException) {
                toast("Settings could not be saved.")
            }
        }
    }

    private fun showTools() {
        val uri = browser.trustedPage
        val route = uri?.pathSegments?.firstOrNull()
        val pageAvailable = uri != null && !usage.locked
        val pageTools = pageAvailable && !preferences[Option.ORIGINAL]
        val shareable = uri?.let(InstagramLinks::cleanShareable) != null ||
            pageTools && route in setOf(null, "reels", "explore")
        val tools = BrowserToolsPanel(this)
        tools.action(R.string.find_in_page, pageAvailable) { closePanel(); showFind() }
        tools.action(R.string.copy_clean_link, shareable) { closePanel(); useCleanLink(share = false) }
        tools.action(R.string.share_link, shareable) { closePanel(); useCleanLink(share = true) }
        tools.action(R.string.copy_visible_text, pageTools) { closePanel(); copyVisibleText() }
        tools.action(R.string.bookmark_page, uri?.let(InstagramLinks::bookmarkable) != null) {
            closePanel()
            uri?.let(InstagramLinks::bookmarkable)?.let { editBookmark(BrowserBookmark(it, it.path.orEmpty())) }
        }
        tools.action(R.string.bookmarks) { showBookmarks() }
        tools.action(R.string.page_details, pageTools) { closePanel(); showPageDetails() }
        if (pageTools && preferences[Option.PHOTO_AUDIO] && route !in setOf("direct", "accounts", "stories")) {
            tools.action(R.string.photo_audio) {
                closePanel()
                browser.evaluateOnPage("window.__igBrowserPage?.extras?.offerPhotoAudio()") {
                    if (it != "true") toast(getString(R.string.photo_audio_unavailable))
                }
            }
        }
        tools.action(R.string.scroll_to_top, pageAvailable && route !in setOf("reels", "reel", "stories", "direct")) {
            closePanel()
            browser.scrollToTop()
        }
        tools.action(R.string.zoom, pageAvailable) { closePanel(); showZoom() }
        tools.action(R.string.play_pause_video, pageTools && route !in setOf("stories", "direct", "accounts")) {
            closePanel()
            if (!browser.playPause { played -> if (played != "true") toast("No eligible video is visible.") }) {
                toast("No eligible video is visible.")
            }
        }
        panels.show(R.string.browser_tools, tools.view, onBack = ::closePanelWithoutRefresh)
    }

    private fun closePanelWithoutRefresh() = closePanel()

    private fun showFind() {
        if (!browser.canFind || usage.locked || fullscreenCallback != null || resetting) return
        if (find != null) {
            find?.focusInput()
            return
        }
        val bar = BrowserFind(this, browser) { closeFind() }
        val background = android.util.TypedValue()
        theme.resolveAttribute(android.R.attr.windowBackground, background, true)
        if (background.resourceId != 0) bar.setBackgroundResource(background.resourceId)
        else bar.setBackgroundColor(background.data)
        find = bar
        findHost.addView(bar, FrameLayout.LayoutParams(-1, -2))
        findHost.visibility = View.VISIBLE
        updateControls()
        bar.focusInput()
    }

    private fun closeFind(restoreFocus: Boolean = true) {
        val bar = find ?: return
        find = null
        bar.detach()
        findHost.removeAllViews()
        findHost.visibility = View.GONE
        if (restoreFocus && !panels.isOpen && !usage.locked) browser.focusPage()
        updateControls()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.isCtrlPressed && event.isShiftPressed && !event.isAltPressed && !event.isMetaPressed &&
            event.keyCode == KeyEvent.KEYCODE_L && preferences.modifies(Option.SHORTCUT_LINK) && !keyboardVisible &&
            find == null && !panels.isOpen && !usage.locked && fullscreenCallback == null && browser.hasPageFocus()) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                browser.evaluateOnPage("window.__igBrowserPage?.tools?.allowsShortcut() === true") { result ->
                    if (result == "true" && resumed && !panels.isOpen && hasWindowFocus()) useCleanLink(share = false)
                }
            }
            return true
        }
        if (find != null && event.isCtrlPressed && event.keyCode == KeyEvent.KEYCODE_F && !event.isAltPressed) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) find?.focusInput()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun runShortcut(action: String) {
        if (!resumed || panels.isOpen || usage.locked || resetting || fullscreenCallback != null || keyboardVisible) return
        when (action) {
            "find" -> showFind()
            "save" -> if (preferences[Option.SHORTCUT_SAVE]) browser.inspectVisibleMedia()
            "zoom-in" -> if (preferences[Option.SHORTCUT_ZOOM]) browser.zoom(1.25f)
            "zoom-out" -> if (preferences[Option.SHORTCUT_ZOOM]) browser.zoom(.8f)
        }
    }

    private fun showZoom() {
        val page = browser.pageContext ?: return
        val labels = arrayOf("Zoom in", "Zoom out", "Reset page zoom", "Page text size")
        showPageDialog(AlertDialog.Builder(this).setTitle(R.string.zoom).setItems(labels) { _, selected ->
            if (browser.pageContext != page) return@setItems
            when (selected) {
                0 -> browser.zoom(1.25f)
                1 -> browser.zoom(.8f)
                2 -> browser.resetZoom()
                else -> showTextSize()
            }
        })
    }

    private fun showTextSize() {
        val steps = listOf("75", "90", "100", "110", "125", "150", "175", "200")
        showPageDialog(AlertDialog.Builder(this).setTitle("Page text size")
            .setSingleChoiceItems(steps.map { "$it%" }.toTypedArray(), steps.indexOf(preferences[TextSetting.TEXT_ZOOM])) { dialog, index ->
                applyPreferences(preferences.with(TextSetting.TEXT_ZOOM, steps[index]))
                dialog.dismiss()
            })
    }

    private fun useCleanLink(share: Boolean) {
        val page = browser.pageContext ?: return
        fun show(link: Uri) {
            if (share) shareLink(link)
            else copyText(getString(R.string.copy_clean_link), link.toString())
        }
        InstagramLinks.cleanShareable(page.uri)?.let {
            show(it)
            return
        }
        val started = !preferences[Option.ORIGINAL] &&
            browser.evaluateOnPage("window.__igBrowserPage?.tools?.visiblePermalink()") { raw ->
                val link = stringResult(raw)?.let(InstagramLinks::fromInput)?.let(InstagramLinks::cleanShareable)
                if (link == null) toast("Open an Instagram post, Reel, or profile to copy or share its link.")
                else show(link)
            }
        if (!started) toast("Open an Instagram post, Reel, or profile to copy or share its link.")
    }

    private fun shareLink(link: Uri) {
        startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND)
            .setType("text/plain").putExtra(Intent.EXTRA_TEXT, link.toString()), getString(R.string.share_link)))
    }

    private fun copyVisibleText() {
        val privatePage = browser.trustedPage?.pathSegments?.firstOrNull() == "direct"
        browser.evaluateOnPage("window.__igBrowserPage?.tools?.selectionText()") { raw ->
            val selected = stringResult(raw)?.take(8000)
            if (selected.isNullOrBlank()) toast("Select visible post, comment, or message text first.")
            else copyText(getString(R.string.copy_visible_text), selected, sensitive = privatePage)
        }
    }

    private fun copyText(label: String, value: String, sensitive: Boolean = false) {
        val clip = ClipData.newPlainText(label, value)
        if (sensitive) clip.description.extras = PersistableBundle().apply {
            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
        }
        getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
    }

    private fun stringResult(raw: String?): String? =
        runCatching { JSONTokener(raw.orEmpty()).nextValue() }.getOrNull() as? String

    private fun showContextActions(page: BrowserPage, link: Uri?, media: MediaOptions?, privatePage: Boolean) {
        if (page != browser.pageContext || !resumed || panels.isOpen || usage.locked || find != null ||
            downloadDialog != null || contextualDialog != null) return
        val options = mutableListOf<Pair<Int, () -> Unit>>()
        link?.let { url ->
            val clean = InstagramLinks.cleanShareable(url)
            options += R.string.open_site_link to {
                if (SiteRules.isSite(url)) openInBrowser(url) else openExternalLink(url)
            }
            if (clean != null) {
                options += R.string.copy_clean_link to { copyText(getString(R.string.copy_clean_link), clean.toString()) }
                options += R.string.share_link to { shareLink(clean) }
            }
        }
        if (media != null && media.candidates.isNotEmpty()) {
            val item = media.candidates.first()
            options += R.string.save_media to { offerDownload(page, media) }
            if (media.preview) options += R.string.preview_image to { previewMedia(page, media, bestRendition(item)) }
            val source = Uri.parse(item.url)
            if (!privatePage && SiteRules.isPublicMediaAddress(source)) {
                options += R.string.copy_file_url to { copyText(getString(R.string.copy_file_url), item.url) }
            }
        }
        if (options.isEmpty()) return
        showPageDialog(AlertDialog.Builder(this)
            .setItems(options.map { getString(it.first) }.toTypedArray()) { _, index ->
                if (browser.pageContext == page) options[index].second()
            })
    }

    private fun showPageDialog(builder: AlertDialog.Builder) {
        contextualDialog?.dismiss()
        val dialog = builder.setNegativeButton(android.R.string.cancel, null).create()
        contextualDialog = dialog
        dialog.setOnDismissListener { if (contextualDialog === dialog) contextualDialog = null }
        dialog.show()
    }

    private fun showBookmarks() {
        panels.show(R.string.bookmarks, bookmarks.listView(this, ::showBookmarkActions), onBack = ::showTools)
    }

    private fun showBookmarkActions(bookmark: BrowserBookmark) {
        val choices = mutableListOf<Pair<String, () -> Unit>>(
            getString(R.string.open_site_link) to { openInBrowser(bookmark.url) },
            "Rename" to { editBookmark(bookmark) },
            "Remove" to {
                bookmarks.remove(bookmark.url)
                showBookmarks()
            }
        )
        if (bookmarks.canPin(this)) choices += getString(R.string.pin_bookmark) to {
            if (!bookmarks.pin(this, bookmark)) toast("The launcher couldn’t add this bookmark.")
        }
        AlertDialog.Builder(this).setTitle(bookmark.name).setItems(choices.map { it.first }.toTypedArray()) { _, pos ->
            choices[pos].second()
        }.setNegativeButton(android.R.string.cancel, null).show()
    }

    private fun editBookmark(bookmark: BrowserBookmark) {
        val input = EditText(this).apply {
            setSingleLine()
            filters = arrayOf(android.text.InputFilter.LengthFilter(80))
            setHint(R.string.bookmark_name)
            setText(bookmark.name)
            selectAll()
        }
        AlertDialog.Builder(this).setTitle(R.string.bookmark_page).setView(input)
            .setPositiveButton("Save") { _, _ ->
                if (bookmarks.save(bookmark.url, input.text.toString())) showBookmarks()
                else toast("The bookmark list is full.")
            }.setNegativeButton(android.R.string.cancel, null).show()
    }

    private fun showBackupOptions() {
        val actions = arrayOf(getString(R.string.export_settings), getString(R.string.import_settings), getString(R.string.reset_settings))
        AlertDialog.Builder(this).setTitle(R.string.settings_backup).setItems(actions) { _, index ->
            try {
                when (index) {
                    0 -> if (settingsExport == null) {
                        settingsExport = preferences.backup()
                        exportSettings.launch("Instagram Browser settings.json")
                    }
                    1 -> importSettings.launch(arrayOf("application/json", "text/plain", "application/octet-stream"))
                    2 -> AlertDialog.Builder(this).setTitle(R.string.reset_settings)
                        .setMessage("Restore the default browser preferences?")
                        .setPositiveButton("Reset") { _, _ -> applyPreferences(BrowserPreferences()) }
                        .setNegativeButton(android.R.string.cancel, null).show()
                }
            } catch (_: ActivityNotFoundException) {
                settingsExport = null
                toast("The Android file picker is unavailable.")
            }
        }.setNegativeButton(android.R.string.cancel, null).show()
    }

    private fun previewSettings(backup: SettingsImport) {
        val preview = buildList {
            for ((option, value) in backup.options) {
                if (preferences[option] != value) add(option.label + if (value) " · On" else " · Off")
            }
            for ((setting, value) in backup.texts) {
                if (preferences[setting] == value) continue
                val name = setting.key.replace('_', ' ').replaceFirstChar { it.titlecase() }
                val label = if (setting == TextSetting.MUTES) "${value.lineSequence().count { it.isNotBlank() }} lines" else value
                add("$name · $label")
            }
        }
        val message = buildList {
            if (preview.isEmpty()) add("The recognized settings match your current preferences.")
            else add(preview.joinToString("\n"))
            if (backup.unknown > 0) add("${backup.unknown} unrecognized settings will be skipped.")
        }.joinToString("\n\n")
        AlertDialog.Builder(this).setTitle(R.string.import_settings).setMessage(message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton("Apply") { _, _ -> applyPreferences(backup.applyTo(preferences)) }.show()
    }

    private fun showAbout() {
        val version = packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()
        AlertDialog.Builder(this).setTitle(R.string.about)
            .setMessage("$version\n\n" + getString(R.string.changelog))
            .setPositiveButton(R.string.done, null)
            .setNeutralButton(R.string.copy_diagnostics) { _, _ ->
                copyText(getString(R.string.copy_diagnostics), browser.diagnostics(version))
            }.show()
    }

    private fun showPageDetails() {
        browser.inspectDetails { raw ->
            val lines = runCatching { JSONArray(raw.orEmpty()) }.getOrNull()
            val text = (0 until minOf(lines?.length() ?: 0, 12)).mapNotNull { i ->
                (lines?.opt(i) as? String)?.take(240)?.takeIf(String::isNotBlank)
            }.joinToString("\n")
            if (text.isBlank()) toast("No supported details are visible here.")
            else showPageDialog(AlertDialog.Builder(this).setTitle(R.string.page_details).setMessage(text))
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (prefsReady) applyAppearance()
    }

    private fun applyAppearance() {
        val mode = preferences[TextSetting.APPEARANCE]
        setTheme(when (mode) {
            "light" -> R.style.BrowserLight
            "dark" -> R.style.BrowserDark
            else -> R.style.BrowserTheme
        })
        val dark = mode == "dark" || mode == "system" &&
            (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val scrim = if (dark) 0x80121212.toInt() else 0xE6FFFFFF.toInt()
        val bars = if (dark) SystemBarStyle.dark(scrim) else SystemBarStyle.light(scrim, 0x80121212.toInt())
        enableEdgeToEdge(bars, bars)
        val background = if (dark) 0xFF121212.toInt() else 0xFFFFFFFF.toInt()
        root.setBackgroundColor(background)
        focusLock.setBackgroundColor(background)
        findViewById<View>(R.id.panel).setBackgroundColor(background)
        val position = preferences[TextSetting.CONTROL_POSITION]
        val low = position.startsWith("low_")
        val end = position.endsWith("end")
        val parameters = settingsButton.layoutParams as FrameLayout.LayoutParams
        val density = resources.displayMetrics.density
        parameters.gravity = Gravity.BOTTOM or if (end) Gravity.END else Gravity.START
        parameters.marginEnd = if (end) (4 * density).toInt() else 0
        parameters.marginStart = if (end) 0 else (4 * density).toInt()
        parameters.bottomMargin = ((if (low) 54 else 64) * density).toInt()
        settingsButton.layoutParams = parameters
    }

    private fun openInBrowser(link: Uri) {
        closeFind(restoreFocus = false)
        if (fullscreenCallback != null) exitFullscreen()
        if (panels.isOpen) closePanel()
        browser.open(link)
    }

    private fun showLinkOptions() {
        val url = EditText(this).apply {
            hint = getString(R.string.instagram_url_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSingleLine = true
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.open_instagram_links)
            .setView(url)
            .setNegativeButton(android.R.string.cancel, null)
            .setNeutralButton(R.string.link_defaults) { _, _ -> openLinkDefaults() }
            .setPositiveButton(R.string.open_link, null)
            .show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val link = InstagramLinks.fromInput(url.text.toString())
            if (link == null) url.error = getString(R.string.invalid_instagram_url)
            else {
                dialog.dismiss()
                openInBrowser(link)
            }
        }
    }

    private fun openLinkDefaults() {
        val packageUri = Uri.fromParts("package", packageName, null)
        for (action in listOf(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, Settings.ACTION_APPLICATION_DETAILS_SETTINGS)) {
            try {
                startActivity(Intent(action, packageUri))
                return
            } catch (_: ActivityNotFoundException) {
                continue
            }
        }
        toast("Android link settings are unavailable.")
    }

    private fun resetBrowser(full: Boolean) {
        if (resetting || full && !browser.canClearBrowserData) return
        resetting = true
        closePanel()
        downloads.clearSessionWork()
        val finished = {
            if (!isDestroyed) {
                resetting = false
                val target = pendingLink
                pendingLink = null
                if (target == null) browser.refresh() else openInBrowser(target)
                updateControls()
            }
        }
        if (full) browser.clearBrowserData(finished) else browser.clearSession(finished)
    }

    private fun offerDownload(page: BrowserPage, options: MediaOptions) {
        if (panels.isOpen || usage.locked || resetting || !resumed || downloadDialog != null || browser.pageContext != page) return
        val candidates = options.candidates
        if (candidates.isEmpty()) {
            val message = when {
                options.lookupFailed -> "Couldn’t look up this Reel. Try Download from its menu again."
                options.requested == "Audio" -> "Instagram hasn’t exposed a separate audio file for this post."
                options.requested == "Video" -> "Instagram hasn’t exposed a complete video file for this item."
                options.streamedVideo -> "Instagram is playing this video without a direct file URL."
                else -> "No unambiguous downloadable media file is visible."
            }
            toast(message)
        } else if (options.batch) {
            val selection = candidates.map(::bestRendition)
            if (selection.size == 1) chooseDownload(page, options, selection)
            else showDownloadDialog(AlertDialog.Builder(this).setTitle("Save selected files")
                .setItems(arrayOf("Separate files", "ZIP archive · up to 256 MB")) { _, which ->
                    chooseDownload(page, options, selection, archive = which == 1)
                }.setNegativeButton(android.R.string.cancel, null))
        } else if (candidates.size == 1) {
            chooseRendition(page, options, candidates[0])
        } else {
            val labels = candidates.map { "Download ${it.label.lowercase()}" }.toTypedArray()
            showDownloadDialog(AlertDialog.Builder(this).setTitle(R.string.save_media)
                .setItems(labels) { _, index -> chooseRendition(page, options, candidates[index]) }
                .setNegativeButton(android.R.string.cancel, null))
        }
    }

    private fun bestRendition(item: MediaCandidate): MediaCandidate {
        val best = item.alternatives.maxByOrNull { it.pixels } ?: return item
        return if (best.pixels > item.width.toLong() * item.height) item.rendition(best) else item
    }

    private fun chooseRendition(page: BrowserPage, options: MediaOptions, item: MediaCandidate) {
        if (page != browser.pageContext) return
        if (item.alternatives.isEmpty()) {
            chooseDownload(page, options, listOf(item))
            return
        }
        val files = listOf(item) + item.alternatives.map(item::rendition)
        val best = files.maxBy { it.width.toLong() * it.height }
        val labels = files.mapIndexed { index, file ->
            val size = if (file.width > 0 && file.height > 0) " · ${file.width} × ${file.height}" else ""
            when {
                index == 0 -> "Rendered$size"
                file == best -> "Best available$size"
                else -> "Alternative$size"
            }
        }
        val choices = labels.toMutableList()
        if (options.preview) choices.add("Preview best available")
        showDownloadDialog(AlertDialog.Builder(this).setTitle("Choose media quality")
            .setItems(choices.toTypedArray()) { _, which ->
                if (which == files.size) previewMedia(page, options, best)
                else chooseDownload(page, options, listOf(files[which]), allowPreview = false)
            }.setNegativeButton(android.R.string.cancel, null))
    }

    private fun chooseDownload(
        page: BrowserPage,
        options: MediaOptions,
        candidates: List<MediaCandidate>,
        archive: Boolean = false,
        allowPreview: Boolean = options.preview
    ) {
        if (page != browser.pageContext) return
        val single = candidates.singleOrNull()
        val description = when {
            archive -> "Save ${candidates.size} files in one ZIP archive?"
            single != null -> "Save this ${single.label.lowercase()} to Downloads?"
            else -> "Save ${candidates.size} selected files to Downloads?"
        }
        val dialog = AlertDialog.Builder(this).setTitle(R.string.save_media).setMessage(description)
        val input = if (preferences[Option.ASK_FILENAME]) EditText(this).apply {
            isSingleLine = true
            hint = if (single != null || archive) "Filename" else "Filename prefix"
            single?.suggestedName?.let(::setText)
            dialog.setView(this)
        } else null
        if (single != null && allowPreview) {
            dialog.setNeutralButton("Preview") { _, _ -> previewMedia(page, options, bestRendition(single)) }
        }
        showDownloadDialog(dialog.setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton("Save") { _, _ ->
                beginDownload(page, options, candidates, input?.text?.toString(), archive)
            })
    }

    private fun previewMedia(page: BrowserPage, options: MediaOptions, candidate: MediaCandidate) {
        browser.verifyMedia(page, options.token, listOf(candidate.url)) { current ->
            if (!current || resetting || !resumed || downloadDialog != null) return@verifyMedia
            val preview = PhotoPreview(this)
            val size = if (candidate.width > 0 && candidate.height > 0) "${candidate.width} × ${candidate.height}"
                else "Size supplied by Instagram"
            val dialog = showDownloadDialog(AlertDialog.Builder(this).setTitle(candidate.label)
                .setMessage(size).setView(preview)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton("Save") { _, _ -> chooseDownload(page, options, listOf(candidate), allowPreview = false) })
            previewJob = scope.launch {
                val bitmap = downloads.preview(candidate, page.uri)
                if (downloadDialog === dialog && browser.pageContext == page) {
                    if (bitmap == null) {
                        dialog.setMessage("This image could not be previewed.")
                        preview.visibility = View.GONE
                    } else preview.setPhoto(bitmap)
                }
            }
        }
    }

    private fun showDownloadDialog(builder: AlertDialog.Builder): AlertDialog {
        downloadDialog?.dismiss()
        val dialog = builder.create()
        downloadDialog = dialog
        dialog.setOnDismissListener {
            if (downloadDialog === dialog) {
                previewJob?.cancel()
                previewJob = null
                downloadDialog = null
            }
        }
        dialog.show()
        return dialog
    }

    private fun beginDownload(
        page: BrowserPage,
        options: MediaOptions,
        candidates: List<MediaCandidate>,
        name: String?,
        archive: Boolean
    ) {
        browser.verifyMedia(page, options.token, candidates.map { it.url }) { current ->
            val transfer = if (current && resumed && !resetting && !usage.locked) {
                downloads.start(candidates, page.uri, name, archive)
            } else null
            if (transfer == null) {
                toast("Couldn’t start the download. Keep the page open and check for an active download.")
            } else {
                toast("Download started. See Settings → Downloads.")
                scope.launch { toast(transfer.completion.await()) }
            }
        }
    }

    private fun showDownloads() {
        val settings = settingsPanel ?: return
        val screen = DownloadsPanel(this, scope, downloads, ::showSavedActions)
        panels.show(
            R.string.downloads,
            screen.view,
            onBack = { showSettings(settings, returning = true) },
            onDetach = screen::stop
        )
        screen.start()
    }

    private fun showSavedActions(file: SavedMedia) {
        val choices = mutableListOf<Pair<Int, () -> Unit>>(
            R.string.open_saved_file to { openDownload(file) },
            R.string.save_file_copy to { copySavedFile(file) }
        )
        if (file.mimeType.startsWith("video/")) choices += R.string.extract_audio to {
            AlertDialog.Builder(this).setTitle(R.string.extract_audio)
                .setMessage(R.string.extract_audio_help)
                .setPositiveButton("Save") { _, _ -> showFileEdit(downloads.extractAac(file)) }
                .setNegativeButton(android.R.string.cancel, null).show()
        }
        downloads.photoDetails(file)?.let { details ->
            choices += R.string.copy_jpeg_details to { chooseJpegDetails(file, details) }
        }
        AlertDialog.Builder(this).setTitle(file.name)
            .setItems(choices.map { getString(it.first) }.toTypedArray()) { _, index -> choices[index].second() }
            .setNegativeButton(android.R.string.cancel, null).show()
    }

    private fun chooseJpegDetails(file: SavedMedia, details: PhotoDetails) {
        val fields = listOfNotNull(details.creator?.let { "Creator · $it" to true },
            details.date?.let { "Publication date · $it" to false })
        val selected = BooleanArray(fields.size) { true }
        val dialog = AlertDialog.Builder(this).setTitle(R.string.copy_jpeg_details)
            .setMultiChoiceItems(fields.map { it.first }.toTypedArray(), selected) { control, which, enabled ->
                selected[which] = enabled
                (control as AlertDialog).getButton(AlertDialog.BUTTON_POSITIVE).isEnabled = selected.any { it }
            }.setPositiveButton("Save") { _, _ ->
                val creator = details.creator?.takeIf { fields.indices.any { selected[it] && fields[it].second } }
                val date = details.date?.takeIf { fields.indices.any { selected[it] && !fields[it].second } }
                showFileEdit(downloads.copyJpegWithDetails(file, PhotoDetails(creator, date)))
            }.setNegativeButton(android.R.string.cancel, null)
        dialog.show()
    }

    private fun showFileEdit(transfer: TransferTicket?) {
        if (transfer == null) toast("Couldn’t start the copy. Wait for the current transfer to finish.")
        else scope.launch { toast(transfer.completion.await()) }
    }

    private fun copySavedFile(file: SavedMedia) {
        if (pendingFileCopy != null) return
        pendingFileCopy = file
        try {
            saveCopy.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(file.mimeType).putExtra(Intent.EXTRA_TITLE, file.name))
        } catch (_: ActivityNotFoundException) {
            pendingFileCopy = null
            toast("The Android file picker is unavailable.")
        }
    }

    private fun openDownload(file: SavedMedia) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(file.uri, file.mimeType)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        } catch (_: ActivityNotFoundException) {
            toast("No app is available to open this file.")
        } catch (_: SecurityException) {
            toast("This file is no longer available.")
        }
    }

    private fun confirm(title: String, message: String, action: () -> Unit) {
        AlertDialog.Builder(this).setTitle(title).setMessage(message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton("Clear") { _, _ -> action() }
            .show()
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    companion object {
        private const val WEB_STATE = "web_state"
        private const val FILE_COPY = "file_copy"
        private const val SETTINGS_EXPORT = "settings_export"
    }
}
