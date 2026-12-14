(() => {
    'use strict';
    const navigation = window.__igBrowserTabNavigation;
    const page = window.__igBrowserPage;
    if (!navigation || !page || window.__igBrowserReelLayout) return;

    const marker = 'data-ig-browser-reel-scrollport';
    const oversizedMarker = 'data-ig-browser-reel-oversized';
    const overlay = 'data-ig-browser-reel-overlay';
    const swiping = 'data-ig-browser-reel-swiping';
    const controls = 'a,button,input,textarea,[role="button"],[role="dialog"],[role="slider"],[contenteditable],[data-ig-browser-player]';
    const passiveCapture = {capture: true, passive: true, signal: page.signal};
    const overlays = new Set();
    let scrollport;
    let touch;
    let restoreTimer;
    let lastMove = -Infinity;
    let lastScroll = -Infinity;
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

    function positionOf(card) {
        if (!scrollport || card?.parentElement !== scrollport) return NaN;
        return scrollport.scrollTop + card.getBoundingClientRect().top - scrollport.getBoundingClientRect().top;
    }

    function currentCard() {
        if (!scrollport?.isConnected) return null;
        const bounds = scrollport.getBoundingClientRect();
        for (let node = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
            node && node !== scrollport; node = node.parentElement) {
            if (node.parentElement === scrollport) return isCurrent(node) ? node : null;
        }
        return null;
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
            if (!frame?.contains(video)) continue;
            const fitted = parent.getBoundingClientRect();
            const oversized = frame.getBoundingClientRect();
            const alreadyFits = Math.abs(oversized.height - fitted.height) <= 3;
            const usesWindowHeight = oversized.height - fitted.height >= 12 && Math.abs(oversized.height - innerHeight) <= 3;
            if (fitted.height < innerHeight * .7 || (!alreadyFits && !usesWindowHeight)) continue;
            scrollport?.removeEventListener('scroll', onScroll);
            scrollport = parent;
            scrollport.setAttribute(marker, '');
            // Only the oversized layout (frame == window height inside a shorter scrollport)
            // gets the forced frame heights from PageAdjustments; when frames already fit,
            // forcing them fights Instagram's card offsets — image posts overflow their slot
            // into the next Reel and the pager tears/sticks. Leave those heights alone.
            if (usesWindowHeight) scrollport.setAttribute(oversizedMarker, '');
            else scrollport.removeAttribute(oversizedMarker);
            scrollport.addEventListener('scroll', onScroll, {passive: true, signal: page.signal});
            for (const player of scrollport.getElementsByTagName('video')) tagOverlay(player);
            return;
        }
    }

    function onScroll() {
        lastScroll = performance.now();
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
        if (!event.isTrusted || page.reelView?.active || !scrollport?.contains(event.target) || !(event.target instanceof Element)) return;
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
        scrollport?.removeEventListener('scroll', onScroll);
        scrollport?.removeAttribute(marker);
        scrollport?.removeAttribute(oversizedMarker);
        scrollport = undefined;
        direction = 1;
        lastMove = lastScroll = -Infinity;
    }

    function update() {
        if (navigation.isReels()) fitReels(document.querySelector('main video,[role="main"] video'));
    }

    const settled = () => !touch && !document.hidden && !page.settings.suspended &&
        performance.now() - Math.max(lastMove, lastScroll) >= 260;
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

    function nextCard(card) {
        if (!scrollport?.isConnected || card?.parentElement !== scrollport) return null;
        const from = card.getBoundingClientRect();
        // Adjacent slots can contain a photo post (shorter frame, still a full slot) or a
        // video Instagram hasn't mounted yet. Height tolerance must not reject image slots:
        // positionOf uses the slot's actual top, so landing stays exact either way.
        for (let next = card.nextElementSibling, i = 0; next && i < 4; next = next.nextElementSibling, i++) {
            const bounds = next.getBoundingClientRect();
            if (Math.abs(bounds.top - from.bottom) <= Math.max(8, from.height * .25) &&
                bounds.height >= from.height * .5 &&
                Math.abs(bounds.left - from.left) <= 8 && bounds.width >= from.width * .6) return next;
        }
        return null;
    }

    function canMove() {
        if (!navigation.isReelPager() || page.reelView?.active || !settled() || !scrollport?.isConnected ||
            document.activeElement?.closest('input,textarea,[contenteditable],[role="textbox"]')) return false;
        for (const node of document.querySelectorAll('[role="dialog"],[role="menu"],[aria-modal="true"],[data-ig-browser-video-menu]')) {
            if (node.closest('[hidden],[aria-hidden="true"],[inert]') || getComputedStyle(node).visibility !== 'visible') continue;
            const box = node.getBoundingClientRect();
            if (box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight) return false;
        }
        return true;
    }

    window.__igBrowserReelLayout = {
        cardFor,
        isCurrent,
        nextCard,
        positionOf,
        currentCard,
        get direction() { return direction; },
        get scrollport() { return scrollport?.isConnected ? scrollport : null; },
        settled,
        canMove,
        move(from, target, step) {
            if (!canMove() || !isCurrent(from) || target.parentElement !== scrollport) return false;
            const top = positionOf(target);
            if ((top - scrollport.scrollTop) * step < 1) return false;
            direction = step;
            lastMove = performance.now();
            // Instagram can reset the smooth scroll while mounting the next slot.
            scrollport.scrollTo({top, behavior: 'instant'});
            return true;
        }
    };
    for (const event of ['loadedmetadata', 'play']) {
        document.addEventListener(event, e => fitReels(e.target), {capture: true, signal: page.signal});
    }
    // If scrolling comes to rest between cards — Instagram's own snap can be starved by a
    // busy main thread mid-fling, leaving a torn split view — settle onto the nearest card.
    // Already-aligned rests (the normal case) are a no-op, and this never runs mid-touch.
    document.addEventListener('scrollend', event => {
        if (!event.isTrusted || !scrollport?.isConnected || event.target !== scrollport ||
            touch || document.hidden || !navigation.isReelPager()) return;
        const top = scrollport.scrollTop;
        let best = null;
        let bestDelta = Infinity;
        for (const card of scrollport.children) {
            const at = positionOf(card);
            if (!Number.isFinite(at)) continue;
            const delta = Math.abs(at - top);
            if (delta < bestDelta) {
                best = at;
                bestDelta = delta;
            }
        }
        if (best !== null && bestDelta > 2) scrollport.scrollTo({top: best, behavior: 'instant'});
    }, {capture: true, signal: page.signal});
    page.onChange(() => {
        if (!navigation.isReels()) leaveReels();
        else if (!scrollport?.isConnected) update();
    });
    page.onStop(() => {
        leaveReels();
        delete window.__igBrowserReelLayout;
    });
})();
