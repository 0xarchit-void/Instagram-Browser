package app.instagrambrowser

import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.ScriptHandler
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

internal class BrowserSession(
    private val container: FrameLayout,
    private val chrome: WebChromeClient,
    private val externalLink: (Uri) -> Unit,
    private val error: (String?) -> Unit,
    private val loading: (Boolean) -> Unit,
    private val browserChanged: () -> Unit,
    private val recoverChrome: () -> Unit,
    private val offerDownload: (Uri, MediaOptions) -> Unit
) {
    private var webView: WebView? = null
    private var pageScript: ScriptHandler? = null
    private var styleScript: String? = null
    private var committedPage: String? = null
    private var loadingPage: String? = null
    private var failureUrl: String? = null
    private val handler = Handler(Looper.getMainLooper())
    private var pendingRetry: Runnable? = null
    private var autoRetryUsed = false
    private var foreground = false
    private var resolvingBack = false
    @Volatile private var preferences = BrowserPreferences(mapOf(Option.ORIGINAL to true))
    private val mediaMenu = MediaDownloadMenu(container.context, { trustedPage }, offerDownload)
    private val feedScrollScript by lazy {
        container.context.assets.open("feed-scroll.js").bufferedReader().use { it.readText() }
    }
    private val tabNavigationScript by lazy {
        container.context.assets.open("tab-navigation.js").bufferedReader().use { it.readText() }
    }
    private val reelMotionScript by lazy {
        container.context.assets.open("reels-motion.js").bufferedReader().use { it.readText() }
    }
    private val reelLayoutScript by lazy {
        container.context.assets.open("reels-layout.js").bufferedReader().use { it.readText() }
    }
    private val reelAdsScript by lazy {
        container.context.assets.open("reels-ads.js").bufferedReader().use { it.readText() }
    }

    val canGoBack get() = webView?.canGoBack() == true
    val canClearCache get() = webView != null

    val trustedPage: Uri?
        get() = webView?.url?.takeIf { it == committedPage }?.let(Uri::parse)
            ?.takeIf(SiteRules::hasWebIntegrations)

    val canClearBrowserData get() = runCatching {
        WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)
    }.getOrDefault(false)

    fun start(saved: Bundle? = null, link: Uri? = null) {
        if (webView != null) return
        val view = try {
            val created = WebView(container.context)
            WebView.setWebContentsDebuggingEnabled(false)
            created
        } catch (_: RuntimeException) {
            error("Android System WebView is unavailable. Enable or update it, then try again.")
            return
        }
        webView = view
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            mediaPlaybackRequiresUserGesture = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = client
        view.webChromeClient = chrome
        view.setDownloadListener(downloadListener)
        view.setOnLongClickListener {
            if (preferences[Option.ORIGINAL] || trustedPage == null) return@setOnLongClickListener false
            when (view.hitTestResult?.type) {
                WebView.HitTestResult.SRC_ANCHOR_TYPE,
                WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE,
                WebView.HitTestResult.IMAGE_TYPE -> true
                else -> false
            }
        }
        container.addView(view, FrameLayout.LayoutParams(-1, -1))
        configureScripts(view)
        mediaMenu.configure(view, !preferences[Option.ORIGINAL])
        if (link != null || saved == null || view.restoreState(saved) == null) {
            load(view, link?.toString() ?: SiteRules.HOME)
        }
    }

    fun open(link: Uri) {
        if (!SiteRules.isSite(link)) return
        val view = webView
        cancelRetry()
        autoRetryUsed = false
        if (view == null) start(link = link)
        else if (view.url != link.toString() || failureUrl != null) load(view, link.toString())
    }

    private fun load(view: WebView, url: String) {
        val current = view.url
        if (current == url || current?.substringBefore('#') != url.substringBefore('#')) loading(true)
        view.loadUrl(url)
    }

    fun preferencesChanged(updated: BrowserPreferences, reload: Boolean) {
        val old = preferences
        preferences = updated
        val nextScript = PageAdjustments.styleScript(updated)
        val pageRulesChanged = styleScript != nextScript
        styleScript = nextScript
        val filteringChanged = old.modifies(Option.ADS) != updated.modifies(Option.ADS) ||
            old.modifies(Option.TRACKERS) != updated.modifies(Option.TRACKERS)
        val originalChanged = old[Option.ORIGINAL] != updated[Option.ORIGINAL]
        val swipeChanged = old.modifies(Option.SWIPE_TABS) != updated.modifies(Option.SWIPE_TABS)
        val reelMotionChanged = old.modifies(Option.ANIMATION) != updated.modifies(Option.ANIMATION)
        if (pageRulesChanged || originalChanged || swipeChanged) webView?.let(::configureScripts)
        if (originalChanged) webView?.let { mediaMenu.configure(it, !updated[Option.ORIGINAL]) }
        if (reload && (filteringChanged || originalChanged)) {
            refresh()
        } else if (reload && (pageRulesChanged || swipeChanged || reelMotionChanged) && trustedPage != null) {
            val updates = listOfNotNull(
                if (pageRulesChanged) nextScript ?: PageAdjustments.clearStyleScript else null,
                if (swipeChanged) swipePreferenceScript() else null,
                if (reelMotionChanged) reelMotionPreferenceScript() else null
            )
            webView?.evaluateJavascript(updates.joinToString("\n"), null)
        }
    }

    private fun configureScripts(view: WebView) {
        pageScript?.remove()
        pageScript = null
        val script = documentScript() ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            pageScript = WebViewCompat.addDocumentStartJavaScript(view, script, SiteRules.pageOrigins)
        }
    }

    private fun documentScript(): String? {
        if (preferences[Option.ORIGINAL]) return null
        return listOfNotNull(
            styleScript, feedScrollScript, tabNavigationScript, swipePreferenceScript(), reelLayoutScript,
            reelMotionScript, reelMotionPreferenceScript(),
            if (preferences.modifies(Option.ADS)) reelAdsScript else null
        ).joinToString("\n")
    }

    private fun swipePreferenceScript() =
        "window.__igBrowserTabNavigation?.setSwipes(${preferences.modifies(Option.SWIPE_TABS)});"

    private fun reelMotionPreferenceScript() =
        "window.__igBrowserReelMotion?.setReduced(${preferences.modifies(Option.ANIMATION)});"

    private val client = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            if (SiteRules.isSite(request.url)) {
                if (request.hasGesture()) {
                    cancelRetry()
                    autoRetryUsed = false
                }
                return false
            }
            if (request.hasGesture() && SiteRules.isHttps(request.url)) externalLink(request.url)
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            SiteRules.intercept(request, preferences)

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            if (webView !== view) return
            cancelRetry()
            committedPage = null
            loadingPage = url
            if (!SiteRules.isSite(Uri.parse(url))) {
                view.stopLoading()
                showFailure(view, SiteRules.HOME, "This page cannot open in the embedded browser.")
                return
            }
            failureUrl = null
            error(null)
            loading(true)
            browserChanged()
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (webView === view && failureUrl == null && SiteRules.isSite(Uri.parse(url))) {
                committedPage = url
                autoRetryUsed = false
                loading(false)
                browserChanged()
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (webView !== view) return
            val previous = committedPage
            val page = Uri.parse(url)
            if (previous != null && SiteRules.isSite(page) &&
                SiteRules.origin(Uri.parse(previous)) == SiteRules.origin(page)) committedPage = url
            browserChanged()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (webView !== view || failureUrl != null || view.url != url || !SiteRules.isSite(Uri.parse(url))) return
            committedPage = url
            loading(false)
            if (pageScript == null && SiteRules.hasWebIntegrations(Uri.parse(url))) {
                documentScript()?.let { view.evaluateJavascript(it, null) }
            }
            mediaMenu.pageFinished(view)
            browserChanged()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, failure: WebResourceError) {
            if (!request.isForMainFrame) return
            val url = request.url.toString()
            if (url == loadingPage || url == view.url) {
                showFailure(view, url, "Instagram couldn’t load. Check your connection and try again.")
                if (request.method == "GET" && SiteRules.isSite(request.url) && failure.errorCode in retryableErrors) {
                    scheduleRetry(view, url)
                }
            }
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode >= 500) {
                showFailure(view, request.url.toString(), "Instagram is temporarily unavailable.")
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
            if (webView === view) {
                recoverChrome()
                dispose()
                failureUrl = SiteRules.HOME
                error("The browser needs to restart. Try again to reopen Instagram.")
                browserChanged()
            }
            return true
        }
    }

    private val downloadListener = DownloadListener { url, _, disposition, mime, _ ->
        val page = trustedPage ?: return@DownloadListener
        val candidates = if (SiteRules.isMedia(Uri.parse(url))) {
            val name = android.webkit.URLUtil.guessFileName(url, disposition, mime)
            val type = mime.orEmpty().substringBefore('/')
            val label = when (type) {
                "image" -> "Image"
                "video" -> "Video"
                "audio" -> "Audio"
                else -> "Media"
            }
            listOf(MediaCandidate(url, label, name))
        } else emptyList()
        offerDownload(page, MediaOptions(candidates))
    }

    fun saveState(out: Bundle) = webView?.saveState(out)
    fun inspectVisibleMedia() = webView?.let(mediaMenu::inspectVisible) ?: false

    fun goBack(leaveBrowser: () -> Unit) {
        val view = webView ?: return
        if (resolvingBack) return
        cancelRetry()
        autoRetryUsed = false
        val page = trustedPage
        if (page == null || preferences[Option.ORIGINAL]) {
            view.goBack()
            return
        }
        resolvingBack = true
        view.evaluateJavascript("window.__igBrowserTabNavigation?.back() ?? 'web'") { result ->
            if (view !== webView) return@evaluateJavascript
            resolvingBack = false
            if (!foreground || view.url != page.toString()) return@evaluateJavascript
            when (result) {
                "\"handled\"" -> Unit
                "\"exit\"" -> leaveBrowser()
                else -> if (view.canGoBack()) view.goBack()
            }
        }
    }

    fun resume() {
        foreground = true
        webView?.onResume()
    }

    fun pause() {
        foreground = false
        cancelRetry()
        webView?.onPause()
    }

    fun stop() {
        if (preferences.modifies(Option.BACKGROUND_VIDEO) && trustedPage != null) {
            webView?.evaluateJavascript(PageAdjustments.pauseVideoScript, null)
        }
    }

    fun refresh() {
        val view = webView
        val retry = failureUrl
        cancelRetry()
        autoRetryUsed = false
        error(null)
        when {
            view == null -> start()
            retry != null -> load(view, retry)
            else -> {
                loading(true)
                view.reload()
            }
        }
    }

    fun clearCache() = webView?.clearCache(true)

    fun clearSession(onComplete: () -> Unit) {
        recoverChrome()
        dispose()
        CookieManager.getInstance().removeAllCookies {
            CookieManager.getInstance().flush()
            onComplete()
        }
    }

    fun clearBrowserData(onComplete: () -> Unit) {
        if (!canClearBrowserData) return
        recoverChrome()
        dispose()
        WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) { onComplete() }
    }

    private fun showFailure(view: WebView, url: String, message: String) {
        if (webView !== view) return
        failureUrl = url.takeIf { SiteRules.isSite(Uri.parse(it)) } ?: SiteRules.HOME
        committedPage = null
        loading(false)
        error(message)
        browserChanged()
    }

    private fun scheduleRetry(view: WebView, url: String) {
        if (!foreground || autoRetryUsed || pendingRetry != null) return
        autoRetryUsed = true
        val retry = Runnable {
            pendingRetry = null
            if (foreground && webView === view && failureUrl == url) load(view, url)
        }
        pendingRetry = retry
        handler.postDelayed(retry, 900)
    }

    private fun cancelRetry() {
        pendingRetry?.let(handler::removeCallbacks)
        pendingRetry = null
    }

    fun dispose() {
        cancelRetry()
        loading(false)
        resolvingBack = false
        pageScript = null
        committedPage = null
        loadingPage = null
        mediaMenu.reset()
        val view = webView ?: return
        webView = null
        container.removeView(view)
        view.destroy()
    }

    private companion object {
        val retryableErrors = setOf(
            WebViewClient.ERROR_CONNECT, WebViewClient.ERROR_TIMEOUT,
            WebViewClient.ERROR_HOST_LOOKUP, WebViewClient.ERROR_IO
        )
    }
}
