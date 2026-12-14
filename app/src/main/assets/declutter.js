(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.isHiddenTab) return;

    const feedMark = 'data-ig-browser-feed-filtered';
    const hiddenMark = 'data-ig-browser-hidden';
    const article = 'article,[role="article"]';
    const dialog = '[role="dialog"],[aria-modal="true"],[role="menu"]';
    const markers = new Set(['sponsored', 'gesponsert', 'sponsorisé', 'patrocinado', 'patrocinada', 'sponsorizzato']);
    const navRules = [
        ['hide_tab_search', '/search', ['search']],
        ['hide_tab_explore', '/explore', ['explore']],
        ['hide_tab_reels', '/reels', ['reels']],
        ['hide_tab_messages', '/direct/inbox', ['messages', 'direct']],
        ['hide_tab_notifications', '/accounts/activity', ['notifications']],
        ['hide_tab_create', '/create', ['create', 'new post']],
        ['hide_tab_meta', null, ['threads', 'also from meta']]
    ];
    const knownSuggestions = new Set(['suggested for you', 'suggested accounts', 'suggested posts']);
    const muted = new Set();
    const collapsed = new Map();
    const hidden = new Set();
    const remembered = new Map();
    const dirty = new Set();
    let phrases = [];
    let scope;
    let state = {};
    let frame;
    let retry;
    let scrollRetry;
    let settingSignature;
    let route = '';
    let scanAll = false;

    const normal = value => value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() || '';
    const label = node => normal(node?.getAttribute('aria-label') || node?.getAttribute('title') ||
        node?.querySelector('svg[aria-label]')?.getAttribute('aria-label'));
    function parseMutes(text) {
        muted.clear();
        phrases = [];
        for (const value of (text || '').split(/[,\n]/).slice(0, 60)) {
            const term = normal(value);
            if (term.startsWith('@') && /^@[a-z0-9._]{1,30}$/.test(term)) muted.add(term.slice(1));
            else if (term && term.length <= 80 && !term.startsWith('@')) {
                const literal = term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
                phrases.push(new RegExp('(?:^|[^\\p{L}\\p{N}_])' + literal + '(?=$|[^\\p{L}\\p{N}_])', 'u'));
            }
        }
    }

    function postId(node) {
        const link = node.querySelector('a[href*="/p/"] time,a[href*="/reel/"] time')?.closest('a[href]');
        if (!link || link.origin !== location.origin) return '';
        return /\/(?:p|reel)\/([\w-]+)\/?$/.exec(link.pathname)?.[1] || '';
    }

    function reason(card) {
        const header = card.querySelector('header,[role="heading"]');
        const cardLabel = label(card);
        if (state.ads && (markers.has(cardLabel) || header && (
            markers.has(label(header)) || Array.from(header.querySelectorAll('a,span,[aria-label]')).slice(0, 40)
                .some(node => node.childElementCount <= 1 && (markers.has(label(node)) || markers.has(normal(node.textContent))))
        ))) return 'ad';
        if (state.declutter && state.suggestions && (knownSuggestions.has(cardLabel) ||
            knownSuggestions.has(normal(header?.textContent)))) return 'suggestion';
        if (!header || !state.declutter || (!muted.size && !phrases.length)) return '';
        const author = Array.from(header.querySelectorAll('a[href]')).slice(0, 8)
            .find(node => node.origin === location.origin && /^\/[a-z0-9._]{1,30}\/$/i.test(node.pathname));
        if (author && muted.has(author.pathname.slice(1, -1).toLowerCase())) return 'muted';
        const caption = card.querySelector('[data-testid="post-caption"],h1');
        const text = caption && normal(caption.textContent.slice(0, 2_000));
        if (text && phrases.some(phrase => phrase.test(text))) return 'muted';
        return '';
    }

    function show(card) {
        const result = collapsed.get(card);
        if (!result) return;
        card.removeAttribute(feedMark);
        if (!result.inert) card.inert = false;
        collapsed.delete(card);
    }

    function applyCard(card) {
        if (!card.isConnected || !scope.contains(card) || card.closest(dialog)) { show(card); return; }
        const id = postId(card);
        const previous = collapsed.get(card);
        const match = reason(card);
        if (previous && (id !== previous.id || match !== previous.reason)) show(card);
        if (!match || collapsed.has(card) || card.contains(document.activeElement)) return;
        const recent = id && remembered.get(id);
        if (!(recent?.reason === match && recent.until > performance.now()) && card.getBoundingClientRect().top < 0) return;
        collapsed.set(card, {inert: card.inert, id, reason: match});
        card.setAttribute(feedMark, '');
        card.inert = true;
        if (id) {
            remembered.delete(id);
            remembered.set(id, {reason: match, until: performance.now() + 90_000});
            if (remembered.size > 96) remembered.delete(remembered.keys().next().value);
        }
    }

    function navHidden(path) {
        return state.declutter && navRules.some(([key, href]) => state[key] && href === path.replace(/\/$/, ''));
    }

    function updateWidgets() {
        const next = new Set();
        const add = node => { if (node && !node.contains(document.activeElement) && !node.closest(dialog)) next.add(node); };
        if (state.declutter) {
            const home = location.pathname === '/';
            const inbox = /^\/direct\/inbox\/?$/.test(location.pathname);
            const profile = /^\/[a-z0-9._]{1,30}\/(?:reels\/|tagged\/)?$/i.test(location.pathname) && !!scope?.querySelector('header');
            if (state.suggestions && (home || profile)) {
                for (const node of scope?.querySelectorAll('aside[aria-label],section[aria-label],[role="region"][aria-label]') || []) {
                    if (knownSuggestions.has(label(node)) && !node.closest(article)) add(node);
                }
            }
            if (home && state.hide_sidebar) {
                for (const node of scope?.querySelectorAll('aside[aria-label],[role="complementary"][aria-label]') || []) {
                    if (knownSuggestions.has(label(node))) add(node);
                }
            }
            if (home && state.hide_footer) add(scope?.querySelector('footer,[role="contentinfo"]'));
            if (home && state.hide_stories) add(scope?.querySelector('[aria-label="Stories" i]:is(section,[role="region"],[role="list"])'));
            if (inbox && state.hide_notes) add(scope?.querySelector('[aria-label="Notes" i]:is(section,[role="region"],[role="list"])'));
            if (state.hide_recent_searches) {
                for (const section of document.querySelectorAll('[role="search"] [aria-label], main [aria-label="Recent searches" i]')) {
                    if (section.matches('section,[role="region"],[role="list"]') && ['recent', 'recent searches'].includes(label(section))) add(section);
                }
            }
            if (navRules.some(([key]) => state[key])) {
                for (const control of document.querySelectorAll('nav :is(a,button,[role="button"]),[role="navigation"] :is(a,button,[role="button"])')) {
                    const path = control.origin === location.origin ? control.pathname.replace(/\/$/, '') : null;
                    const name = label(control);
                    if (navRules.some(([key, href, names]) => state[key] && (href && path === href || names.includes(name)))) add(control);
                }
            }
        }
        for (const node of hidden) if (!next.has(node)) node.removeAttribute(hiddenMark);
        hidden.clear();
        for (const node of next) {
            if (!node.hasAttribute(hiddenMark)) node.setAttribute(hiddenMark, '');
            hidden.add(node);
        }
    }

    function collect(node) {
        if (!(node instanceof Element)) return;
        const card = node.closest(article);
        if (card) dirty.add(card);
        else {
            for (const item of Array.from(node.querySelectorAll(article)).slice(0, 48)) dirty.add(item);
        }
    }

    function flush() {
        frame = undefined;
        if (document.hidden) return;
        if (location.pathname === '/' && scope?.isConnected) {
            if (scanAll) collect(scope);
            for (const card of collapsed.keys()) if (!card.isConnected) show(card);
            for (const card of dirty) applyCard(card);
        }
        scanAll = false;
        dirty.clear();
        updateWidgets();
    }

    function schedule() {
        // While the Reels pager is moving, Instagram recycles cards under us and every
        // mutation batch would otherwise flush a full nav scan per frame — visible as
        // scroll jank. Defer to just after the pager settles; nothing here is urgent.
        const layout = window.__igBrowserReelLayout;
        if (layout?.scrollport && !layout.settled()) {
            clearTimeout(scrollRetry);
            scrollRetry = setTimeout(schedule, 260);
            return;
        }
        if (frame === undefined) frame = requestAnimationFrame(flush);
    }

    const changes = new MutationObserver(records => {
        if (location.pathname === '/') {
            for (const record of records) {
                const near = record.target instanceof Element ? record.target : record.target.parentElement;
                const card = near?.closest(article);
                if (card) dirty.add(card);
                else for (const node of record.addedNodes) collect(node);
            }
        }
        schedule();
    });

    function activate() {
        if (!page.active) return;
        const home = location.pathname === '/';
        const profile = /^\/[a-z0-9._]{1,30}\/(?:reels\/|tagged\/)?$/i.test(location.pathname);
        const inbox = /^\/direct\/inbox\/?$/.test(location.pathname);
        const searching = /^\/(?:explore|search)(?:\/|$)/.test(location.pathname);
        const active = home && state.ads || state.declutter && (
            home && (state.suggestions || state.hide_sidebar || state.hide_footer || state.hide_stories || muted.size || phrases.length) ||
            profile && state.suggestions || inbox && state.hide_notes ||
            searching && state.hide_recent_searches || navRules.some(([key]) => state[key])
        );
        const main = document.querySelector('main,[role="main"]');
        if (scope !== main) {
            changes.disconnect();
            for (const card of collapsed.keys()) show(card);
            scope = main;
        }
        if (!active) {
            changes.disconnect();
            updateWidgets();
            return;
        }
        if (scope) changes.observe(scope, {childList: true, subtree: true, attributes: true,
            attributeFilter: ['href', 'aria-label'], characterData: !!phrases.length});
        scanAll = true;
        schedule();
    }

    function update(settings) {
        const nextRoute = location.pathname + location.search;
        const {suspended, save_playback, page_signals, ...persistent} = settings;
        const signature = JSON.stringify(persistent);
        if (nextRoute === route && signature === settingSignature) return;
        const changedSettings = signature !== settingSignature;
        route = nextRoute;
        settingSignature = signature;
        state = settings;
        if (changedSettings) { parseMutes(settings.feed_mutes); remembered.clear(); }
        if (changedSettings || location.pathname !== '/') for (const card of collapsed.keys()) show(card);
        clearTimeout(retry);
        activate();
        retry = setTimeout(() => {
            activate();
            retry = setTimeout(activate, 1_200);
        }, 450);
    }

    page.onChange(update);
    page.isHiddenTab = navHidden;
    window.addEventListener('load', activate, {once: true, signal: page.signal});
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { scanAll = true; schedule(); }
    }, {signal: page.signal});
    page.onStop(() => {
        changes.disconnect();
        cancelAnimationFrame(frame);
        clearTimeout(retry);
        clearTimeout(scrollRetry);
        for (const card of collapsed.keys()) show(card);
        for (const node of hidden) node.removeAttribute(hiddenMark);
    });
})();
