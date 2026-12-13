(() => {
    'use strict';
    if (window.__igBrowserPage || window.top !== window ||
        !['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)) return;

    const lifetime = new AbortController();
    const listeners = new Set();
    const cleanup = [];
    let href = location.href;
    let settings = {};
    let generation;
    let active = true;

    // Instagram's scrollbars are visually noisy next to the content. Scrolling still works;
    // only the bar and thumb are hidden.
    const chromeStyle = document.createElement('style');
    chromeStyle.textContent = `
        ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
        html, body { scrollbar-width: none !important; -ms-overflow-style: none !important; }
    `;
    (document.head || document.documentElement).append(chromeStyle);

    const publish = () => {
        for (const update of listeners) update(settings);
    };

    const page = {
        signal: lifetime.signal,
        get settings() { return settings; },
        get generation() { return generation; },
        get active() { return active; },
        onChange(update) {
            listeners.add(update);
        },
        onStop(stop) {
            cleanup.push(stop);
        },
        route() {
            if (!active || href === location.href) return;
            href = location.href;
            publish();
        },
        suspend(value) {
            if (settings.suspended === value) return;
            settings = {...settings, suspended: value};
            page.player?.suspend(value);
            page.details?.suspend(value);
            page.extras?.suspend(value);
            page.gestures?.suspend(value);
        },
        configure(value, nextGeneration, expectedUrl) {
            if (!active || expectedUrl !== location.href) return;
            generation = nextGeneration;
            href = location.href;
            settings = value;
            publish();
        },
        stop() {
            active = false;
            lifetime.abort();
            for (const stop of cleanup.reverse()) stop();
            listeners.clear();
            if (window.__igBrowserPage === page) delete window.__igBrowserPage;
        }
    };
    window.__igBrowserPage = page;
    window.navigation?.addEventListener('currententrychange', page.route, {signal: lifetime.signal});
    window.addEventListener('popstate', page.route, {signal: lifetime.signal});
})();
