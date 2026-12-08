(() => {
    'use strict';
    const navigation = window.__igBrowserTabNavigation;
    const page = window.__igBrowserPage;
    if (!navigation || !page || window.__igBrowserReelMotion) return;

    const scrollportSelector = '[data-ig-browser-reel-scrollport]';
    const titleSelector = 'a[href*="/reels/audio/"]';
    const titles = new Map();
    const changedCards = new Set();
    const pausedTitles = new WeakSet();
    let scrollport;
    let reduced = false;
    let swiping = false;
    let queuedScan;

    function update(state) {
        for (const animation of state.effects) {
            if (!animation.effect?.target?.isConnected || animation.playState === 'idle') {
                state.effects.delete(animation);
                pausedTitles.delete(animation);
                continue;
            }
            if (reduced || swiping || state.visible === false) {
                if (animation.playState !== 'running') continue;
                animation.pause();
                if (reduced) animation.currentTime = 0;
                pausedTitles.add(animation);
            } else if (state.visible === true && pausedTitles.delete(animation) && animation.playState === 'paused') {
                animation.play();
            }
        }
    }

    const visibility = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const state = titles.get(entry.target);
            if (!state) continue;
            state.visible = entry.isIntersecting && entry.intersectionRatio >= .01;
            update(state);
        }
    }, {threshold: .01});

    function addTitle(link) {
        if (link.origin !== location.origin || !link.pathname.startsWith('/reels/audio/')) return;
        let state = titles.get(link);
        if (state) {
            update(state);
            if (state.effects.size) return;
        }
        const effects = new Set();
        for (const animation of link.getAnimations({subtree: true})) {
            const effect = animation.effect;
            if (!effect || effect.getTiming().iterations !== Infinity) continue;
            const [first, last, extra] = effect.getKeyframes();
            if (extra || first?.transform !== 'translateX(0px)' || last?.transform !== 'translateX(-100%)') continue;
            effects.add(animation);
        }
        if (!effects.size) {
            if (state) release(link, state);
            return;
        }
        if (!state) {
            state = {visible: null, effects};
            titles.set(link, state);
            visibility.observe(link);
        } else state.effects = effects;
        update(state);
    }

    function release(link, state) {
        visibility.unobserve(link);
        for (const animation of state.effects) {
            if (pausedTitles.delete(animation) && animation.effect?.target?.isConnected && animation.playState === 'paused') {
                animation.play();
            }
        }
        titles.delete(link);
    }

    function cardFor(video) {
        for (let node = video.parentElement; node; node = node.parentElement) {
            if (node.parentElement === scrollport) return node;
        }
        return null;
    }

    function scan() {
        queuedScan = undefined;
        const reels = navigation.isReels();
        if (reels && swiping) return;
        const current = reels ? (scrollport?.isConnected ? scrollport : document.querySelector(scrollportSelector)) : null;
        if (current !== scrollport) {
            cardChanges.disconnect();
            changedCards.clear();
            scrollport = current;
            if (scrollport) {
                cardChanges.observe(scrollport, {childList: true});
                for (const card of scrollport.children) changedCards.add(card);
            }
        }
        const scope = reels ? scrollport || (reduced ? document : null) : null;
        for (const [link, state] of titles) {
            if (!link.isConnected || !scope?.contains(link) || !link.pathname.startsWith('/reels/audio/')) {
                release(link, state);
            }
        }
        if (scope === document) {
            for (const link of document.querySelectorAll(titleSelector)) addTitle(link);
        } else if (scrollport) {
            for (const card of changedCards) {
                if (card.parentElement !== scrollport) continue;
                for (const link of card.querySelectorAll(titleSelector)) addTitle(link);
            }
        }
        changedCards.clear();
    }

    function scheduleScan() {
        if (!swiping && queuedScan == null) queuedScan = setTimeout(scan, 180);
    }

    // Observe only direct card changes in the Reel scrollport. Playback also covers recycled cards.
    const cardChanges = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof Element) changedCards.add(node);
            }
        }
        scheduleScan();
    });
    for (const event of ['loadedmetadata', 'play']) document.addEventListener(event, e => {
        if (!navigation.isReels() || !(e.target instanceof HTMLVideoElement)) return;
        const card = scrollport && cardFor(e.target);
        if (card) changedCards.add(card);
        if (card || !scrollport?.isConnected) scheduleScan();
    }, {capture: true, signal: page.signal});

    window.__igBrowserReelMotion = {
        setSwiping(value) {
            if (swiping === value) return;
            swiping = value;
            if (!navigation.isReels()) return;
            for (const state of titles.values()) update(state);
            if (!swiping) scheduleScan();
        },
        setReduced(enabled) {
            if (reduced === enabled) return;
            reduced = enabled;
            for (const state of titles.values()) update(state);
            scheduleScan();
        }
    };
    page.onChange(settings => {
        window.__igBrowserReelMotion.setReduced(!!settings.animation);
        if (navigation.isReels()) scheduleScan();
        else {
            clearTimeout(queuedScan);
            scan();
        }
    });
    page.onStop(() => {
        clearTimeout(queuedScan);
        cardChanges.disconnect();
        visibility.disconnect();
        for (const [link, state] of titles) release(link, state);
        changedCards.clear();
        delete window.__igBrowserReelMotion;
    });
})();
