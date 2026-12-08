(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.gestures) return;

    const threadPath = /^\/direct\/t\/[\w.%-]+\/?$/;
    const reelPath = /^\/(?:reels(?:\/(?!audio(?:\/|$))[\w-]+)?|(?:[\w.]+\/)?reel\/[\w-]+)\/?$/;
    const messageList = '[data-pagelet^="IGDMessagesList"],[data-pagelet^="IGDOpenMessageList"],' +
        '[data-scope="messages_table"],[aria-label^="Messages in conversation" i]';
    const messageRow = '[data-message-id],[role="group"][tabindex="-1"],[role="row"],[role="listitem"]';
    const editor = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const dialog = '[role="dialog"],[role="menu"],[aria-modal="true"]';
    const controls = 'button,[role="button"],[role="menuitem"]';
    const offLimits = editor + ',' + dialog + ',[role="slider"],[data-ig-browser-player],' +
        '[aria-roledescription="carousel" i],[aria-label="Carousel" i]';
    const replyLabel = /^reply(?: to (?:this )?message(?:\b.*)?)?$/i;
    const messageMenuLabel = /^(?:see more options|more options|message options)(?:\b.*)?$/i;
    const reelMenuLabel = /^(?:more|more options|reel options|post options|options)$/i;
    let listeners;
    let route;
    let gesture;
    let request;
    let consumed;
    let suspended = false;

    const label = node => (node.getAttribute('aria-label') || node.getAttribute('title') ||
        node.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
    const selectionActive = () => window.getSelection()?.type === 'Range';
    const isThread = () => !!page.settings.message_gestures && threadPath.test(location.pathname);
    const isReel = () => !!page.settings.reel_hold_menu && reelPath.test(location.pathname);
    const available = () => !suspended && !document.hidden && page.active && route === location.href;
    const pointIn = (node, x, y) => {
        const bounds = node.getBoundingClientRect();
        return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    };

    function visible(node) {
        if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
        const bounds = node.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.top < innerHeight &&
            getComputedStyle(node).visibility === 'visible';
    }

    function officialControl(container, name) {
        const matches = Array.from(container.querySelectorAll(controls)).filter(node => visible(node) &&
            !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
            (name.test(label(node)) || name === replyLabel && /^reply$/i.test(node.textContent.trim())));
        return matches.length === 1 ? matches[0] : null;
    }

    function claimReelHold(x, width = innerWidth) {
        return isReel() && (!page.settings.fast_hold || x < width * .29 || x > width * .71);
    }

    function sharedReel(element) {
        const link = element.closest('a[href]');
        if (link) {
            return link.origin === location.origin &&
                /^\/(?:[\w.]+\/)?reels?\/(?!audio(?:\/|$))[\w-]+\/?$/.test(link.pathname) ? link : null;
        }
        const card = element.closest('[role="link"],[role="button"],button');
        return card && /^(?:(?:open|view|watch) (?:this )?)?reel\b/i.test(label(card)) ? card : null;
    }

    function messageSurface(element, x, y) {
        const list = element.closest(messageList);
        const reel = sharedReel(element);
        if (!reel && element.closest('a[href]')) return null;
        const row = element.closest(messageRow);
        if (!row || row === list || list && !list.contains(row) || row.querySelector(editor)) return null;
        const bubble = element.closest('[role="presentation"]');
        // Some mobile threads omit both a main landmark and a labelled message list.
        if (!list && !element.closest('main,[role="main"]') &&
            !row.matches('[data-message-id],[role="group"][tabindex="-1"]')) return null;
        if (!list && !Array.from(document.querySelectorAll('[data-pagelet^="IGDComposer"],[role="textbox"],[contenteditable="true"]'))
            .some(visible)) return null;
        const content = reel || (bubble && row.contains(bubble) ? bubble :
            (list || row.hasAttribute('data-message-id')) && element !== row ? element : null);
        if (!content || !row.contains(content) || !visible(content) || !pointIn(content, x, y)) return null;
        const action = element.closest(controls);
        if (action && !reel &&
            (label(action) || action.closest('audio,video'))) return null;
        return {row, content, key: messageKey(row, content)};
    }

    function messageKey(row, content) {
        const id = row.getAttribute('data-message-id');
        if (id) return id;
        const link = content.closest('a[href]') || content.querySelector('a[href]');
        return (link?.getAttribute('href') || '') + '\n' + content.textContent.slice(0, 512);
    }

    function reelSurface(element, x, y) {
        const link = element.closest('a,button,input,[role="slider"]');
        const action = element.closest('[role="button"]');
        if (link || action && !/^(?:play|pause|play video|pause video)?$/i.test(label(action))) return null;
        const video = document.elementsFromPoint(x, y).find(node => node instanceof HTMLVideoElement);
        if (!visible(video) || video.controls) return null;
        const layout = window.__igBrowserReelLayout;
        const card = layout?.cardFor(video);
        if (card) {
            if (!layout.isCurrent(card) || card.hasAttribute('data-ig-browser-sponsored-reel')) return null;
            const more = officialControl(card, reelMenuLabel);
            return more ? {video, more, card, source: video.currentSrc} : null;
        }
        if (/^\/reels(?:\/|$)/.test(location.pathname)) return null;
        for (let node = video.parentElement, depth = 0; node && depth < 12 && node !== document.body;
            node = node.parentElement, depth++) {
            if (node.querySelectorAll('video').length !== 1) break;
            const more = officialControl(node, reelMenuLabel);
            if (more) return {video, more, card: node, source: video.currentSrc};
        }
        return null;
    }

    function cancelGesture() {
        clearTimeout(gesture?.hold);
        gesture = undefined;
    }

    function cancelRequest() {
        clearTimeout(request?.timer);
        request = undefined;
    }

    function finishGesture(current) {
        consumed = {x: current.x, y: current.y, at: performance.now()};
        cancelGesture();
    }

    function validMessage(message) {
        return available() && isThread() && message.row.contains(message.content) && visible(message.content) &&
            message.key === messageKey(message.row, message.content) && !selectionActive();
    }

    function openMessageAction(message, which, current) {
        if (!validMessage(message)) return;
        cancelRequest();
        const pending = {timer: undefined};
        request = pending;
        const tryAction = () => {
            if (request !== pending || !validMessage(message)) {
                if (request === pending) cancelRequest();
                return true;
            }
            const target = officialControl(message.row, which === 'reply' ? replyLabel : messageMenuLabel);
            if (!target) return false;
            target.click();
            finishGesture(current);
            cancelRequest();
            return true;
        };
        if (tryAction()) return;
        // Instagram mounts its message controls when the message receives hover.
        const init = {bubbles: true, view: window, clientX: current.x, clientY: current.y};
        message.content.dispatchEvent(new PointerEvent('pointerover', {...init, pointerType: 'mouse', isPrimary: true}));
        message.content.dispatchEvent(new MouseEvent('mouseover', init));
        let checks = 0;
        const retry = () => {
            if (tryAction()) return;
            if (++checks < 6) pending.timer = setTimeout(retry, 45);
            else cancelRequest();
        };
        retry();
    }

    function hold(current) {
        if (gesture !== current || !available() || selectionActive()) return;
        if (current.message) {
            openMessageAction(current.message, 'options', current);
            return;
        }
        const reel = current.reel;
        if (!reel || !isReel() || !reel.card.contains(reel.video) || !visible(reel.more) ||
            reel.video.currentSrc !== reel.source || !pointIn(reel.video, current.x, current.y) ||
            officialControl(reel.card, reelMenuLabel) !== reel.more) return;
        const top = document.elementFromPoint(current.x, current.y);
        if (!reel.card.contains(top) || top.closest(dialog)) return;
        window.__igBrowserDownloadMenu?.watchOptions(reel.more);
        reel.more.click();
        finishGesture(current);
    }

    function start(event) {
        cancelGesture();
        cancelRequest();
        consumed = undefined;
        if (!event.isTrusted || !available() || event.touches.length !== 1 || selectionActive()) return;
        const element = event.target;
        if (!(element instanceof Element) || element.closest(offLimits) ||
            Math.abs((visualViewport?.scale || 1) - 1) > .02) return;
        const touch = event.touches[0];
        const x = touch.clientX;
        const y = touch.clientY;
        if (x < 24 || x > innerWidth - 24) return;
        const message = isThread() ? messageSurface(element, x, y) : null;
        const reel = claimReelHold(x) ? reelSurface(element, x, y) : null;
        if (!message && !reel) return;
        gesture = {x, y, time: event.timeStamp, id: touch.identifier, message, reel};
        const current = gesture;
        current.hold = setTimeout(() => hold(current), 410);
    }

    function move(event) {
        if (!gesture) return;
        const touch = event.touches[0];
        if (event.touches.length !== 1 || touch.identifier !== gesture.id) {
            cancelGesture();
            return;
        }
        const dx = touch.clientX - gesture.x;
        const dy = Math.abs(touch.clientY - gesture.y);
        if (Math.abs(dx) > 10 || dy > 10) {
            clearTimeout(gesture.hold);
            cancelRequest();
        }
        if (dx < -20 || dy > 24 && dy >= dx * .65) cancelGesture();
    }

    function end(event) {
        const current = gesture;
        cancelGesture();
        if (!event.isTrusted || !current?.message || event.touches.length ||
            event.timeStamp - current.time > 650 || !available()) return;
        const touch = Array.from(event.changedTouches).find(point => point.identifier === current.id);
        if (!touch) return;
        const dx = touch.clientX - current.x;
        const dy = Math.abs(touch.clientY - current.y);
        if (dx < 52 || dx < dy * 1.7) return;
        // Let Instagram's own touch handlers finish before using its Reply control.
        if (event.cancelable) event.preventDefault();
        const pending = {timer: setTimeout(() => {
            if (request === pending) openMessageAction(current.message, 'reply', current);
        }, 0)};
        cancelRequest();
        request = pending;
    }

    function ownedPress(x, y) {
        return !!consumed && available() && performance.now() - consumed.at < 700 &&
            Math.hypot(x - consumed.x, y - consumed.y) < 28;
    }

    function suppressContext(event) {
        const point = event.type === 'click' && event.detail === 0 ? null : event;
        if (!event.isTrusted || !point || !ownedPress(point.clientX, point.clientY)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    function suspend(value) {
        suspended = value;
        if (!value) return;
        cancelGesture();
        cancelRequest();
        consumed = undefined;
    }

    function sync(settings) {
        if (route !== location.href) {
            cancelGesture();
            cancelRequest();
            consumed = undefined;
            route = location.href;
        }
        suspend(!!settings.suspended);
        if (isThread() || isReel()) {
            if (listeners) return;
            listeners = new AbortController();
            const passive = {capture: true, passive: true, signal: listeners.signal};
            const capture = {...passive, passive: false};
            document.addEventListener('touchstart', start, passive);
            document.addEventListener('touchmove', move, passive);
            window.addEventListener('touchend', end, capture);
            window.addEventListener('touchcancel', () => {
                cancelGesture();
                cancelRequest();
            }, passive);
            document.addEventListener('contextmenu', suppressContext, capture);
            document.addEventListener('click', suppressContext, capture);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) {
                    cancelGesture();
                    cancelRequest();
                }
            }, passive);
        } else {
            listeners?.abort();
            listeners = undefined;
            cancelGesture();
            cancelRequest();
        }
    }

    page.gestures = {
        suspend,
        claimReelHold,
        ownedPress(x, y, width, height) {
            return ownedPress(x * innerWidth / width, y * innerHeight / height);
        }
    };
    page.onChange(sync);
    page.onStop(() => {
        listeners?.abort();
        suspend(true);
    });
})();
