(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.details) return;

    const mainRegion = 'main,[role="main"]';
    const profilePaths = new Set(['', 'reels', 'tagged', 'reposts']);
    const reservedProfiles = new Set(['about', 'accounts', 'challenge', 'checkpoint', 'direct', 'explore', 'legal',
        'oauth', 'privacy', 'p', 'reel', 'reels', 'settings', 'stories', 'tv', 'web']);
    const storyRoute = /^\/stories\/(?:highlights|[a-z0-9._]{1,30})\/\d+\/?$/i;
    const postPath = /^\/(?:[a-z0-9._]{1,30}\/)?(?:p|reel|tv)\/[a-z0-9_-]{5,32}\/?$/i;
    const modal = '[role="dialog"],[aria-modal="true"],[role="menu"]';
    const pagerSlide = 'li,[role="listitem"],[aria-roledescription="slide" i]';
    const inserted = new Map();
    let grid;
    let gridRows = [];
    let styles;
    let observer;
    let observed;
    let frame;
    let carousel;
    let dragging;
    let config = {};
    let href = location.href;
    let format;
    let formatMode;

    function onScreen(node) {
        if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth &&
            rect.top < innerHeight && rect.bottom > 0 && getComputedStyle(node).visibility === 'visible';
    }

    function profile() {
        const parts = location.pathname.split('/').filter(Boolean);
        const first = parts[0]?.toLowerCase();
        return parts.length <= 2 && /^[a-z0-9._]{1,30}$/.test(first || '') &&
            !reservedProfiles.has(first) && profilePaths.has(parts[1] || '') ? first : '';
    }

    function exact(date, mode) {
        if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(date || '')) return '';
        const value = new Date(date.length === 10 ? date + 'T12:00:00' : date);
        if (!Number.isFinite(value.getTime())) return '';
        const dateOnly = mode === 'date' || date.length === 10;
        const style = dateOnly ? 'date' : mode;
        if (style !== formatMode) {
            const settings = dateOnly ? {dateStyle: 'medium'} :
                {dateStyle: 'medium', timeStyle: 'short', hourCycle: mode === '12' ? 'h12' : 'h23'};
            const locale = document.documentElement.lang || navigator.language;
            try { format = new Intl.DateTimeFormat(locale, settings); }
            catch { format = new Intl.DateTimeFormat(undefined, settings); }
            formatMode = style;
        }
        return format.format(value);
    }

    function addDates(main) {
        const mode = config.date_format;
        const seen = new Set();
        if (mode && mode !== 'site' && !/^\/(?:direct|accounts|stories|challenge)(?:\/|$)/.test(location.pathname)) {
            const selector = 'article time[datetime],[role="article"] time[datetime],a[href*="/p/"] time[datetime],a[href*="/reel/"] time[datetime]';
            for (const time of Array.from(main.querySelectorAll(selector)).slice(0, 64)) {
                const text = exact(time.dateTime, mode);
                if (!text || time.closest('[hidden],[aria-hidden="true"]')) continue;
                seen.add(time);
                let label = inserted.get(time);
                if (!label?.isConnected) {
                    label = document.createElement('span');
                    label.dataset.igBrowserDate = '';
                    label.style.cssText = 'font-size:.9em;overflow-wrap:anywhere';
                    time.after(label);
                    inserted.set(time, label);
                }
                if (label.textContent !== ' · ' + text) label.textContent = ' · ' + text;
            }
        }
        for (const [time, label] of inserted) {
            if (seen.has(time)) continue;
            label.remove();
            inserted.delete(time);
        }
    }

    function clearGrid() {
        grid?.removeAttribute('data-ig-browser-grid');
        for (const row of gridRows) row.removeAttribute('data-ig-browser-row');
        grid = undefined;
        gridRows = [];
        styles?.remove();
        styles = undefined;
    }

    function gridScope(main) {
        const isTile = cell => {
            const link = cell.matches('a[href]') ? cell : cell.querySelector('a[href]');
            return link && link.origin === location.origin && postPath.test(link.pathname) &&
                !!cell.querySelector('img,video');
        };
        const rowPattern = 'ul,[role="row"],._ac7v';
        for (const row of Array.from(main.querySelectorAll(rowPattern)).slice(0, 48)) {
            const parent = row.parentElement;
            if (!parent || parent === main || row.children.length !== 3 ||
                !Array.from(row.children).every(isTile) || row.closest(modal)) continue;
            const type = getComputedStyle(parent);
            if (type.position === 'absolute' || type.transform !== 'none' || parent.children.length > 70) continue;
            const rows = Array.from(parent.children).filter(el =>
                el.hasAttribute('data-ig-browser-row') || el.getClientRects().length > 0);
            if (!rows.length || rows.some(node => !node.matches(rowPattern) || node.children.length < 1 ||
                node.children.length > 3 || !Array.from(node.children).every(isTile) ||
                getComputedStyle(node).position === 'absolute' || getComputedStyle(node).transform !== 'none')) continue;
            return {parent, rows};
        }
        return null;
    }

    function syncGrid(main) {
        const choice = config.profile_grid;
        const scope = profile() && (choice === 'large' || choice === 'compact') ? gridScope(main) : null;
        if (scope?.parent === grid && grid && grid.getAttribute('data-ig-browser-grid') === choice &&
            scope.rows.length === gridRows.length && scope.rows.every((row, index) => row === gridRows[index])) return;
        if (grid) clearGrid();
        if (!scope) return;
        grid = scope.parent;
        gridRows = scope.rows;
        styles = document.createElement('style');
        styles.textContent = [
            '[data-ig-browser-grid]{display:grid!important;gap:4px!important;align-items:start}',
            '[data-ig-browser-grid="large"]{grid-template-columns:repeat(2,minmax(0,1fr))!important}',
            '[data-ig-browser-grid="compact"]{grid-template-columns:repeat(4,minmax(0,1fr))!important}',
            '[data-ig-browser-grid]>[data-ig-browser-row]{display:contents!important}',
            '[data-ig-browser-row]>*{width:auto!important;min-width:0!important;max-width:none!important;margin:0!important}'
        ].join('\n');
        document.head.append(styles);
        grid.setAttribute('data-ig-browser-grid', choice);
        for (const row of gridRows) row.setAttribute('data-ig-browser-row', '');
    }

    function visibleCard(main) {
        const hit = document.elementsFromPoint(innerWidth / 2, innerHeight / 2);
        const top = hit[0];
        if (!top || top.closest(modal)) return null;
        return hit.map(node => node.closest('article,[role="article"]')).find(card => main.contains(card)) ||
            (postPath.test(location.pathname) && main.querySelectorAll('article,[role="article"]').length === 1
                ? main.querySelector('article,[role="article"]') : null);
    }

    function storyDetails(main) {
        const hero = document.elementsFromPoint(innerWidth / 2, innerHeight / 2).find(node =>
            node.matches('img,video') && main.contains(node) && onScreen(node) &&
            node.getBoundingClientRect().height > innerHeight / 3);
        if (!hero) return [];
        const item = hero.closest('[aria-current="step"],[aria-roledescription="slide" i],[role="listitem"]');
        const scope = item || main;
        if (!item) {
            const other = Array.from(scope.querySelectorAll('img,video')).slice(0, 18).some(node =>
                node !== hero && onScreen(node) && node.getBoundingClientRect().height > innerHeight / 3 &&
                !(hero.matches('video') && node.src === hero.poster));
            if (other) return [];
        }
        const information = new Set();
        for (const node of Array.from(scope.querySelectorAll('a[href],[aria-label*="sticker" i]')).slice(0, 45)) {
            if (!onScreen(node) || node.closest('header,nav,footer')) continue;
            const text = (node.textContent.trim() || node.getAttribute('aria-label') || '').trim().slice(0, 120);
            if (!text) continue;
            if (node.matches('a[href]')) {
                let url;
                try { url = new URL(node.href); } catch { continue; }
                if (url.origin === location.origin &&
                    (postPath.test(url.pathname) || /^\/(?:explore\/locations|reels\/audio)\//.test(url.pathname) ||
                    /^@[a-z0-9._]{1,30}$/i.test(text))) information.add(text);
                else if (url.protocol === 'https:' && !url.username && !url.password &&
                    (/link/i.test(node.getAttribute('aria-label') || '') || url.hostname === 'l.instagram.com')) {
                    information.add(text);
                }
            } else if (node.getAttribute('aria-label')) information.add(text);
        }
        return [...information].slice(0, 10);
    }

    function relationship(main) {
        const header = main.querySelector('header');
        if (!header || !profile()) return '';
        const labels = Array.from(header.querySelectorAll('[aria-label],[role="status"],span')).slice(0, 70);
        return labels.some(node => onScreen(node) && (node.getAttribute('aria-label') === 'Follows you' ||
            node.childElementCount === 0 && node.textContent.trim() === 'Follows you')) ? 'Follows you' : '';
    }

    function audioCredit(card) {
        const links = Array.from(card?.querySelectorAll('a[href*="/reels/audio/"]') || []).slice(0, 8)
            .filter(link => link.origin === location.origin && /^\/reels\/audio\/\d+\/?$/i.test(link.pathname) && onScreen(link));
        return links.length === 1 ? (links[0].textContent.trim() || links[0].getAttribute('aria-label') || '').slice(0, 120) : '';
    }

    function inspect() {
        const main = document.querySelector(mainRegion);
        if (!main || /^\/(?:direct|accounts|challenge|checkpoint)(?:\/|$)/.test(location.pathname)) return [];
        if (storyRoute.test(location.pathname)) return storyDetails(main);
        const card = visibleCard(main);
        const time = card?.querySelector('time[datetime]') || (profile() ? document.elementFromPoint(innerWidth / 2, innerHeight / 2)
            ?.closest('a[href]')?.querySelector('time[datetime]') : null);
        const date = time && onScreen(time) ? exact(time.dateTime, config.date_format === 'site' ? '24' : config.date_format) : '';
        let credit = audioCredit(card);
        if (!credit && card) {
            const audio = window.__igBrowserDownloadMenu?.photoMusic(card);
            credit = [audio?.title, audio?.artist].filter(Boolean).join(' · ');
        }
        return [date, relationship(main), credit].filter(Boolean);
    }

    function releaseDrag(commit, event) {
        const drag = dragging;
        dragging = undefined;
        if (!drag || !drag.active) return;
        if (drag.port.hasPointerCapture?.(drag.id)) drag.port.releasePointerCapture(drag.id);
        const distance = event?.clientX - drag.x;
        const step = distance < 0 ? 1 : -1;
        const next = commit && Math.abs(distance) >= 34 ? drag.list.children[drag.index + step] : null;
        if (next?.matches(pagerSlide) && next.getBoundingClientRect().width >= 100) {
            const rect = drag.port.getBoundingClientRect();
            drag.port.scrollBy({left: next.getBoundingClientRect().left - rect.left, behavior: 'instant'});
        }
    }

    function attachCarousel() {
        if (carousel) return;
        carousel = new AbortController();
        const options = {capture: true, signal: carousel.signal};
        document.addEventListener('pointerdown', event => {
            const node = event.target;
            if (config.suspended || !event.isTrusted || !event.isPrimary || event.pointerType === 'touch' || event.button !== 0 ||
                !(node instanceof Element) || node.closest('a,button,input,[contenteditable],video,' + modal)) return;
            const article = node.closest('article,[role="article"]');
            const slide = node.closest(pagerSlide);
            const list = slide?.parentElement;
            if (!article || !list || list.children.length < 2 || list.children.length > 20 ||
                !Array.from(list.children).every(child => child.matches(pagerSlide) && child.querySelector('img,video'))) return;
            const port = [list, list.parentElement, list.parentElement?.parentElement].find(parent =>
                parent && article.contains(parent) && parent.scrollWidth > parent.clientWidth + 20 &&
                /scroll|auto/.test(getComputedStyle(parent).overflowX) &&
                /^[xX](?: |$)/.test(getComputedStyle(parent).scrollSnapType));
            if (!port || getComputedStyle(port).direction !== 'ltr') return;
            const bounds = port.getBoundingClientRect();
            const rect = slide.getBoundingClientRect();
            if (rect.left > bounds.left + 8 || rect.right < bounds.right - 8) return;
            dragging = {id: event.pointerId, x: event.clientX, y: event.clientY, port, list,
                index: Array.prototype.indexOf.call(list.children, slide)};
        }, options);
        document.addEventListener('pointermove', event => {
            const drag = dragging;
            if (!drag || drag.id !== event.pointerId || !drag.port.isConnected || config.suspended) return;
            if (!drag.active) {
                const horizontal = Math.abs(event.clientX - drag.x);
                const vertical = Math.abs(event.clientY - drag.y);
                if (vertical > 12 && vertical >= horizontal) { dragging = undefined; return; }
                if (horizontal < 14) return;
                drag.active = true;
                drag.port.setPointerCapture(event.pointerId);
            }
            event.preventDefault();
        }, options);
        document.addEventListener('dragstart', event => {
            if (dragging) event.preventDefault();
        }, options);
        window.addEventListener('pointerup', event => {
            if (dragging?.id === event.pointerId) releaseDrag(true, event);
        }, options);
        window.addEventListener('pointercancel', event => {
            if (dragging?.id === event.pointerId) releaseDrag(false, event);
        }, options);
    }

    function stopObservation() {
        observer?.disconnect();
        observer = observed = undefined;
        cancelAnimationFrame(frame);
        frame = undefined;
    }

    function render() {
        frame = undefined;
        if (config.suspended || document.hidden) return;
        const main = document.querySelector(mainRegion);
        if (main) {
            addDates(main);
            if (profile()) syncGrid(main);
        }
        const wanted = main || document.body;
        if (!wanted || wanted === observed) return;
        observer?.disconnect();
        observed = wanted;
        observer = new MutationObserver(records => {
            if (records.some(record => !record.target.closest?.('[data-ig-browser-date]'))) schedule();
        });
        observer.observe(wanted, {childList: true, subtree: true, attributes: true, attributeFilter: ['datetime']});
    }

    function schedule() {
        if (frame === undefined) frame = requestAnimationFrame(render);
    }

    function clear() {
        stopObservation();
        clearGrid();
        for (const label of inserted.values()) label.remove();
        inserted.clear();
        releaseDrag(false);
    }

    function sync(settings) {
        const previous = config;
        config = settings;
        if (href !== location.href) {
            clear();
            href = location.href;
        }
        if (config.carousel_drag && !config.suspended && !/^\/(?:direct|stories|reels|accounts)(?:\/|$)/.test(location.pathname)) attachCarousel();
        else {
            releaseDrag(false);
            carousel?.abort();
            carousel = undefined;
        }
        if ((settings.date_format && settings.date_format !== 'site' && !/^\/(?:accounts|direct|stories|challenge)(?:\/|$)/.test(location.pathname)) ||
            (profile() && settings.profile_grid && settings.profile_grid !== 'site')) {
            if (settings.suspended) stopObservation();
            else if (!observed || previous.date_format !== settings.date_format || previous.profile_grid !== settings.profile_grid) schedule();
        } else clear();
    }

    page.onChange(sync);
    page.onStop(() => {
        carousel?.abort();
        clear();
    });
    page.details = {
        inspect,
        suspend(value) { sync({...config, suspended: value}); },
        visibleCard,
        audioCredit
    };
})();
