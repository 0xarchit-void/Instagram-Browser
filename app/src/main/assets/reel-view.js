(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.reelView) return;

    const view = 'data-ig-browser-reel-view';
    let current;
    let style;

    const supported = () => page.active && page.settings.page_signals &&
        window.__igBrowserTabNavigation?.isReels() === true &&
        typeof HTMLElement.prototype.showPopover === 'function';

    function eligible(video) {
        if (!supported() || page.settings.suspended || document.hidden || !(video instanceof HTMLVideoElement) ||
            !video.isConnected || !video.currentSrc || !video.videoWidth || video.controls ||
            video.closest('[data-ig-browser-sponsored-reel]')) return false;
        if (current?.video === video) return true;
        const layout = window.__igBrowserReelLayout;
        const box = video.getBoundingClientRect();
        const pager = window.__igBrowserTabNavigation.isReelPager();
        return !video.hasAttribute('popover') && box.width > 0 && box.height > 0 &&
            box.bottom > 0 && box.top < innerHeight &&
            (!pager || !layout?.scrollport || layout.isCurrent(layout.cardFor(video)));
    }

    function isCenter(video, x) {
        if (!supported()) return false;
        const bounds = video.getBoundingClientRect();
        const left = Math.max(0, bounds.left);
        const right = Math.min(innerWidth, bounds.right);
        return right > left && Math.abs((x - left) / (right - left) - .5) <= .2;
    }

    function notify(state, active) {
        window.igBrowserSignals?.postMessage(JSON.stringify({
            kind: 'reel-view', href: state.href, generation: state.generation, active
        }));
    }

    function close(resume = true) {
        const state = current;
        if (!state) return false;
        current = undefined;
        state.events.abort();
        state.visibility.disconnect();
        const {video} = state;
        if (video.matches(':popover-open')) video.hidePopover();
        video.removeAttribute('popover');
        video.removeAttribute(view);
        notify(state, false);
        if (resume && state.resume && location.href === state.href && !page.settings.suspended && !document.hidden &&
            video.isConnected && video.currentSrc === state.source && !video.ended && video.paused) {
            void video.play().catch(() => {});
        }
        page.player?.reelViewChanged();
        return true;
    }

    function installStyle() {
        if (style?.isConnected) return;
        style = document.createElement('style');
        style.textContent = `
            video[${view}]:popover-open {
                position:fixed !important; inset:0 !important; width:100% !important; height:100% !important;
                min-width:0 !important; min-height:0 !important; max-width:none !important; max-height:none !important;
                margin:0 !important; padding:0 !important; border:0 !important; border-radius:0 !important;
                object-fit:contain !important; object-position:center !important; transform:none !important;
                background:#000 !important; visibility:visible !important; opacity:1 !important;
                pointer-events:auto !important; touch-action:none !important;
            }
            video[${view}]::backdrop { background:#000; }
        `;
        (document.head || document.documentElement).append(style);
    }

    function open(video) {
        if (current) return current.video === video;
        if (!eligible(video)) return false;
        installStyle();
        video.setAttribute(view, '');
        video.setAttribute('popover', 'manual');
        try {
            video.showPopover();
        } catch (_) {
            // The website can remove the player while its options menu closes.
        }
        if (!video.matches(':popover-open')) {
            video.removeAttribute('popover');
            video.removeAttribute(view);
            return false;
        }
        const events = new AbortController();
        const visibility = new IntersectionObserver(([entry]) => {
            if (current?.video === video && !entry.isIntersecting && !video.isConnected) close(false);
        });
        visibility.observe(video);
        const state = {video, events, visibility, href: location.href, generation: page.generation,
            source: video.currentSrc, frozen: false, resume: false};
        current = state;
        const capture = {capture: true, signal: events.signal};
        window.addEventListener('click', event => {
            if (!event.isTrusted || event.target !== video) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        }, capture);
        for (const type of ['contextmenu', 'wheel']) video.addEventListener(type, event => {
            event.preventDefault();
            event.stopPropagation();
        }, {...capture, passive: false});
        for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend']) {
            video.addEventListener(type, event => event.stopPropagation(), {...capture, passive: true});
        }
        video.addEventListener('toggle', () => {
            if (!video.matches(':popover-open')) close(false);
        }, capture);
        video.addEventListener('emptied', () => close(false), capture);
        video.addEventListener('loadedmetadata', () => {
            if (video.currentSrc !== state.source) close(false);
        }, capture);
        page.player?.reelViewChanged();
        notify(state, true);
        return true;
    }

    function freeze(video) {
        if (!open(video)) return false;
        if (current.frozen) return true;
        current.frozen = true;
        current.resume = !video.paused && !video.ended;
        video.pause();
        video.addEventListener('play', () => video.pause(), {signal: current.events.signal});
        return true;
    }

    page.reelView = {
        get active() { return !!current; },
        get frozen() { return current?.frozen === true; },
        get video() { return current?.video; },
        eligible, isCenter, open, freeze, close
    };
    page.onChange(() => {
        if (current && (location.href !== current.href || page.generation !== current.generation || !supported())) close(false);
    });
    page.onStop(() => {
        close(false);
        style?.remove();
    });
})();
