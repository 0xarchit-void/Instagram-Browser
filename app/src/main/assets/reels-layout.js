(() => {
    'use strict';
    const navigation = window.__igBrowserTabNavigation;
    if (!navigation || window.__igBrowserReelLayout) return;
    window.__igBrowserReelLayout = true;

    const marker = 'data-ig-browser-reel-scrollport';
    const overlay = 'data-ig-browser-reel-overlay';
    const swiping = 'data-ig-browser-reel-swiping';
    const controls = 'a,button,input,textarea,[role="button"],[role="dialog"],[role="slider"],[contenteditable]';
    const passiveCapture = {capture: true, passive: true};
    let scrollport;
    let touch;
    let restoreTimer;

    function tagOverlay(video) {
        const layer = video.nextElementSibling;
        if (!scrollport.contains(video) || !layer || layer.hasAttribute(overlay) || layer.querySelector('video') ||
            !layer.querySelector('a[href*="/reels/audio/"]') ||
            !layer.querySelector('[aria-label="Comment" i],[aria-label="Share" i]')) return;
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
        window.__igBrowserReelMotion?.setSwiping(false);
    }

    function endTouch() {
        if (!touch) return;
        touch = undefined;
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
            window.__igBrowserReelMotion?.setSwiping(true);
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
        if (!scrollport) return;
        endTouch();
        restoreOverlays();
        for (const video of scrollport.getElementsByTagName('video')) {
            if (!video.paused && !video.ended) video.pause();
        }
        scrollport.removeAttribute(marker);
        scrollport = undefined;
    }

    function update() {
        if (navigation.isReels()) fitReels(document.querySelector('main video,[role="main"] video'));
    }

    for (const event of ['loadedmetadata', 'play']) document.addEventListener(event, e => fitReels(e.target), true);
    window.navigation?.addEventListener('currententrychange', event => {
        if (!navigation.isReels()) leaveReels();
        else if (event.from.url !== location.href) requestAnimationFrame(update);
    });
    update();
})();
