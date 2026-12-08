(() => {
    'use strict';
    if (window.top !== window || window.__igBrowserFeedScroll) return;
    if (!['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)) return;

    const page = window.__igBrowserPage;
    if (!page) return;
    const baseEvents = {signal: page.signal};
    const tabLinks = new Set(['/explore/', '/reels/', '/direct/inbox/']);
    const tolerance = 32;
    const feedMedia = 'main img, main video, [role="main"] img, [role="main"] video';
    let gesture;
    let saved;
    let cancelRestore;

    function rememberLink(event) {
        if (location.pathname !== '/' || !event.isTrusted || event.button !== 0 ||
            !(event.target instanceof Element)) return;
        const link = event.target.closest('a[href]');
        if (link?.origin !== location.origin || !tabLinks.has(link.pathname)) return;
        gesture = {key: navigation.currentEntry?.key, y: window.scrollY, at: performance.now()};
    }

    function onNavigate(event) {
        if (!saved && !cancelRestore && location.pathname !== '/') return;
        const {destination, navigationType} = event;
        if (destination.url === location.href && navigationType === 'replace') return;
        const restoring = cancelRestore != null;
        cancelRestore?.();
        const target = new URL(destination.url);
        if (destination.sameDocument && target.origin === location.origin) {
            if (location.pathname === '/' && target.pathname !== '/') {
                const key = navigation.currentEntry?.key;
                const userPosition = gesture && gesture.key === key && performance.now() - gesture.at < 1500;
                if (userPosition || !restoring || saved?.key !== key) {
                    const y = userPosition ? gesture.y : window.scrollY;
                    saved = key && y > tolerance ? {key, y} : undefined;
                }
            } else if (target.pathname === '/' && (navigationType !== 'traverse' || destination.key !== saved?.key)) {
                saved = undefined;
            }
        } else {
            saved = undefined;
        }
        gesture = undefined;
    }

    function onPopState() {
        if (location.pathname !== '/' || !saved) return;
        if (navigation.currentEntry?.key === saved.key) restore(saved);
        else saved = undefined;
    }

    function restore(position) {
        const {key, y} = position;
        const controller = new AbortController();
        const started = performance.now();
        const delays = [550, 900, 1250, 1450];
        let next = 0;
        let writes = 0;
        let timer;
        const stop = forget => {
            clearTimeout(timer);
            controller.abort();
            cancelRestore = undefined;
            if (forget && saved === position) saved = undefined;
        };
        cancelRestore = () => stop(false);
        for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
            window.addEventListener(type, event => {
                if (event.isTrusted) stop(true);
            }, {capture: true, passive: true, signal: controller.signal});
        }

        function check() {
            const elapsed = performance.now() - started;
            if (elapsed >= 1500 || location.pathname !== '/' || navigation.currentEntry?.key !== key) {
                stop(true);
                return;
            }
            if (Math.abs(window.scrollY - y) > tolerance) {
                const root = document.scrollingElement;
                if (root && root.scrollHeight - root.clientHeight >= y - tolerance &&
                    document.querySelector(feedMedia)) {
                    window.scrollTo({top: y, behavior: 'instant'});
                    if (++writes === 2) {
                        stop(true);
                        return;
                    }
                }
            }
            while (next < delays.length && delays[next] <= elapsed) next++;
            if (next < delays.length) timer = setTimeout(check, delays[next++] - elapsed);
            else stop(true);
        }
        timer = setTimeout(check, delays[next++]);
    }

    function start() {
        if (window.__igBrowserFeedScroll || !window.navigation?.currentEntry) return;
        window.__igBrowserFeedScroll = true;
        navigation.addEventListener('navigate', onNavigate, baseEvents);
        window.addEventListener('popstate', onPopState, baseEvents);
        const capture = {...baseEvents, capture: true, passive: true};
        document.addEventListener('pointerdown', rememberLink, capture);
        document.addEventListener('click', rememberLink, capture);
        window.addEventListener('pagehide', () => {
            saved = undefined;
            gesture = undefined;
            cancelRestore?.();
        }, baseEvents);
        page.onStop(() => {
            cancelRestore?.();
            delete window.__igBrowserFeedScroll;
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, {once: true, signal: page.signal});
    } else {
        start();
    }
})();
