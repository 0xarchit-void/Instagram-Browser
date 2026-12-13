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
import org.json.JSONObject

internal data class BrowserPage(val uri: Uri, val generation: Long)

internal class BrowserSession(
    private val container: FrameLayout,
    private val chrome: (WebView, () -> Boolean) -> WebChromeClient,
    private val externalLink: (Uri) -> Unit,
    private val error: (String?) -> Unit,
    private val loading: (Boolean) -> Unit,
    private val browserChanged: () -> Unit,
    private val recoverChrome: () -> Unit,
    private val offerDownload: (BrowserPage, MediaOptions) -> Unit,
    private val playbackChanged: (TextSetting, String) -> Unit,
    private val reelViewed: (String) -> Unit,
    private val reelAutoScrollChanged: (Boolean) -> Unit,
    private val contextActions: (BrowserPage, Uri?, MediaOptions?, Boolean) -> Unit
) {
    private var webView: WebView? = null
    private var pageScript: ScriptHandler? = null
    private var styleScript: String? = null
    private var runtimeInstalled = false
    private var pageAssets = ""
    private val optionalAssets = LinkedHashMap<String, String>()
    private val installedAssets = mutableSetOf<String>()
    private var applying: Pair<BrowserPage, String>? = null
    private var committedPage: String? = null
    private var pageGeneration = 0L
    private var loadingPage: String? = null
    private var failureUrl: String? = null
    private var lastErrorCategory = "none"
    private var lastRemembered: String? = null
    private var findSearch = 0
    private var touchPoint: Pair<Float, Float>? = null
    private val handler = Handler(Looper.getMainLooper())
    private var pendingRetry: Runnable? = null
    private var autoRetryUsed = false
    private var foreground = false
    private var covered = false
    private var focusLocked = false
    private var signalsAttached = false
    private var playbackKept = false
    var reelViewOpen = false
        private set
    private val playerSuspended get() = !foreground || covered || focusLocked
    private var resolvingBack = false
    @Volatile private var preferences = BrowserPreferences(mapOf(Option.ORIGINAL to true))
    private val mediaMenu = MediaDownloadMenu(container.context, { pageContext }, { !preferences[Option.ORIGINAL] }, offerDownload)
    internal fun prepareScripts() {
        fun read(file: String) = container.context.assets.open(file).bufferedReader().use { it.readText() }
        pageAssets = listOf("page-runtime.js", "browser-tools.js").joinToString("\n", transform = ::read)
        for (file in listOf("feed-scroll.js", "tab-navigation.js", "reels-layout.js", "reels-motion.js", "reels-ads.js",
            "declutter.js", "reel-view.js", "video-controls.js", "site-details.js", "optional-media.js", "touch-gestures.js")) {
            optionalAssets[file] = read(file)
        }
        mediaMenu.prepareScript()
    }

    val canGoBack get() = webView?.canGoBack() == true
    val canClearCache get() = webView != null

    val pageContext: BrowserPage?
        get() = webView?.url?.takeIf { it == committedPage }?.let(Uri::parse)
            ?.takeIf(SiteRules::hasWebIntegrations)?.let { BrowserPage(it, pageGeneration) }

    val trustedPage get() = pageContext?.uri
    val canFind get() = pageContext != null
    val canPullToRefresh get() = preferences.modifies(Option.PULL_REFRESH) && trustedPage?.let { uri ->
        InstagramLinks.bookmarkable(uri) != null && uri.pathSegments.firstOrNull() !in setOf("reels", "reel", "p", "tv")
    } == true && webView?.canScrollVertically(-1) == false

    fun canScrollUp() = webView?.canScrollVertically(-1) != false

    fun refreshTarget(x: Float, y: Float, receive: (Boolean) -> Unit) {
        val view = webView
        if (!canPullToRefresh || playerSuspended || view == null || view.width == 0 || view.height == 0 ||
            !x.isFinite() || !y.isFinite()) {
            receive(false)
            return
        }
        evaluateOnPage("window.__igBrowserPage?.tools?.canRefresh($x,$y,${view.width},${view.height}) === true") {
            receive(it == "true" && !canScrollUp() && !playerSuspended)
        }
    }

    fun find(query: String, receive: (Int, Int, Boolean) -> Unit) {
        val view = webView ?: return
        val page = pageContext ?: return
        val request = ++findSearch
        if (query.isEmpty()) {
            clearFind()
            return
        }
        view.setFindListener { index, count, done ->
            if (view === webView && request == findSearch && pageContext == page) receive(index, count, done)
        }
        view.findAllAsync(query)
    }

    fun findNext(forward: Boolean) {
        if (canFind) webView?.findNext(forward)
    }

    fun clearFind() {
        findSearch++
        webView?.setFindListener(null)
        webView?.clearMatches()
    }

    fun zoom(factor: Float): Boolean {
        val view = webView ?: return false
        if (!canFind) return false
        if (factor == 1f) return false
        view.zoomBy(factor)
        return true
    }

    fun resetZoom() {
        val view = webView ?: return
        if (canFind) view.zoomBy(.01f)
    }

    fun scrollToTop() {
        val route = trustedPage?.pathSegments?.firstOrNull()
        if (route in setOf("reels", "reel", "stories", "direct")) return
        webView?.scrollTo(0, 0)
        if (!preferences[Option.ORIGINAL]) evaluateOnPage("window.__igBrowserPage?.tools?.scrollToTop()")
    }

    fun playPause(receive: (String?) -> Unit): Boolean {
        if (preferences[Option.ORIGINAL]) return false
        return evaluateOnPage(withAsset("video-controls.js", "window.__igBrowserPage?.player?.toggle()"), receive)
    }

    fun inspectDetails(receive: (String?) -> Unit): Boolean {
        if (preferences[Option.ORIGINAL]) return false
        return evaluateOnPage(withAsset("site-details.js", "window.__igBrowserPage?.details?.inspect()"), receive)
    }

    private fun withAsset(file: String, action: String): String {
        val script = if (file in installedAssets) "" else optionalAssets.getValue(file)
        return "(() => { $script\n return $action; })()"
    }

    fun focusPage() {
        webView?.requestFocus()
    }

    fun diagnostics(version: String): String {
        val web = WebViewCompat.getCurrentWebViewPackage(container.context)?.versionName.orEmpty()
            .filter { it.isLetterOrDigit() || it in ".-_" }.take(80).ifBlank { "unavailable" }
        fun capability(feature: String) = if (WebViewFeature.isFeatureSupported(feature)) "yes" else "no"
        return listOf(
            "Instagram Browser $version",
            "Android API ${android.os.Build.VERSION.SDK_INT}",
            "WebView $web",
            "Document-start style ${capability(WebViewFeature.DOCUMENT_START_SCRIPT)}",
            "Page messages ${capability(WebViewFeature.WEB_MESSAGE_LISTENER)}",
            "Site data clearing ${capability(WebViewFeature.DELETE_BROWSING_DATA)}",
            "Last error $lastErrorCategory"
        ).joinToString("\n")
    }

    private fun invalidatePage() {
        committedPage = null
        applying = null
        touchPoint = null
        pageGeneration++
        resolvingBack = false
        setReelViewOpen(false)
        recoverChrome()
    }

    private fun setReelViewOpen(value: Boolean) {
        if (reelViewOpen == value) return
        reelViewOpen = value
        browserChanged()
    }

    private fun commitPage(view: WebView, url: String) {
        if (committedPage == url) {
            rememberPage(url)
            return
        }
        if (committedPage != null) invalidatePage()
        committedPage = url
        rememberPage(url)
        pageContext?.let { applyRuntime(view, it) }
    }

    // Keep the page the reader was last on so the next session opens it instead of a blank
    // home feed. The WebView keeps its own cache, so the reload is warm.
    private fun rememberPage(url: String) {
        if (url.isBlank() || url == lastRemembered) return
        lastRemembered = url
        runCatching {
            container.context.getSharedPreferences(SESSION_STORE, android.content.Context.MODE_PRIVATE)
                .edit().putString(LAST_PAGE, url).apply()
        }
    }

    val canClearBrowserData get() = runCatching {
        WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)
    }.getOrDefault(false)

    fun start(saved: Bundle? = null, link: Uri? = null) {
        if (webView != null) return
        val view = try {
            val created = WebView(container.context)
            // Instagram paints the whole page, so a dark backdrop keeps the load from flashing.
            created.setBackgroundColor(0xFF0B0B0B.toInt())
            // Only debuggable builds expose inspection for the local WebView fixtures.
            val debuggable = container.context.applicationInfo.flags and
                android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
            WebView.setWebContentsDebuggingEnabled(debuggable)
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
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            textZoom = preferences[TextSetting.TEXT_ZOOM].toInt()
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = client
        view.webChromeClient = chrome(view) { view === webView }
        view.setDownloadListener(downloadListener(view))
        view.setOnTouchListener { _, event ->
            if (event.actionMasked == android.view.MotionEvent.ACTION_DOWN) touchPoint = event.x to event.y
            else if (event.actionMasked == android.view.MotionEvent.ACTION_CANCEL) touchPoint = null
            false
        }
        view.setOnLongClickListener { showContextActions(view) }
        container.addView(view, FrameLayout.LayoutParams(-1, -1))
        configureScripts(view)
        configureSignals(view)
        mediaMenu.attach(view)
        if (link != null || saved == null || view.restoreState(saved) == null) {
            // A cold start restores the last page, so the reader lands where they left off.
            load(view, link?.toString() ?: lastPage() ?: SiteRules.HOME)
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
        if (current == url || current?.substringBefore('#') != url.substringBefore('#')) {
            invalidatePage()
            loading(true)
        }
        view.loadUrl(url)
    }

    fun preferencesChanged(updated: BrowserPreferences) {
        val previous = preferences
        preferences = updated
        val nextStyle = PageAdjustments.styleScript(updated)
        val styleChanged = nextStyle != styleScript
        styleScript = nextStyle
        val view = webView ?: return
        if (previous[TextSetting.TEXT_ZOOM] != updated[TextSetting.TEXT_ZOOM]) view.settings.textZoom = updated[TextSetting.TEXT_ZOOM].toInt()
        if (styleChanged) configureScripts(view)
        val original = updated[Option.ORIGINAL]
        if (original && !previous[Option.ORIGINAL]) {
            setReelViewOpen(false)
            view.evaluateJavascript("window.__igBrowserPage?.stop()", null)
            mediaMenu.stop(view)
            runtimeInstalled = false
            applying = null
            installedAssets.clear()
        }
        val page = pageContext ?: return
        if (styleChanged) view.evaluateJavascript(nextStyle ?: PageAdjustments.clearStyleScript, null)
        if (!original) applyRuntime(view, page)
    }

    private fun configureScripts(view: WebView) {
        pageScript?.remove()
        pageScript = null
        val script = styleScript ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            pageScript = WebViewCompat.addDocumentStartJavaScript(view, script, SiteRules.pageOrigins)
        }
    }

    private fun configureSignals(view: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(view, "igBrowserSignals", SiteRules.pageOrigins) { sender, message, origin, mainFrame, _ ->
            if (sender !== webView || !mainFrame || playerSuspended || preferences[Option.ORIGINAL]) return@addWebMessageListener
            val page = pageContext ?: return@addWebMessageListener
            if (!SiteRules.hasWebIntegrations(origin) || SiteRules.origin(page.uri) != SiteRules.origin(origin)) return@addWebMessageListener
            if (message.type != androidx.webkit.WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val value = message.data?.takeIf { it.length <= 4600 } ?: return@addWebMessageListener
            val data = runCatching { JSONObject(value) }.getOrNull() ?: return@addWebMessageListener
            if (data.optString("href") != page.uri.toString() || data.optLong("generation", -1) != page.generation) {
                return@addWebMessageListener
            }
            when (data.optString("kind")) {
                "playback" -> if (preferences.modifies(Option.VIDEO_CONTROLS)) {
                    val setting = playbackSettings[data.optString("key")] ?: return@addWebMessageListener
                    val selected = data.optString("value")
                    if (setting.validate(selected) && preferences[setting] != selected) playbackChanged(setting, selected)
                }
                "reel-auto-scroll" -> if (InstagramLinks.isReelPager(page.uri)) {
                    val enabled = data.opt("enabled") as? Boolean ?: return@addWebMessageListener
                    if (preferences[Option.AUTO_ADVANCE] != enabled) reelAutoScrollChanged(enabled)
                }
                "reel-view" -> if (InstagramLinks.isReel(page.uri)) {
                    val open = data.opt("active") as? Boolean ?: return@addWebMessageListener
                    setReelViewOpen(open)
                }
                "reel" -> if (preferences.modifies(Option.REEL_COUNTER)) {
                    data.optString("id").takeIf(reelId::matches)?.let(reelViewed)
                }
            }
        }
        signalsAttached = true
    }

    private fun activeAssets(page: BrowserPage): Set<String> = buildSet {
        val parts = page.uri.pathSegments
        val route = parts.firstOrNull()
        if (route in accountRoutes) return@buildSet
        val reels = route in setOf("reels", "reel") || parts.getOrNull(1) == "reel"
        val profile = route != null && InstagramLinks.profileHandle(page.uri) != null
        if (route == null || "feed-scroll.js" in installedAssets) add("feed-scroll.js")
        add("tab-navigation.js")
        if (reels) {
            add("reels-layout.js")
            add("reels-motion.js")
            if (InstagramLinks.isReel(page.uri)) add("reel-view.js")
            if (preferences[Option.ADS]) add("reels-ads.js")
        }
        if (reels && preferences[Option.REEL_HOLD_MENU] ||
            route == "direct" && parts.getOrNull(1) == "t" && preferences[Option.MESSAGE_GESTURES]) {
            add("touch-gestures.js")
        }
        val navOptions = listOf(Option.HIDE_SEARCH, Option.HIDE_EXPLORE, Option.HIDE_REELS, Option.HIDE_MESSAGES,
            Option.HIDE_NOTIFICATIONS, Option.HIDE_CREATE, Option.HIDE_META)
        if (route == null || profile || route in setOf("explore", "search", "direct") || navOptions.any { preferences[it] }) {
            add("declutter.js")
        }
        if (preferences[Option.PROMOTIONS] && preferences[Option.DECLUTTER]) add("app-prompt")
        val videoOptions = listOf(Option.VIDEO_CONTROLS, Option.FAST_HOLD, Option.NO_DOUBLE_LIKE)
        // A conversation carries shared Reels and other video, so its thread is a player surface.
        val sharedReels = route == "direct" && parts.getOrNull(1) == "t"
        val mediaRoute = route == null || reels || sharedReels || route in setOf("p", "tv", "explore") ||
            parts.getOrNull(1) == "p"
        val usesVideoTools = InstagramLinks.isReel(page.uri) || mediaRoute && videoOptions.any { preferences[it] } ||
            route == null && preferences[Option.NO_AUTOPLAY] ||
            reels && preferences[Option.REEL_COUNTER] ||
            InstagramLinks.isReelPager(page.uri) && preferences[Option.AUTO_ADVANCE] ||
            route == "stories" && preferences[Option.STORY_HOLD]
        if (usesVideoTools) {
            add("video-controls.js")
        }
        if (preferences[TextSetting.DATE_FORMAT] != "site" || preferences[TextSetting.GRID] != "site" ||
            preferences[Option.CAROUSEL_DRAG] || preferences[Option.PHOTO_AUDIO]) add("site-details.js")
        if (mediaRoute && preferences[Option.PHOTO_AUDIO] || route in setOf("direct", "call") && preferences[Option.CALL_TIMER]) {
            add("optional-media.js")
        }
    }

    private fun applyRuntime(view: WebView, page: BrowserPage) {
        if (preferences[Option.ORIGINAL]) return
        val expected = JSONObject.quote(page.uri.toString())
        val allowed = page.uri.pathSegments.firstOrNull() !in accountRoutes
        val configuration = JSONObject(preferences.pageSettings())
            .put("suspended", playerSuspended)
            .put("page_signals", signalsAttached && allowed)
            .put("save_playback", signalsAttached && allowed)
            .put("auto_scroll_on", container.context.getString(R.string.reels_auto_scroll_on))
            .put("auto_scroll_off", container.context.getString(R.string.reels_auto_scroll_off))
            .put("reel_full_page", container.context.getString(R.string.reel_full_page))
            .toString()
        val request = page to configuration
        if (applying == request) return
        applying = request
        val additions = activeAssets(page) - installedAssets
        val setup = buildString {
            if (!runtimeInstalled) appendLine(pageAssets)
            for (file in additions) appendLine(optionalAssets[file] ?: PageAdjustments.appPromptScript)
        }
        val lateStyle = if (!runtimeInstalled && pageScript == null) styleScript.orEmpty() else ""
        view.evaluateJavascript("""
            (() => {
                if (location.href !== $expected) return;
                $lateStyle
                $setup
                window.__igBrowserPage?.configure($configuration, ${page.generation}, $expected);
                return !!window.__igBrowserPage;
            })();
        """.trimIndent()) { ready ->
            if (view === webView && pageContext == page && !preferences[Option.ORIGINAL]) {
                if (ready == "true") {
                    runtimeInstalled = true
                    installedAssets.addAll(additions)
                } else if (applying == request) applying = null
            }
        }
        if (allowed) mediaMenu.install(view, page)
    }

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
            invalidatePage()
            runtimeInstalled = false
            installedAssets.clear()
            mediaMenu.newDocument()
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
            if (webView === view && view.url == url && failureUrl == null && SiteRules.isSite(Uri.parse(url))) {
                commitPage(view, url)
                autoRetryUsed = false
                loading(false)
                browserChanged()
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (webView !== view) return
            val previous = committedPage
            val page = Uri.parse(url)
            if (!isReload && previous != null && view.url == url && SiteRules.isSite(page) &&
                SiteRules.origin(Uri.parse(previous)) == SiteRules.origin(page)) commitPage(view, url)
            browserChanged()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (webView !== view || failureUrl != null || view.url != url || !SiteRules.isSite(Uri.parse(url))) return
            commitPage(view, url)
            loading(false)
            pageContext?.let { applyRuntime(view, it) }
            browserChanged()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, failure: WebResourceError) {
            if (!request.isForMainFrame) return
            val url = request.url.toString()
            if (url == loadingPage || url == view.url) {
                lastErrorCategory = if (failure.errorCode in retryableErrors) "network" else "page load"
                showFailure(view, url, "Instagram couldn’t load. Check your connection and try again.")
                if (request.method == "GET" && SiteRules.isSite(request.url) && failure.errorCode in retryableErrors) {
                    scheduleRetry(view, url)
                }
            }
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode >= 500) {
                lastErrorCategory = "server"
                showFailure(view, request.url.toString(), "Instagram is temporarily unavailable.")
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
            if (webView === view) {
                lastErrorCategory = "renderer"
                dispose()
                failureUrl = SiteRules.HOME
                error("The browser needs to restart. Try again to reopen Instagram.")
                browserChanged()
            }
            return true
        }
    }

    private fun downloadListener(view: WebView) = DownloadListener { url, _, disposition, mime, _ ->
        if (view !== webView) return@DownloadListener
        val page = pageContext ?: return@DownloadListener
        if (page.uri.pathSegments.firstOrNull() in setOf("direct", "accounts", "challenge")) return@DownloadListener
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

    private fun showContextActions(view: WebView): Boolean {
        val page = pageContext ?: return false
        if (view !== webView || playerSuspended || preferences[Option.ORIGINAL]) return false
        val hit = view.hitTestResult ?: return false
        val privatePage = page.uri.pathSegments.firstOrNull() in setOf("direct", "accounts", "challenge", "checkpoint")
        val location = touchPoint
        val link = if (!privatePage && hit.type == WebView.HitTestResult.SRC_ANCHOR_TYPE) {
            hit.extra?.takeIf { it.length in 1..4096 }?.let(Uri::parse)?.takeIf(SiteRules::isHttps)
        } else null
        val image = hit.type in setOf(WebView.HitTestResult.IMAGE_TYPE, WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE)
        if (link == null && !image) return false
        val canHaveSiteGestures = preferences[Option.FAST_HOLD] || InstagramLinks.isReelPager(page.uri) ||
            page.uri.pathSegments.firstOrNull() == "reel" || page.uri.pathSegments.getOrNull(1) == "reel" ||
            privatePage && page.uri.pathSegments.getOrNull(1) == "t"
        if (canHaveSiteGestures && location != null && view.width > 0 && view.height > 0) {
            val (x, y) = location
            val point = "$x,$y,${view.width},${view.height}"
            // Consume the press so the WebView does not start text selection or its own context UI
            // while the page tracks the hold. The page decides whether to show its own actions.
            evaluateOnPage(
                "window.__igBrowserPage?.gestures?.ownedPress($point) || window.__igBrowserPage?.player?.ownsPress($point) || false"
            ) {
                if (it != "true" && !playerSuspended && pageContext == page && (link != null || image)) {
                    inspectContext(view, page, location, link, privatePage, hit.type)
                }
            }
            return true
        }
        if (link == null && !image) return false
        return inspectContext(view, page, location, link, privatePage, hit.type)
    }

    private fun inspectContext(
        view: WebView,
        page: BrowserPage,
        location: Pair<Float, Float>?,
        link: Uri?,
        privatePage: Boolean,
        hitType: Int
    ): Boolean {
        if (location == null || !mediaMenu.inspectAt(view, location.first, location.second) { source, options ->
            if (playerSuspended || pageContext != source) return@inspectAt
            if (link != null || privatePage || hitType != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE) {
                if (link != null || options != null) contextActions(source, link, options, privatePage)
            } else {
                val (x, y) = location
                evaluateOnPage("window.__igBrowserPage?.tools?.anchorAt($x,$y,${view.width},${view.height})") { raw ->
                    val url = (runCatching { org.json.JSONTokener(raw.orEmpty()).nextValue() }.getOrNull() as? String)
                        ?.takeIf { it.length in 1..4096 }?.let(Uri::parse)?.takeIf(SiteRules::isHttps)
                    if (!playerSuspended && (url != null || options != null)) contextActions(source, url, options, privatePage)
                }
            }
        }) {
            if (link == null) return false
            contextActions(page, link, null, privatePage)
        }
        return true
    }

    fun saveState(out: Bundle) = webView?.saveState(out)
    fun inspectVisibleMedia() = webView?.let(mediaMenu::inspectVisible) ?: false

    fun verifyMedia(page: BrowserPage, token: Int?, urls: List<String>, receive: (Boolean) -> Unit) {
        val view = webView
        if (view == null || preferences[Option.ORIGINAL] && token != null) receive(false)
        else mediaMenu.verify(view, page, token, urls, receive)
    }

    fun goBack(leaveBrowser: () -> Unit) {
        val view = webView ?: return
        if (reelViewOpen) {
            if (!evaluateOnPage("window.__igBrowserPage?.reelView?.close()") {
                setReelViewOpen(false)
            }) setReelViewOpen(false)
            return
        }
        if (resolvingBack) return
        cancelRetry()
        autoRetryUsed = false
        val page = pageContext
        if (page == null || preferences[Option.ORIGINAL]) {
            view.goBack()
            return
        }
        resolvingBack = true
        view.evaluateJavascript("window.__igBrowserTabNavigation?.back() ?? 'web'") { result ->
            if (view !== webView || pageContext != page) return@evaluateJavascript
            resolvingBack = false
            if (!foreground) return@evaluateJavascript
            when (result) {
                "\"handled\"" -> Unit
                "\"exit\"" -> leaveBrowser()
                else -> if (view.canGoBack()) view.goBack()
            }
        }
    }

    fun resume() {
        foreground = true
        playbackKept = false
        webView?.onResume()
        updatePlayerSuspension()
    }

    fun pause(keepPlayback: Boolean = false) {
        foreground = false
        playbackKept = keepPlayback
        cancelRetry()
        updatePlayerSuspension()
        if (!keepPlayback) webView?.onPause()
    }

    fun endPictureInPicture() {
        if (playbackKept && !foreground) {
            playbackKept = false
            evaluateOnPage(PageAdjustments.pauseVideoScript)
            webView?.onPause()
        }
    }

    fun fullscreenVideoSize(receive: (Pair<Int, Int>?) -> Unit) {
        val page = trustedPage
        if (page == null || page.pathSegments.firstOrNull() in setOf("direct", "call", "accounts", "stories", "challenge")) {
            receive(null)
            return
        }
        val script = """
            (() => {
                const root = document.fullscreenElement || document.webkitFullscreenElement;
                const videos = root?.matches('video') ? [root] : root?.querySelectorAll('video');
                if (videos?.length !== 1) return null;
                const video = videos[0];
                if (video.paused || video.ended || video.readyState < 2 || !video.currentSrc || video.mediaKeys ||
                    !(video.videoWidth > 0 && video.videoHeight > 0)) return null;
                return [video.videoWidth,video.videoHeight];
            })()
        """.trimIndent()
        if (!evaluateOnPage(script) { raw ->
            val values = runCatching { org.json.JSONArray(raw.orEmpty()) }.getOrNull()
            val width = values?.optInt(0) ?: 0
            val height = values?.optInt(1) ?: 0
            receive(if (width in 1..16384 && height in 1..16384) width to height else null)
        }) receive(null)
    }

    fun setCovered(value: Boolean) {
        if (covered == value) return
        covered = value
        updatePlayerSuspension()
    }

    fun setFocusLocked(value: Boolean) {
        if (focusLocked == value) return
        focusLocked = value
        updatePlayerSuspension()
        val route = trustedPage?.pathSegments?.firstOrNull()
        if (value && route !in setOf("direct", "accounts", "call")) evaluateOnPage(PageAdjustments.pauseVideoScript)
    }

    private fun updatePlayerSuspension() {
        if (!preferences[Option.ORIGINAL]) {
            evaluateOnPage("window.__igBrowserPage?.suspend($playerSuspended)")
        }
    }

    fun evaluateOnPage(script: String, receive: ((String?) -> Unit)? = null): Boolean {
        val page = pageContext ?: return false
        val view = webView ?: return false
        val href = JSONObject.quote(page.uri.toString())
        view.evaluateJavascript("""
            (() => {
                const generation = window.__igBrowserPage?.generation;
                if (location.href !== $href || generation !== undefined && generation !== ${page.generation}) return null;
                return ($script);
            })()
        """.trimIndent()) { result ->
            if (view === webView && pageContext == page) receive?.invoke(result)
        }
        return true
    }

    fun stop() {
        if (!playbackKept && preferences.modifies(Option.BACKGROUND_VIDEO) && trustedPage != null &&
            trustedPage?.pathSegments?.firstOrNull() !in setOf("direct", "call")) {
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
                invalidatePage()
                loading(true)
                view.reload()
            }
        }
    }

    fun clearCache() = webView?.clearCache(true)

    fun clearSession(onComplete: () -> Unit) {
        dispose()
        CookieManager.getInstance().removeAllCookies {
            CookieManager.getInstance().flush()
            onComplete()
        }
    }

    fun clearBrowserData(onComplete: () -> Unit) {
        if (!canClearBrowserData) return
        dispose()
        WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) { onComplete() }
    }

    private fun showFailure(view: WebView, url: String, message: String) {
        if (webView !== view) return
        failureUrl = url.takeIf { SiteRules.isSite(Uri.parse(it)) } ?: SiteRules.HOME
        invalidatePage()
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
        pageScript = null
        runtimeInstalled = false
        signalsAttached = false
        installedAssets.clear()
        loadingPage = null
        val view = webView ?: return
        clearFind()
        invalidatePage()
        mediaMenu.reset()
        webView = null
        container.removeView(view)
        view.destroy()
    }

    private fun lastPage(): String? {
        if (lastRemembered != null) return lastRemembered
        lastRemembered = runCatching {
            container.context.getSharedPreferences(SESSION_STORE, android.content.Context.MODE_PRIVATE)
                .getString(LAST_PAGE, null)?.takeIf { it.startsWith("https://") }
        }.getOrNull()
        return lastRemembered
    }

    private companion object {
        const val SESSION_STORE = "browser_session"
        const val LAST_PAGE = "last_page"
        val accountRoutes = setOf("accounts", "challenge", "checkpoint", "oauth", "web")
        val reelId = Regex("[A-Za-z0-9_-]{5,32}")
        val playbackSettings = listOf(
            TextSetting.VIDEO_SPEED, TextSetting.VIDEO_SOUND, TextSetting.VIDEO_VOLUME, TextSetting.VIDEO_REPEAT
        ).associateBy { it.key }
        val retryableErrors = setOf(
            WebViewClient.ERROR_CONNECT, WebViewClient.ERROR_TIMEOUT,
            WebViewClient.ERROR_HOST_LOOKUP, WebViewClient.ERROR_IO
        )
    }
}
