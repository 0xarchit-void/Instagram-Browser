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
        if (next) {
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

    page.onChange(settings => {
        setSwipes(!!settings.swipe_tabs);
        const choice = followingLink();
        if (choice) following = choice.href;
    });
    page.onStop(() => {
        setSwipes(false);
        delete window.__igBrowserTabNavigation;
    });
    // A Reel stays a Reel wherever it is opened from: the Reels tab, a permalink, a post, or the
    // viewer a shared message opens inside a conversation.
    const reelArea = node => {
        const box = node.getBoundingClientRect();
        return Math.max(0, Math.min(innerWidth, box.right) - Math.max(0, box.left)) *
            Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
    };
    const sharedReelVideo = () => {
        if (!/^\/direct\/t\//.test(location.pathname)) return null;
        const media = [...document.querySelectorAll('video')].filter(node => node.getClientRects().length && !node.controls);
        if (!media.length) return null;
        const best = media.sort((one, two) => reelArea(two) - reelArea(one))[0];
        return reelArea(best) > innerWidth * innerHeight * .45 ? best : null;
    };

    window.__igBrowserTabNavigation = {
        back,
        // The tab, a Reel permalink, or the viewer a shared Reel opens in a conversation.
        isReels: () => currentTab() === '/reels/' || reelPath.test(location.pathname) || !!sharedReelVideo(),
        isReelPager: () => /^\/reels(?:\/(?!audio(?:\/|$))[\w-]+)?\/?$/.test(location.pathname)
    };
})();
