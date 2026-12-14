(() => {
    'use strict';
    if (window.top !== window || window.__igBrowserTabNavigation) return;
    if (!['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)) return;

    const page = window.__igBrowserPage;
    if (!page) return;
    const baseEvents = {signal: page.signal};
    const capture = {capture: true, signal: page.signal};
    const knownTabs = new Set(['/', '/explore/', '/reels/', '/direct/inbox/']);
    const refreshableTabs = new Set(['/', '/explore/', '/reels/']);
    const profilePath = /^\/[a-z0-9._]{1,30}\/$/i;
    const reelPath = /^(?:\/reels\/?|\/reels\/(?!audio\/?$)[\w-]+\/?|\/(?:[a-z0-9._]{1,30}\/)?reel\/[\w-]+\/?)$/i;
    const tabLinks = 'a[href="/"],a[href="/explore/"],a[href="/reels/"],a[href="/direct/inbox/"],' +
        'a[href]:has(img[alt*="profile picture" i])';
    const editable = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const excluded = editable + ',[role="dialog"],[role="menu"],[data-ig-browser-player],[data-ig-browser-reel-view]';
    let gesture;
    let swipeListeners;
    let pressInfo;
    let pressTimer;
    let consumedPress;
    let tapStart;
    let lastTap;
    let pendingLikeRepair;
    let heartEl;
    let heartStyle;
    let transition = 0;
    let backing = false;
    let refreshing = false;
    let tabOrder = [...knownTabs];
    let cachedTabs;
    let following;

    function tabPath(path) {
        return reelPath.test(path) ? '/reels/' : path;
    }

    function currentTab() {
        return tabPath(location.pathname);
    }

    function tabBounds(link) {
        if (!link.isConnected || link.closest('[data-ig-browser-hidden]') || link.origin !== location.origin ||
            (!knownTabs.has(link.pathname) && !profilePath.test(link.pathname))) return null;
        const r = link.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        if (r.width < 24 || r.width > 100 || y < innerHeight - 110 ||
            !link.contains(document.elementFromPoint(x, y))) return null;
        return {link, x, y};
    }

    function visibleTabs() {
        if (cachedTabs) {
            const visible = cachedTabs.map(tabBounds);
            const home = visible.find(tab => tab?.link.pathname === '/');
            if (home && visible.every(tab => tab && Math.abs(tab.y - home.y) <= 16)) {
                return visible.sort((a, b) => a.x - b.x);
            }
            cachedTabs = undefined;
        }
        const visible = Array.from(document.querySelectorAll(tabLinks), tabBounds).filter(Boolean);
        const home = visible.find(({link}) => link.pathname === '/');
        if (!home) return [];
        const row = visible.filter(({y}) => Math.abs(y - home.y) <= 16).sort((a, b) => a.x - b.x);
        const paths = new Set(row.map(({link}) => link.pathname));
        if (paths.size > knownTabs.size && [...knownTabs].every(path => paths.has(path))) {
            cachedTabs = row.map(({link}) => link);
        }
        return row;
    }

    function rememberTabs(tabs) {
        const paths = [...new Set(tabs.map(({link}) => link.pathname))];
        const expected = [...knownTabs].filter(path => !page.isHiddenTab?.(path));
        if (expected.every(path => paths.includes(path))) tabOrder = paths;
    }

    function followingLink() {
        return Array.from(document.querySelectorAll('a[href*="variant=following"]')).find(link =>
            link.origin === location.origin && link.pathname === '/' && link.getClientRects().length &&
            !link.closest('[inert],[aria-hidden="true"]'));
    }

    window.navigation?.addEventListener('navigate', event => {
        if (location.pathname === '/' || event.destination.url.startsWith(location.origin + '/direct/inbox/')) {
            rememberTabs(visibleTabs());
        }
        const choice = followingLink();
        if (choice) following = choice.href;
    }, baseEvents);

    document.addEventListener('click', event => {
        // A long-press that opened Settings must not also navigate Home (or refresh it).
        if (consumedPressAt(event.clientX, event.clientY)) {
            consumedPress = undefined;
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        // If Instagram's own double-tap path toggled our like straight back off, re-apply
        // it once the click dispatch has fully landed.
        if (pendingLikeRepair && performance.now() - pendingLikeRepair.at < 400 &&
            Math.hypot(event.clientX - pendingLikeRepair.x, event.clientY - pendingLikeRepair.y) < 44) {
            const {button} = pendingLikeRepair;
            pendingLikeRepair = undefined;
            setTimeout(() => { if (button.isConnected && !likeIsOn(button)) button.click(); }, 0);
        }
        if (!(event.target instanceof Element)) return;
        const link = event.target.closest('a[href]');
        if (!link || link.origin !== location.origin) return;
        if (link.pathname === '/direct/inbox/') {
            rememberTabs(visibleTabs());
        }
        if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || !refreshableTabs.has(link.pathname)) return;
        if (link.pathname === '/' && !link.search && page.settings.following_home &&
            visibleTabs().some(tab => tab.link === link)) {
            const choice = followingLink();
            if (choice) following = choice.href;
            if (following && following !== location.href) {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (choice) choice.click();
                else location.assign(following);
                return;
            }
            if (following === location.href) return;
        }
        if (currentTab() !== link.pathname || !visibleTabs().some(tab => tab.link === link)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (refreshing) return;
        refreshing = true;
        transition++;
        history.scrollRestoration = 'manual';
        if (location.pathname === link.pathname) location.reload();
        else location.replace(link.href);
    }, capture);

    function historyEntry(matches, earlierOnly = false) {
        const nav = window.navigation;
        const index = nav?.currentEntry?.index;
        if (index == null) return null;
        const entries = nav.entries();
        function usable(entry) {
            if (!entry.sameDocument || !entry.url) return false;
            const url = new URL(entry.url);
            return url.origin === location.origin && matches(url.pathname);
        }
        return entries.slice(0, index).reverse().find(usable) ||
            (!earlierOnly && entries.slice(index + 1).find(usable)) || null;
    }

    function traverse(entry) {
        const {committed, finished} = navigation.traverseTo(entry.key);
        finished.catch(() => {});
        return committed;
    }

    async function openHiddenTab(destination) {
        const token = ++transition;
        const start = location.pathname;
        const current = currentTab();
        const previous = historyEntry(path => tabPath(path) === destination);
        const landing = previous || historyEntry(path => {
            const tab = tabPath(path);
            return tab !== current && tab !== '/direct/inbox/' && tab !== '/reels/' && tabOrder.includes(tab);
        }, true);
        if (landing) {
            let landed = false;
            try {
                await traverse(landing);
                landed = navigation.currentEntry?.key === landing.key;
            } catch {
                // The user or the page may have started another navigation.
            }
            if (token !== transition || (landed && previous)) return;
            if (landed) {
                for (const delay of [0, 80, 160, 320, 500]) {
                    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                    if (token !== transition || navigation.currentEntry?.key !== landing.key) return;
                    const link = visibleTabs().find(({link}) => link.pathname === destination)?.link;
                    if (link) {
                        link.click();
                        return;
                    }
                }
            } else if (location.pathname !== start) {
                return;
            }
        }
        if (token === transition && !page.isHiddenTab?.(destination)) location.assign(destination);
    }

    function back() {
        transition++;
        if (backing) return 'handled';
        if (Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"],[role="menu"]'))
            .some(node => node.getClientRects().length && !node.closest('[aria-hidden="true"],[inert]'))) return 'web';
        const path = location.pathname;
        const tab = currentTab();
        if (tab === '/') return 'exit';
        if (!knownTabs.has(tab) && !path.startsWith('/direct/t/') && !profilePath.test(tab)) return 'web';
        if (!knownTabs.has(tab) && !path.startsWith('/direct/t/')) {
            rememberTabs(visibleTabs());
            if (!tabOrder.includes(tab)) return 'web';
        }
        const destination = path.startsWith('/direct/t/') ? '/direct/inbox/' : '/';
        const entry = historyEntry(previous => tabPath(previous) === destination, true);
        if (!entry) return 'web';
        backing = true;
        traverse(entry).catch(() => {}).finally(() => { backing = false; });
        return 'handled';
    }

    function hasHorizontalContent(target) {
        if (target.closest('[aria-roledescription="carousel"],[aria-label="Carousel" i]')) return true;
        for (let element = target; element && element !== document.body; element = element.parentElement) {
            // The vertical Reel viewport can report incidental horizontal overflow.
            if (element.hasAttribute('data-ig-browser-reel-scrollport')) break;
            if (element.matches('ul,ol,[role="list"]') && element.children.length > 1 &&
                element.querySelector('img,video')) {
                const first = element.children[0].getBoundingClientRect();
                const second = element.children[1].getBoundingClientRect();
                if (Math.abs(first.left - second.left) > 12 && Math.abs(first.top - second.top) < 24) return true;
            }
            if (element.scrollWidth > element.clientWidth + 12 &&
                ['auto', 'scroll'].includes(getComputedStyle(element).overflowX)) return true;
        }
        return false;
    }

    function onStart(event) {
        gesture = undefined;
        if (!event.isTrusted || page.reelView?.active || event.touches.length !== 1 || !(event.target instanceof Element)) return;
        transition++;
        const path = currentTab();
        if ((!knownTabs.has(path) && !profilePath.test(path)) || event.target.closest(excluded)) return;
        const touch = event.touches[0];
        if (touch.clientX < 24 || touch.clientX > innerWidth - 24) return;
        gesture = {touch, at: event.timeStamp, target: event.target, path};
    }

    function onEnd(event) {
        const start = gesture;
        gesture = undefined;
        const current = currentTab();
        if (!event.isTrusted || event.defaultPrevented || page.reelView?.active || !start || event.touches.length || start.path !== current ||
            event.timeStamp - start.at > 650) return;
        const touch = Array.from(event.changedTouches).find(point => point.identifier === start.touch.identifier);
        if (!touch) return;
        const dx = touch.clientX - start.touch.clientX;
        const dy = touch.clientY - start.touch.clientY;
        if (Math.abs(dx) < 76 || Math.abs(dx) < Math.abs(dy) * 1.75) return;
        const target = start.target.isConnected ? start.target :
            current === '/reels/' ? document.elementFromPoint(start.touch.clientX, start.touch.clientY) : null;
        if (!target || target.closest(excluded) || hasHorizontalContent(target)) return;
        const tabs = visibleTabs();
        rememberTabs(tabs);
        const destinations = tabOrder.filter(path => path === current || !page.isHiddenTab?.(path));
        const index = destinations.indexOf(current);
        if (index < 0) return;
        const destination = destinations[index + (dx < 0 ? 1 : -1)];
        if (!destination) return;
        const next = tabs.find(({link}) => link.pathname === destination)?.link;
        // Prefer a real history traversal over a synthetic click: Instagram's player gate
        // stays closed (paused, then muted resets) after synthetic-click arrivals on
        // Reels, while traversed arrivals autoplay exactly like a fresh load. A first
        // visit has no entry to traverse, so Reels loads for real instead of by click.
        const previous = historyEntry(path => tabPath(path) === destination);
        if (previous) {
            transition++;
            traverse(previous).catch(() => {});
        } else if (destination === '/reels/' && next) {
            location.assign(next.href);
        } else if (next) {
            next.click();
        } else if (current === '/reels/' || current === '/direct/inbox/') {
            event.stopImmediatePropagation();
            void openHiddenTab(destination);
        }
    }

    function setSwipes(enabled) {
        if (!!swipeListeners === enabled) return;
        transition++;
        gesture = undefined;
        swipeListeners?.abort();
        swipeListeners = undefined;
        if (!enabled) return;
        swipeListeners = new AbortController();
        const options = {capture: true, passive: true, signal: swipeListeners.signal};
        document.addEventListener('touchstart', onStart, options);
        window.addEventListener('touchend', onEnd, options);
        document.addEventListener('touchcancel', () => { gesture = undefined; }, options);
    }

    // One shared touch tracker for the two native-style gestures that must work regardless
    // of the swipe-between-tabs setting: long-press Home opens Settings, and double-tap
    // likes media. Movement, lifting early, or a second finger cancel both candidates, so
    // scrolling, carousels, the long-hold immersive mode, and player controls keep theirs.
    function consumedPressAt(x, y) {
        return !!consumedPress && consumedPress.href === location.href &&
            performance.now() < consumedPress.until && Math.hypot(x - consumedPress.x, y - consumedPress.y) < 30;
    }

    function cancelPress() {
        clearTimeout(pressTimer);
        pressTimer = undefined;
        pressInfo = undefined;
    }

    function showHeart(x, y) {
        if (!heartStyle?.isConnected) {
            heartStyle = document.createElement('style');
            heartStyle.textContent = `
                [data-ig-browser-like-heart] {
                    position:fixed; z-index:2147483000; width:84px; height:84px; pointer-events:none;
                    color:#fff; filter:drop-shadow(0 2px 10px #000a);
                    animation:igBrowserLikeHeart .45s ease-out forwards;
                }
                [data-ig-browser-like-heart] svg { width:100%; height:100%; display:block; }
                @keyframes igBrowserLikeHeart {
                    0% { transform:translate(-50%,-50%) scale(.3); opacity:0; }
                    35% { transform:translate(-50%,-50%) scale(1.15); opacity:1; }
                    70% { transform:translate(-50%,-50%) scale(1); opacity:1; }
                    100% { transform:translate(-50%,-50%) scale(1.05); opacity:0; }
                }`;
            (document.head || document.documentElement).append(heartStyle);
        }
        heartEl?.remove();
        heartEl = document.createElement('div');
        heartEl.setAttribute('data-ig-browser-like-heart', '');
        heartEl.setAttribute('aria-hidden', 'true');
        heartEl.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
            '<path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
        heartEl.style.left = x + 'px';
        heartEl.style.top = y + 'px';
        const node = heartEl;
        node.addEventListener('animationend', () => { if (heartEl === node) heartEl.remove(); }, {once: true});
        setTimeout(() => { if (heartEl === node) node.remove(); }, 650);
        document.body?.append(node);
    }

    function likeIsOn(button) {
        const label = (button.getAttribute('aria-label') || button.getAttribute('title') ||
            button.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
        return /^unlike\b/i.test(label) || button.getAttribute('aria-pressed') === 'true' ||
            button.querySelector('[aria-pressed="true"]') !== null;
    }

    function handleDoubleTapLike(target, x, y, event) {
        if (!target?.isConnected || page.settings.no_double_like || page.settings.suspended ||
            page.reelView?.active) return false;
        if (/^\/direct\/t\//.test(location.pathname) || /^\/stories\//.test(location.pathname)) return false;
        if (target.closest(excluded)) return false;
        const media = document.elementsFromPoint(x, y).find(node =>
            (node instanceof HTMLVideoElement || node instanceof HTMLImageElement) && node.getClientRects().length);
        if (!media) return false;
        const box = media.getBoundingClientRect();
        if (box.width < 110 || box.height < 110) return false;
        const scope = media.closest('article,[role="article"]') ||
            window.__igBrowserReelLayout?.cardFor(media) ||
            media.closest('[role="dialog"],[aria-modal="true"]') || media.parentElement;
        if (!scope) return false;
        const labelOf = node => (node.getAttribute('aria-label') || node.getAttribute('title') ||
            node.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
        // Instagram labels the icon SVG, not the clickable element: resolve each match to
        // its button ancestor (clicking the SVG itself does nothing) and dedupe.
        const likes = [...new Set([...scope.querySelectorAll('[aria-label="Like" i],[aria-label="Unlike" i]')]
            .map(node => node.closest('button,[role="button"]') || node))]
            .filter(node => node.getClientRects().length && !node.closest('[data-ig-browser-player],[role="menu"]'));
        if (likes.length !== 1) return false;
        const button = likes[0];
        const liked = likeIsOn(button);
        // Do not consume the tap: Instagram's first tap already toggled pause/chrome, and
        // this tap's click toggles both straight back. Blocking it left the Reel paused
        // in a hidden-chrome state until the next manual tap. If Instagram's own
        // double-tap path toggles the Like back off, the click repair below re-applies it.
        if (!liked) button.click();
        pendingLikeRepair = {button, x, y, at: performance.now()};
        showHeart(x, y);
        return true;
    }

    function onPressStart(event) {
        cancelPress();
        tapStart = undefined;
        if (!event.isTrusted || event.touches.length !== 1 || !(event.target instanceof Element)) return;
        const touch = event.touches[0];
        tapStart = {id: touch.identifier, x: touch.clientX, y: touch.clientY, at: event.timeStamp, target: event.target};
        const link = event.target.closest('a[href="/"]');
        const homeBox = link?.getBoundingClientRect();
        if (link && homeBox.width >= 24 && homeBox.height >= 24 && homeBox.top >= innerHeight - 150) {
            pressInfo = {id: touch.identifier, x: touch.clientX, y: touch.clientY};
            pressTimer = setTimeout(() => {
                if (!pressInfo || pressInfo.id !== touch.identifier || !link.isConnected) return;
                pressInfo = undefined;
                consumedPress = {x: touch.clientX, y: touch.clientY, until: performance.now() + 800, href: location.href};
                window.igBrowserSignals?.postMessage(JSON.stringify({
                    kind: 'open-settings', href: location.href, generation: page.generation
                }));
            }, 480);
        }
    }

    function onPressMove(event) {
        const touch = event.touches[0];
        if (!touch) return;
        if (pressInfo && touch.identifier === pressInfo.id &&
            Math.hypot(touch.clientX - pressInfo.x, touch.clientY - pressInfo.y) > 12) cancelPress();
        if (tapStart && touch.identifier === tapStart.id &&
            Math.hypot(touch.clientX - tapStart.x, touch.clientY - tapStart.y) > 14) tapStart = undefined;
    }

    function onPressEnd(event) {
        cancelPress();
        if (!event.isTrusted || page.settings.suspended || document.hidden || page.reelView?.active) {
            tapStart = undefined;
            return;
        }
        const start = tapStart;
        tapStart = undefined;
        if (!start) return;
        const touch = Array.from(event.changedTouches).find(point => point.identifier === start.id);
        if (!touch) return;
        if (event.timeStamp - start.at > 280 ||
            Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 14) {
            lastTap = undefined;
            return;
        }
        const now = performance.now();
        const x = touch.clientX, y = touch.clientY;
        const isDouble = lastTap && now - lastTap.at < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 44;
        lastTap = {x, y, at: now};
        if (!isDouble) return;
        lastTap = undefined;
        handleDoubleTapLike(start.target, x, y, event);
    }

    function onPressCancel() {
        cancelPress();
        tapStart = undefined;
    }

    const pressOptions = {capture: true, passive: true, signal: page.signal};
    document.addEventListener('touchstart', onPressStart, pressOptions);
    document.addEventListener('touchmove', onPressMove, pressOptions);
    window.addEventListener('touchend', onPressEnd, {capture: true, passive: false, signal: page.signal});
    window.addEventListener('touchcancel', onPressCancel, pressOptions);
    document.addEventListener('contextmenu', event => {
        if (event.isTrusted && consumedPressAt(event.clientX, event.clientY)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, {capture: true, passive: false, signal: page.signal});

    page.onChange(settings => {
        setSwipes(!!settings.swipe_tabs);
        const choice = followingLink();
        if (choice) following = choice.href;
    });
    page.onStop(() => {
        setSwipes(false);
        cancelPress();
        tapStart = lastTap = consumedPress = pendingLikeRepair = undefined;
        heartEl?.remove();
        heartStyle?.remove();
        delete window.__igBrowserTabNavigation;
    });
    // A Reel stays a Reel wherever it is opened from: the Reels tab, a permalink, a post, or the
    // viewer a shared message opens over a conversation. The last case has no Reel URL at all,
    // so it is recognized from the mounted player: a large video inside a viewer dialog (or,
    // in a conversation, simply the large video on screen). Inline previews never qualify.
    const reelArea = node => {
        const box = node.getBoundingClientRect();
        return Math.max(0, Math.min(innerWidth, box.right) - Math.max(0, box.left)) *
            Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
    };
    const sharedReelVideo = () => {
        const thread = /^\/direct\/t\//.test(location.pathname);
        if (!thread && !document.querySelector('[role="dialog"],[aria-modal="true"]')) return null;
        const media = [...document.querySelectorAll('video')].filter(node =>
            node.getClientRects().length && !node.controls &&
            (thread || node.closest('[role="dialog"],[aria-modal="true"]')));
        if (!media.length) return null;
        const best = media.sort((one, two) => reelArea(two) - reelArea(one))[0];
        return reelArea(best) > innerWidth * innerHeight * .45 ? best : null;
    };

    window.__igBrowserTabNavigation = {
        back,
        // Native long-press is already opening Settings from the Home tab; tell the native
        // context-menu path so it does not compete with that gesture.
        pressOwned(x, y, width, height) {
            const px = x * innerWidth / width, py = y * innerHeight / height;
            if (consumedPressAt(px, py)) return true;
            return !!pressInfo && Math.hypot(px - pressInfo.x, py - pressInfo.y) < 30;
        },
        // The tab, a Reel permalink, or the viewer a shared Reel opens in a conversation.
        isReels: () => currentTab() === '/reels/' || reelPath.test(location.pathname) || !!sharedReelVideo(),
        isReelPager: () => /^\/reels(?:\/(?!audio(?:\/|$))[\w-]+)?\/?$/.test(location.pathname)
    };
})();
