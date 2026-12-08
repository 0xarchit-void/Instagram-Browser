package app.instagrambrowser

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.WebChromeClient
import android.webkit.CookieManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var browser: BrowserSession
    private lateinit var chrome: BrowserChrome
    private lateinit var store: PreferenceStore
    private val downloads by lazy(LazyThreadSafetyMode.NONE) { MediaDownloads.get(this) }
    private lateinit var root: FrameLayout
    private lateinit var content: FrameLayout
    private lateinit var browserHost: FrameLayout
    private lateinit var fullscreenHost: FrameLayout
    private lateinit var panels: BrowserPanels
    private lateinit var settingsButton: View
    private lateinit var recovery: View
    private lateinit var recoveryMessage: TextView
    private lateinit var loadingIndicator: View
    private val showLoading = Runnable { loadingIndicator.visibility = View.VISIBLE }
    private var waitingForPage = false
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var preferences = BrowserPreferences()
    private var settingsPanel: SettingsPanel? = null
    private var prefsReady = false
    private var resetting = false
    private var keyboardVisible = false
    private var pendingLink: Uri? = null

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            when {
                fullscreenCallback != null -> exitFullscreen()
                panels.isOpen -> panels.back()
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
        fullscreenHost = findViewById(R.id.fullscreen_host)
        recovery = findViewById(R.id.recovery)
        recoveryMessage = findViewById(R.id.recovery_message)
        loadingIndicator = findViewById(R.id.browser_loading)
        settingsButton = findViewById(R.id.browser_settings)
        val browserFocusability = browserHost.descendantFocusability
        panels = BrowserPanels(findViewById(R.id.panel)) { open ->
            browserHost.importantForAccessibility = if (open) {
                View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            } else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            browserHost.descendantFocusability = if (open) {
                ViewGroup.FOCUS_BLOCK_DESCENDANTS
            } else browserFocusability
            updateControls()
            if (!open && !settingsButton.isInTouchMode) settingsButton.requestFocus()
        }
        settingsButton.setOnClickListener { showSettings() }
        findViewById<View>(R.id.retry).setOnClickListener { browser.refresh() }
        root.setOnApplyWindowInsetsListener { _, insets -> applyInsets(insets) }
        root.requestApplyInsets()
        onBackPressedDispatcher.addCallback(this, back)

        store = PreferenceStore(this)
        chrome = BrowserChrome(this) { browser.trustedPage }
        browser = BrowserSession(
            browserHost, chrome, ::openExternalLink, ::showRecovery, ::updateLoading,
            ::updateControls, ::resetChrome, ::offerDownload
        )
        if (savedInstanceState == null) pendingLink = incomingLink(intent)
        scope.launch {
            preferences = store.values.first()
            browser.preferencesChanged(preferences, reload = false)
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
        if (prefsReady) openInBrowser(link) else pendingLink = link
    }

    private fun incomingLink(intent: Intent): Uri? {
        if (intent.action != Intent.ACTION_VIEW && intent.action != Intent.ACTION_SEND) return null
        return InstagramLinks.fromIntent(intent).also {
            if (it == null) toast(getString(R.string.instagram_links_only))
        }
    }

    override fun onResume() {
        super.onResume()
        browser.resume()
    }

    override fun onPause() {
        browser.pause()
        super.onPause()
    }

    override fun onStop() {
        browser.stop()
        if (browser.canClearCache) scope.launch(Dispatchers.IO) { CookieManager.getInstance().flush() }
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        val webState = Bundle()
        if (browser.saveState(webState) != null) outState.putBundle(WEB_STATE, webState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        loadingIndicator.removeCallbacks(showLoading)
        panels.dismiss()
        scope.cancel()
        resetChrome()
        browser.dispose()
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

    private fun updateControls() {
        val hasPanel = panels.isOpen
        val fullscreen = fullscreenCallback != null
        settingsButton.visibility = if (prefsReady && !keyboardVisible && !hasPanel && !fullscreen && !resetting) {
            View.VISIBLE
        } else View.INVISIBLE
        val canGoBack = hasPanel || fullscreen || (::browser.isInitialized && browser.canGoBack)
        if (back.isEnabled != canGoBack) back.isEnabled = canGoBack
    }

    private fun showRecovery(message: String?) {
        if (message == null && recovery.visibility == View.GONE) return
        recovery.visibility = if (message == null) View.GONE else View.VISIBLE
        recoveryMessage.text = message.orEmpty()
        browserHost.visibility = if (message == null) View.VISIBLE else View.INVISIBLE
    }

    private fun updateLoading(active: Boolean) {
        if (waitingForPage == active) return
        waitingForPage = active
        loadingIndicator.removeCallbacks(showLoading)
        if (!active) loadingIndicator.visibility = View.GONE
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
        fullscreenCallback = callback
        fullscreenHost.addView(view, FrameLayout.LayoutParams(-1, -1))
        val exit = Button(this).apply {
            setText(R.string.exit_fullscreen)
            setOnClickListener { exitFullscreen() }
        }
        fullscreenHost.addView(exit, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END))
        fullscreenHost.visibility = View.VISIBLE
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsets.Type.systemBars())
        }
        updateControls()
    }

    internal fun exitFullscreen() {
        val callback = fullscreenCallback ?: return
        fullscreenCallback = null
        fullscreenHost.removeAllViews()
        fullscreenHost.visibility = View.GONE
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        window.insetsController?.show(WindowInsets.Type.systemBars())
        callback.onCustomViewHidden()
        updateControls()
    }

    private fun resetChrome() {
        chrome.reset()
        exitFullscreen()
    }

    private fun showSettings() {
        val settings = SettingsPanel(this, preferences, ::handleSettingsAction)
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

    private fun closePanel(refreshPage: Boolean = false, reloadChanges: Boolean = true) {
        val changed = settingsPanel?.draft
        settingsPanel = null
        panels.dismiss()
        if (changed != null && changed != preferences) {
            preferences = changed
            browser.preferencesChanged(changed, reload = reloadChanges && !resetting && !refreshPage)
            scope.launch {
                try {
                    store.save(changed)
                } catch (_: IOException) {
                    toast("Settings could not be saved.")
                }
            }
        }
        if (refreshPage) browser.refresh()
    }

    private fun openInBrowser(link: Uri) {
        if (fullscreenCallback != null) exitFullscreen()
        if (panels.isOpen) closePanel(reloadChanges = browser.trustedPage == link)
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
        if (resetting) return
        resetting = true
        closePanel()
        downloads.cancel()
        val finished = {
            if (!isDestroyed) {
                resetting = false
                browser.refresh()
                updateControls()
            }
        }
        if (full) browser.clearBrowserData(finished) else browser.clearSession(finished)
    }

    private fun offerDownload(page: Uri, options: MediaOptions) {
        if (panels.isOpen || resetting) return
        val candidates = options.candidates
        if (candidates.isEmpty()) {
            val message = when {
                options.lookupFailed -> "Couldn’t look up this Reel. Try Download from its menu again."
                options.requested == "Audio" -> "Instagram hasn’t exposed a separate audio file for this post."
                options.requested == "Video" -> "Instagram hasn’t exposed a direct video file for this post."
                options.streamedVideo -> "Instagram is playing this video without a direct file URL."
                else -> "There is no downloadable media file in this view."
            }
            toast(message)
        } else if (candidates.size == 1 || options.selectedImages) {
            chooseDownload(page, candidates)
        } else {
            val labels = candidates.map { "Download ${it.label.lowercase()}" }.toTypedArray()
            AlertDialog.Builder(this).setTitle(R.string.save_media)
                .setItems(labels) { _, index -> chooseDownload(page, listOf(candidates[index])) }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }
    }

    private fun chooseDownload(page: Uri, candidates: List<MediaCandidate>) {
        if (!preferences[Option.ASK_FILENAME]) {
            beginDownload(page, candidates, null)
            return
        }
        val input = EditText(this).apply {
            isSingleLine = true
            hint = if (candidates.size == 1) "Filename" else "Filename prefix"
            candidates.singleOrNull()?.suggestedName?.substringBeforeLast('.')?.let(::setText)
        }
        AlertDialog.Builder(this).setTitle(R.string.save_media).setView(input)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton("Save") { _, _ -> beginDownload(page, candidates, input.text.toString()) }
            .show()
    }

    private fun beginDownload(page: Uri, candidates: List<MediaCandidate>, name: String?) {
        if (browser.trustedPage != page || !downloads.start(candidates, page, name)) {
            toast("Couldn’t start the download. Keep the page open and check for an active download.")
            return
        }
        toast("Download started. See Settings → Downloads.")
        scope.launch {
            val finished = downloads.state.filterNotNull().first { !it.active }
            finished.message?.let(::toast)
        }
    }

    private fun showDownloads() {
        val settings = settingsPanel ?: return
        val screen = DownloadsPanel(this, scope, downloads, ::openDownload)
        panels.show(
            R.string.downloads,
            screen.view,
            onBack = { showSettings(settings, returning = true) },
            onDetach = screen::stop
        )
        screen.start()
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
    }
}
