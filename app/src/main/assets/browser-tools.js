(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.tools) return;

    const editor = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const overlays = '[role="dialog"],[role="menu"],[aria-modal="true"]';
    const interactive = 'button,a,[role="button"],[role="slider"],video,audio';
    const live = element => element instanceof Element && element.isConnected &&
        !element.closest('[hidden],[inert],[aria-hidden="true"]') && element.getClientRects().length > 0;
    const modal = () => Array.from(document.querySelectorAll(overlays)).slice(0, 12).some(live);
    const point = (x, y, width, height) => {
        const viewport = visualViewport;
        return document.elementFromPoint(x / width * (viewport?.width || innerWidth) + (viewport?.offsetLeft || 0),
            y / height * (viewport?.height || innerHeight) + (viewport?.offsetTop || 0));
    };
    const root = () => document.querySelector('main,[role="main"]');

    function canRefresh(x, y, width, height) {
        const focus = document.activeElement;
        const viewport = visualViewport;
        if (!page.settings.pull_refresh || page.settings.suspended || document.hidden || !document.scrollingElement ||
            Math.abs((viewport?.scale || 1) - 1) > .02 || viewport?.offsetTop > 1 ||
            document.scrollingElement.scrollTop > 1 || focus?.closest(editor) || modal() ||
            (window.getSelection()?.type === 'Range')) return false;
        const el = point(x, y, width, height);
        const main = root();
        if (!main?.contains(el) || el.closest(editor + ',' + interactive + ',[role="tablist"],[aria-roledescription="carousel" i]')) {
            return false;
        }
        const article = el.closest('article,[role="article"]');
        if (article?.querySelector('li video,li img,[role="listitem"] img,[aria-roledescription="slide" i]')) return false;
        let node = el;
        for (let count = 0; node && count < 24; count++, node = node.parentElement) {
            if (node === document.scrollingElement) return true;
            if (node === document.body && (node.scrollTop > 1 || node.scrollLeft > 1)) return false;
            const style = getComputedStyle(node);
            if ((/auto|scroll|overlay/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 2) ||
                (/auto|scroll|overlay/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2) ||
                style.touchAction === 'none' || style.scrollSnapType !== 'none') return false;
        }
        return false;
    }

    const postLink = link => link.origin === location.origin &&
        /^\/(?:[a-z0-9._]{1,30}\/)?(?:p|reel|tv)\/[a-z0-9_-]{5,32}\/?$/i.test(link.pathname);
    function visiblePermalink() {
        if (modal() || /^\/(?:direct|accounts|challenge|stories)(?:\/|$)/.test(location.pathname)) return null;
        let item = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('article,[role="article"]');
        if (!item && /^\/reels\/?$/.test(location.pathname)) {
            const pager = window.__igBrowserReelLayout?.scrollport;
            item = Array.from(pager?.children || []).slice(0, 20).find(node => {
                const bounds = node.getBoundingClientRect();
                return bounds.top < innerHeight / 2 && bounds.bottom > innerHeight / 2;
            });
        }
        if (!item) return null;
        const links = [...new Set(Array.from(item.querySelectorAll('a[href]')).slice(0, 32)
            .filter(postLink).map(link => link.href))];
        return links.length === 1 ? links[0] : null;
    }

    function selectionText() {
        const selection = window.getSelection();
        if (!selection || selection.type !== 'Range' || selection.rangeCount !== 1) return '';
        const range = selection.getRangeAt(0);
        const start = range.startContainer.parentElement;
        const end = range.endContainer.parentElement;
        const scope = start?.closest('article,[role="article"],[role="row"],[role="listitem"],[role="group"]');
        if (!scope || !scope.contains(end) || start.closest(editor) || end.closest(editor) ||
            !live(scope) || start.closest('[aria-hidden="true"]') || end.closest('[aria-hidden="true"]')) return '';
        const bounds = range.getBoundingClientRect();
        return bounds.height > 0 && bounds.bottom > 0 && bounds.top < innerHeight
            ? selection.toString().trim().slice(0, 8000) : '';
    }

    let shortcuts;
    function keydown(event) {
        if (!event.isTrusted || event.repeat || event.isComposing || !event.ctrlKey || event.altKey || event.metaKey ||
            page.settings.suspended || modal() || event.target?.closest?.(editor) || document.activeElement?.closest(editor)) return;
        const key = event.key.toLowerCase();
        let action;
        if (!event.shiftKey && key === 'f') action = 'find';
        if (event.shiftKey && key === 's' && page.settings.shortcut_save) action = 'save';
        if (event.shiftKey && key === 'p' && page.settings.shortcut_play) action = 'play';
        if (page.settings.shortcut_zoom && ['+', '=', 'add'].includes(key)) action = 'zoom-in';
        if (page.settings.shortcut_zoom && ['-', 'subtract'].includes(key)) action = 'zoom-out';
        if (!action || event.defaultPrevented ||
            (action === 'play' && !page.player?.toggle())) return;
        event.preventDefault();
        if (action !== 'play' && page.generation !== undefined) {
            window.igBrowserSignals?.postMessage(JSON.stringify({
                kind: 'shortcut', action, href: location.href, generation: page.generation
            }));
        }
    }

    page.onChange(settings => {
        if (settings.page_signals && !shortcuts) {
            shortcuts = new AbortController();
            document.addEventListener('keydown', keydown, {signal: shortcuts.signal});
        } else if (!settings.page_signals && shortcuts) {
            shortcuts.abort();
            shortcuts = undefined;
        }
    });
    page.onStop(() => shortcuts?.abort());
    page.tools = {
        canRefresh,
        allowsShortcut() {
            return !page.settings.suspended && !document.hidden && !modal() &&
                !document.activeElement?.closest(editor) && window.getSelection()?.type !== 'Range';
        },
        visiblePermalink,
        selectionText,
        anchorAt(x, y, width, height) {
            const anchor = point(x, y, width, height)?.closest('a[href]');
            return anchor?.href || null;
        },
        scrollToTop() {
            if (modal() || /^\/(?:reels?|stories|direct)(?:\/|$)/.test(location.pathname)) return false;
            const main = root();
            if (main && main.scrollTop > 1 && /auto|scroll/.test(getComputedStyle(main).overflowY)) main.scrollTop = 0;
            else window.scrollTo({top: 0, behavior: 'instant'});
            return true;
        }
    };
})();
