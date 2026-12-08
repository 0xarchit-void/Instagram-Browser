(() => {
    'use strict';
    const navigation = window.__igBrowserTabNavigation;
    const page = window.__igBrowserPage;
    const layout = window.__igBrowserReelLayout;
    if (!navigation || !page || !layout || window.__igBrowserReelAds) return;
    window.__igBrowserReelAds = true;
    const onPager = () => page.settings.ads && navigation.isReelPager();
    const capture = {capture: true, signal: page.signal};

    const marker = 'data-ig-browser-sponsored-reel';
    const sponsored = new Set(['sponsored', 'sponsored reel', 'advertisement', 'paid advertisement']);
    const adActions = new Set(['about this ad', 'hide ad', 'why am i seeing this ad?', 'learn more',
        'shop now', 'sign up', 'install now', 'visit website']);
    const dialog = '[role="dialog"],[aria-modal="true"],[contenteditable]';
    const scrollportSelector = '[data-ig-browser-reel-scrollport]';
    const cardBoundary = 'main,[role="main"],body,' + scrollportSelector;
    const retryDelays = [180, 460, 1000];
    const normalize = value => value?.trim().replace(/\s+/g, ' ').toLowerCase();
    const source = video => video.srcObject || video.getAttribute('src') || video.currentSrc;
    const marked = new Map();
    let active;
    let preferredVideo;
    let upcoming;
    let timer;
    let releaseTimer;
    let route;

    function clearMark(video) {
        const record = marked.get(video);
        record?.card.removeAttribute(marker);
        marked.delete(video);
    }

    function block(video, card, media) {
        clearMark(video);
        card.setAttribute(marker, '');
        marked.set(video, {card, source: media});
        if (!video.paused) video.pause();
    }

    function blockKnownAd(video, media) {
        const known = marked.get(video);
        if (!known?.card.contains(video) || (known.source && known.source !== media)) return false;
        if (media) known.source = media;
        if (!video.paused) video.pause();
        return true;
    }

    function centered(element) {
        if (!element?.isConnected) return false;
        const box = element.getBoundingClientRect();
        return box.width >= 100 && box.height >= 100 && box.top <= innerHeight * .45 && box.bottom >= innerHeight * .55;
    }

    function reelCard(video) {
        if (video.closest(dialog)) return null;
        let card;
        for (let node = video.parentElement; node && !node.matches(cardBoundary); node = node.parentElement) {
            if (node.getBoundingClientRect().height > innerHeight * 1.25 || node.querySelectorAll('video').length !== 1) break;
            card = node;
            if (node.matches('article,[role="article"],[role="listitem"]')) break;
        }
        return card;
    }

    function isSponsored(card) {
        let adBadge = false;
        let adAction = false;
        const bounds = card.getBoundingClientRect();
        const inFooter = box => box.top >= Math.max(bounds.top + bounds.height * .6, bounds.bottom - 96) &&
            box.bottom <= bounds.bottom + 48;
        for (const node of [card, ...Array.from(card.querySelectorAll('[aria-label],[title]')).slice(0, 100)]) {
            if (node.closest(dialog)) continue;
            const aria = normalize(node.getAttribute('aria-label'));
            const title = normalize(node.getAttribute('title'));
            if (sponsored.has(aria) || sponsored.has(title)) return true;
            if ((aria === 'ad' || title === 'ad') && inFooter(node.getBoundingClientRect())) adBadge = true;
            if (adActions.has(aria) || adActions.has(title)) adAction = true;
        }

        // Instagram can render the badge and CTA as nested text inside clickable overlays.
        const labels = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let remaining = 240;
        for (let label = labels.nextNode(); label && remaining-- > 0; label = labels.nextNode()) {
            const text = normalize(label.data);
            if (text !== 'ad' && !sponsored.has(text) && !adActions.has(text)) continue;
            const parent = label.parentElement;
            if (parent.closest(dialog) || parent.matches('script,style')) continue;
            range.selectNodeContents(label);
            const box = range.getBoundingClientRect();
            if (box.width === 0 || box.width > 160 || box.height === 0 || box.height > 32) continue;
            if (sponsored.has(text) && inFooter(box)) return true;
            if (text === 'ad' && inFooter(box)) adBadge = true;
            if (adActions.has(text)) adAction = true;
            if (adBadge && adAction) return true;
        }
        return adBadge && adAction;
    }

    function skipActiveAd() {
        if (!active || active.skipped || document.hidden) return;
        const scrollport = active.card.parentElement;
        if (!scrollport?.matches(scrollportSelector) || !centered(active.card) ||
            document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest(dialog)) return;

        const direction = layout.direction;
        const sibling = direction > 0 ? 'nextElementSibling' : 'previousElementSibling';
        let next = active.card[sibling];
        for (let offset = 0; next && offset < 3; offset++, next = next[sibling]) {
            const player = next.querySelector('video');
            const media = player && source(player);
            if (!media) break;
            if (blockKnownAd(player, media)) continue;
            if (isSponsored(next)) {
                block(player, next, media);
                continue;
            }
            if (player.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) break;
            if (layout.move(active.card, next, direction)) {
                active.skipped = true;
                return;
            }
            break;
        }
        const delay = retryDelays[active.attempts++];
        if (delay !== undefined) schedule(delay);
    }

    function checkUpcoming(card) {
        // Only inspect the immediately following card in the verified mobile Reel layout.
        if (!card.parentElement?.matches(scrollportSelector)) return;
        const next = card.nextElementSibling;
        if (!next) return;
        const video = next.querySelector('video');
        if (!video) return;
        const media = source(video);
        if (!media || next === upcoming?.card && video === upcoming.video && media === upcoming.source && upcoming.ready) return;
        const ready = video.readyState > 0;
        if (upcoming?.card === next && video === upcoming.video && media === upcoming.source && !ready) return;
        if (next.querySelectorAll('video').length !== 1) return;
        upcoming = {card: next, video, source: media, ready};
        if (!blockKnownAd(video, media) && isSponsored(next)) block(video, next, media);
    }

    function schedule(delay = 0) {
        clearTimeout(timer);
        timer = setTimeout(checkCurrentReel, delay);
    }

    function currentVideo() {
        const hint = preferredVideo ?? active?.video;
        if (centered(hint)) return hint;
        const scrollport = layout.scrollport;
        if (scrollport) {
            for (const card of scrollport.children) {
                if (centered(card)) return card.querySelector('video');
            }
            return null;
        }
        return null;
    }

    function checkCurrentReel() {
        timer = undefined;
        if (!onPager() || !layout.settled() || !layout.scrollport) return;
        const video = currentVideo();
        preferredVideo = undefined;
        for (const [player, record] of marked) {
            if (!player.isConnected || !record.card.contains(player)) clearMark(player);
        }
        if (!video) {
            active = undefined;
            return;
        }
        const media = source(video);
        if (active?.video !== video || active.source !== media || !active.card.contains(video)) {
            const card = reelCard(video);
            active = card ? {video, card, source: media, attempts: 0, complete: false} : undefined;
            if (card) checkUpcoming(card);
        }
        if (blockKnownAd(video, media)) {
            skipActiveAd();
            return;
        }
        if (!active || active.complete) return;
        clearMark(video);
        if (isSponsored(active.card)) {
            block(video, active.card, media);
            active.complete = true;
            active.attempts = 0;
            skipActiveAd();
            return;
        }
        if (video.paused) return;
        const delay = retryDelays[active.attempts++];
        if (delay !== undefined) schedule(delay);
        else active.complete = true;
    }

    function onPlay(video) {
        if (!(video instanceof HTMLVideoElement) || !onPager() || video.paused || !layout.scrollport?.contains(video)) return;
        const media = source(video);
        if (blockKnownAd(video, media)) {
            if (layout.settled() && timer === undefined && !active?.skipped && centered(video)) {
                preferredVideo = video;
                schedule();
            }
            return;
        }
        if (active?.video === video && active.source === media && (active.complete || timer !== undefined)) return;
        preferredVideo = video;
        if (layout.settled()) schedule();
    }

    for (const event of ['play', 'playing']) document.addEventListener(event, e => onPlay(e.target), capture);
    document.addEventListener('loadedmetadata', e => {
        const video = e.target;
        if (!(video instanceof HTMLVideoElement) || !onPager() || !layout.settled() || !layout.scrollport?.contains(video)) return;
        const card = active?.card;
        if (card?.nextElementSibling?.contains(video)) checkUpcoming(card);
        else if (!active && timer === undefined && centered(video)) {
            preferredVideo = video;
            schedule();
        }
    }, capture);
    for (const event of ['emptied', 'loadstart']) document.addEventListener(event, e => {
        const video = e.target;
        const known = marked.get(video);
        if (!known && video !== active?.video && !upcoming?.card.contains(video)) return;
        const next = source(video);
        if (upcoming?.card.contains(video)) upcoming.ready = false;
        if (known && (!next || (known.source && known.source !== next))) clearMark(video);
        if (video === active?.video && (!next || (active.source && active.source !== next))) {
            active = undefined;
            clearTimeout(timer);
            timer = undefined;
        }
    }, capture);

    for (const type of ['touchend', 'touchcancel']) {
        window.addEventListener(type, () => {
            if (!onPager() || !layout.scrollport) return;
            clearTimeout(releaseTimer);
            releaseTimer = setTimeout(() => schedule(), 280);
        }, {...capture, passive: true});
    }
    document.addEventListener('scrollend', event => {
        if (onPager() && layout.scrollport && event.target === layout.scrollport) schedule(270);
    }, capture);

    function reset() {
        for (const video of marked.keys()) clearMark(video);
        clearTimeout(timer);
        clearTimeout(releaseTimer);
        timer = active = preferredVideo = upcoming = undefined;
    }

    page.onChange(() => {
        const next = onPager() ? location.href : undefined;
        if (route === next) return;
        route = next;
        reset();
        if (next) schedule();
    });
    page.onStop(() => {
        reset();
        delete window.__igBrowserReelAds;
    });
})();
