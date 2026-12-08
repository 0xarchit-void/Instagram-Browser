(() => {
    'use strict';
    const navigation = window.__igBrowserTabNavigation;
    const page = window.__igBrowserPage;
    if (!navigation || !page || window.__igBrowserReelLayout) return;

    const marker = 'data-ig-browser-reel-scrollport';
    const overlay = 'data-ig-browser-reel-overlay';
    const swiping = 'data-ig-browser-reel-swiping';
    const controls = 'a,button,input,textarea,[role="button"],[role="dialog"],[role="slider"],[contenteditable]';
    const passiveCapture = {capture: true, passive: true, signal: page.signal};
    const overlays = new Set();
    let scrollport;
    let touch;
    let restoreTimer;
    let lastMove = -Infinity;
    let direction = 1;
    const motion = () => window.__igBrowserReelMotion;

    function tagOverlay(video) {
        const layer = video.nextElementSibling;
        if (!scrollport.contains(video) || !layer || layer.hasAttribute(overlay) || layer.querySelector('video') ||
            !layer.querySelector('a[href*="/reels/audio/"]') ||
            !layer.querySelector('[aria-label="Comment" i],[aria-label="Share" i]')) return;
        for (const item of overlays) if (!item.isConnected) overlays.delete(item);
        overlays.add(layer);
        layer.setAttribute(overlay, '');
    }

    function fitReels(video) {
        if (!navigation.isReels() || !(video instanceof HTMLVideoElement)) return;
        if (scrollport?.isConnected) {
            tagOverlay(video);
            return;
        }
        for (let card = video.parentElement; card && !card.matches('main,[role="main"],body'); card = card.parentElement) {
            if (card.style.position !== 'absolute' || card.style.height !== '100%') continue;
            const parent = card.parentElement;
            const layout = getComputedStyle(parent);
            if (layout.position !== 'fixed' || !['scroll', 'auto'].includes(layout.overflowY)) continue;
            const frame = card.firstElementChild?.firstElementChild?.firstElementChild;
            if (!frame?.contains(video)) return;
            const fitted = parent.getBoundingClientRect();
            const oversized = frame.getBoundingClientRect();
            const alreadyFits = Math.abs(oversized.height - fitted.height) <= 3;
            const usesWindowHeight = oversized.height - fitted.height >= 12 && Math.abs(oversized.height - innerHeight) <= 3;
            if (fitted.height < innerHeight * .7 || (!alreadyFits && !usesWindowHeight)) return;
            scrollport = parent;
            scrollport.setAttribute(marker, '');
            for (const player of scrollport.getElementsByTagName('video')) tagOverlay(player);
            return;
        }
    }

    function restoreOverlays() {
        clearTimeout(restoreTimer);
        scrollport?.removeAttribute(swiping);
        motion()?.setSwiping(false);
    }

    function endTouch(event) {
        if (!touch) return;
        const start = touch;
        touch = undefined;
        const end = event?.type === 'touchend' ? Array.from(event.changedTouches)
            .find(point => point.identifier === start.identifier) : null;
        const dy = end ? end.clientY - start.clientY : 0;
        if (end && Math.abs(dy) >= 50 && Math.abs(dy) >= Math.abs(end.clientX - start.clientX) * 1.5) {
            direction = dy < 0 ? 1 : -1;
            lastMove = performance.now();
        }
        document.removeEventListener('touchmove', detectVerticalSwipe, true);
        if (scrollport?.hasAttribute(swiping)) restoreTimer = setTimeout(restoreOverlays, 210);
    }

    function detectVerticalSwipe(event) {
        const point = event.touches[0];
        if (!touch || event.touches.length !== 1 || point.identifier !== touch.identifier) {
            endTouch();
            return;
        }
        const dx = Math.abs(point.clientX - touch.clientX);
        const dy = Math.abs(point.clientY - touch.clientY);
        if (dy >= 16 && dy >= dx * 1.5) {
            document.removeEventListener('touchmove', detectVerticalSwipe, true);
            scrollport?.setAttribute(swiping, '');
            motion()?.setSwiping(true);
        } else if (dx >= 16 && dx >= dy * 1.5) endTouch();
    }

    document.addEventListener('touchstart', event => {
        if (!event.isTrusted || !scrollport?.contains(event.target) || !(event.target instanceof Element)) return;
        endTouch();
        if (scrollport.hasAttribute(swiping)) restoreOverlays();
        if (event.touches.length !== 1 || event.target.closest(controls)) return;
        touch = event.touches[0];
        document.addEventListener('touchmove', detectVerticalSwipe, passiveCapture);
    }, passiveCapture);
    window.addEventListener('touchend', endTouch, passiveCapture);
    window.addEventListener('touchcancel', endTouch, passiveCapture);

    function leaveReels() {
        endTouch();
        restoreOverlays();
        for (const layer of overlays) layer.removeAttribute(overlay);
        overlays.clear();
        scrollport?.removeAttribute(marker);
        scrollport = undefined;
        direction = 1;
        lastMove = -Infinity;
    }

    function update() {
        if (navigation.isReels()) fitReels(document.querySelector('main video,[role="main"] video'));
    }

    const settled = () => !touch && !document.hidden && !page.settings.suspended && performance.now() - lastMove >= 260;
    function cardFor(video) {
        if (!(video instanceof HTMLVideoElement) || !navigation.isReelPager() ||
            !scrollport?.isConnected || !scrollport.contains(video)) return null;
        let card = video.parentElement;
        while (card && card.parentElement !== scrollport) card = card.parentElement;
        if (card && card.querySelector('video') === video && card.querySelectorAll('video').length === 1) return card;
        return null;
    }
    function isCurrent(card) {
        if (!card || !scrollport?.isConnected || card.parentElement !== scrollport) return false;
        const port = scrollport.getBoundingClientRect();
        const center = port.top + port.height / 2;
        const bounds = card.getBoundingClientRect();
        return bounds.top <= center && bounds.bottom > center;
    }

    window.__igBrowserReelLayout = {
        cardFor,
        isCurrent,
        get direction() { return direction; },
        get scrollport() { return scrollport?.isConnected ? scrollport : null; },
        settled,
        move(from, target, step) {
            if (!navigation.isReelPager() || !settled() || !scrollport?.isConnected ||
                !isCurrent(from) || target.parentElement !== scrollport) return false;
            if (document.activeElement?.closest('input,textarea,[contenteditable],[role="textbox"]') ||
                Array.from(document.querySelectorAll('[role="dialog"],[role="menu"],[aria-modal="true"]')).slice(0, 16)
                    .some(node => !node.closest('[hidden],[aria-hidden="true"],[inert]') && node.getClientRects().length &&
                        getComputedStyle(node).visibility === 'visible')) return false;
            const bounds = scrollport.getBoundingClientRect();
            const distance = target.getBoundingClientRect().top - bounds.top;
            if (distance * step < 1) return false;
            lastMove = performance.now();
            scrollport.scrollBy({top: distance, behavior: 'instant'});
            return true;
        }
    };
    for (const event of ['loadedmetadata', 'play']) {
        document.addEventListener(event, e => fitReels(e.target), {capture: true, signal: page.signal});
    }
    page.onChange(() => {
        if (!navigation.isReels()) leaveReels();
        else if (!scrollport?.isConnected) update();
    });
    page.onStop(() => {
        leaveReels();
        delete window.__igBrowserReelLayout;
    });
})();
