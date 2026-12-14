package app.instagrambrowser

import org.json.JSONObject

internal object PageAdjustments {
    private const val STYLE_ID = "ig-browser-style"
    private const val APP_PROMPT = "data-ig-browser-app-prompt"
    private val topInstagramPage = "window.top === window && " +
        "['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)"

    fun styleScript(preferences: BrowserPreferences): String? {
        val declutter = preferences.modifies(Option.DECLUTTER)
        val hidePromotions = declutter && preferences.modifies(Option.PROMOTIONS)
        val css = buildString {
            if (!preferences[Option.ORIGINAL]) {
                appendLine("""
                    [data-ig-browser-reel-oversized] > div[style*="position: absolute"][style*="height: 100%"] > div > div,
                    [data-ig-browser-reel-oversized] > div[style*="position: absolute"][style*="height: 100%"] > div > div > div:has(video) {
                        height: 100% !important;
                        max-height: 100% !important;
                    }
                    [data-ig-browser-reel-scrollport] > div[style*="position: absolute"][style*="height: 100%"] > div > div > div:has(img):not(:has(video)) {
                        height: 100% !important;
                        max-height: 100% !important;
                        margin-block: 0 !important;
                    }
                    [data-ig-browser-reel-scrollport] > div[style*="position: absolute"][style*="height: 100%"] > div > div:has(img):not(:has(video)) img {
                        width: 100% !important;
                        height: 100% !important;
                        object-fit: cover !important;
                    }
                    [data-ig-browser-reel-scrollport][data-ig-browser-reel-swiping] [data-ig-browser-reel-overlay] {
                        opacity: 0 !important;
                        pointer-events: none !important;
                    }
                """.trimIndent())
            }
            if (!preferences[Option.ORIGINAL]) {
                appendLine("""
                    [data-ig-browser-hidden] { display: none !important; }
                    [data-ig-browser-feed-filtered] {
                        height: 1px !important;
                        min-height: 0 !important;
                        max-height: 1px !important;
                        margin-block: 0 !important;
                        padding-block: 0 !important;
                        border-width: 0 !important;
                        overflow: hidden !important;
                        visibility: hidden !important;
                        pointer-events: none !important;
                    }
                """.trimIndent())
            }
            if (preferences.modifies(Option.ADS)) {
                appendLine("""
                    [data-ig-browser-sponsored-reel],
                    [data-ig-browser-sponsored-reel] * { visibility: hidden !important; }
                    [data-ig-browser-reel-scrollport] > [data-ig-browser-sponsored-reel]::after {
                        content: "Swipe up for the next Reel";
                        visibility: visible;
                        position: absolute;
                        inset: 0;
                        display: grid;
                        place-items: center;
                        background: #111318;
                        color: #e7e8eb;
                        font: 14px system-ui, sans-serif;
                        pointer-events: none;
                    }
                """.trimIndent())
            }
            if (hidePromotions) {
                appendLine("""
                    [role=banner] a[href^="https://play.google.com/store/apps/details?id=com.instagram.android"],
                    [role=banner] a[href^="https://apps.apple.com/"][href*="id389801252"],
                    [role=dialog][aria-label="Open in Instagram"]:has(a[href^="instagram://"]),
                    [role=dialog][aria-label="Open in app"]:has(a[href^="instagram://"]),
                    [$APP_PROMPT] {
                        display: none !important;
                    }
                """.trimIndent())
            }
            if (preferences.modifies(Option.ANIMATION)) {
                appendLine("""
                    html { scroll-behavior: auto !important; }
                    svg[aria-hidden=true] { animation: none !important; }
                """.trimIndent())
            }
        }
        if (css.isBlank()) return null
        return """
            (() => {
                if (!($topInstagramPage)) return;
                const insert = () => {
                    const css = ${JSONObject.quote(css)};
                    let style = document.getElementById('$STYLE_ID');
                    if (style) {
                        if (style.textContent !== css) style.textContent = css;
                        return;
                    }
                    style = document.createElement('style');
                    style.id = '$STYLE_ID';
                    style.textContent = css;
                    (document.head || document.documentElement).appendChild(style);
                };
                if (document.documentElement) insert();
                else document.addEventListener('DOMContentLoaded', insert, {once: true});

            })();
        """.trimIndent()
    }

    val appPromptScript = """
      (() => {
        if (!($topInstagramPage) || window.__igBrowserCheckAppPrompt) return;
        if (window.__igBrowserCheckAppPrompt) {
            window.__igBrowserCheckAppPrompt();
            return;
        }
        const controls = 'button,a[href],[role="button"]';
        const appLabels = new Set(['open in app', 'open in instagram', 'use the app']);
        const labels = node => [node.getAttribute('aria-label'), node.getAttribute('title'),
            node.querySelector('svg[aria-label]')?.getAttribute('aria-label'), node.textContent]
            .map(value => value?.trim().toLowerCase());
        const isAppAction = node => labels(node).some(label => appLabels.has(label));
        const isDismiss = node => labels(node).some(label => ['close', 'dismiss', '×', '✕'].includes(label));
        const hasPromptActions = container => {
            const actions = container.querySelectorAll(controls);
            return actions.length === 2 &&
                (isAppAction(actions[0]) && isDismiss(actions[1]) || isAppAction(actions[1]) && isDismiss(actions[0]));
        };
        const enabled = () => document.getElementById('$STYLE_ID')?.textContent.includes('[$APP_PROMPT]');
        let tagged;
        let timer;
        const tagPrompt = () => {
            if (!enabled()) return true;
            if (tagged?.isConnected && hasPromptActions(tagged)) return true;
            tagged?.removeAttribute('$APP_PROMPT');
            tagged = undefined;
            const seen = new Set();
            for (const offset of [24, 56, 88, 120]) {
                if (offset >= innerHeight) break;
                const nodes = document.elementsFromPoint(innerWidth / 2, innerHeight - offset);
                for (const node of nodes) {
                    for (let container = node; container && container !== document.body && !seen.has(container);
                        container = container.parentElement) {
                        seen.add(container);
                        const position = getComputedStyle(container).position;
                        if (position !== 'fixed' && position !== 'sticky') continue;
                        const rect = container.getBoundingClientRect();
                        if (rect.width < innerWidth * .55 || rect.height < 32 ||
                            rect.height > Math.min(200, innerHeight * .34) || Math.abs(innerHeight - rect.bottom) > 72) continue;
                        if (container.closest('[role="dialog"],[aria-modal="true"]') ||
                            container.querySelector('form,input,textarea,[contenteditable]')) continue;
                        if (hasPromptActions(container)) {
                            container.setAttribute('$APP_PROMPT', '');
                            tagged = container;
                            return true;
                        }
                    }
                }
            }
            return false;
        };
        const checkPrompt = () => {
            if (!enabled()) return;
            clearTimeout(timer);
            timer = setTimeout(() => {
                if (!tagPrompt()) timer = setTimeout(tagPrompt, 1700);
            }, 250);
        };
        window.__igBrowserCheckAppPrompt = checkPrompt;
        let watching = false;
        const page = window.__igBrowserPage;
        const stop = () => {
            clearTimeout(timer);
            tagged?.removeAttribute('$APP_PROMPT');
            tagged = undefined;
        };
        page.onChange(settings => {
            if (settings.promotions) {
                watching = true;
                checkPrompt();
            } else if (watching) {
                watching = false;
                stop();
            }
        });
        document.addEventListener('scrollend', event => {
            if (watching && !tagged?.isConnected &&
                (event.target === document || event.target === document.scrollingElement)) checkPrompt();
        }, {capture: true, signal: page.signal});
        page.onStop(() => { stop(); delete window.__igBrowserCheckAppPrompt; });
      })();
    """.trimIndent()

    val clearStyleScript = """
        (() => {
            if ($topInstagramPage) document.getElementById('$STYLE_ID')?.remove();
        })();
    """.trimIndent()

    val pauseVideoScript = """
        (() => {
            if (!($topInstagramPage)) return;
            for (const video of document.getElementsByTagName('video')) {
                if (!video.paused && !video.ended) video.pause();
            }
        })()
    """.trimIndent()
}
