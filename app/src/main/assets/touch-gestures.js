(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.gestures) return;

    const threadPath = /^\/direct\/t\/[\w.%-]+\/?$/;
    const reelPath = /^\/(?:reels(?:\/(?!audio(?:\/|$))[\w-]+)?|(?:[\w.]+\/)?reel\/[\w-]+)\/?$/;
    const storyPath = /^\/stories\/(?:highlights|[a-z0-9._]{1,30})\/\d+\/?$/i;
    const messageList = '[data-pagelet^="IGDMessagesList"],[data-pagelet^="IGDOpenMessageList"],' +
        '[data-scope="messages_table"],[aria-label^="Messages in conversation" i]';
    const messageRow = '[data-message-id],[role="group"][tabindex="-1"],[role="row"],[role="listitem"]';
    const bubbleSelector = '[role="presentation"],[data-scope="message_content"],[data-testid="message-bubble"]';
    const attachmentSelector = 'img,video,audio,[role="img"],a[href],[role="link"]';
    const carousel = '[aria-roledescription="carousel" i],[aria-label="Carousel" i]';
    const editor = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const dialog = '[role="dialog"],[role="menu"],[aria-modal="true"]';
    const controls = 'button,[role="button"],[role="menuitem"]';
    const offLimits = editor + ',' + dialog + ',' + carousel +
        ',[role="slider"],[data-ig-browser-player],[data-ig-browser-reel-view]';
    const replyLabel = /^reply(?: to\s+.+| (?:message|photo|video|reel|post|story|attachment|voice message|gif|sticker)(?:\b.*)?)?$/i;
    const messageMenuLabel = /^(?:see more options|more options|more actions|message options)(?:\b.*)?$/i;
    const messageChrome = /^(?:react(?: to|$)|reply(?: to|$)|forward(?: message|$)|copy(?: text|$)|unsend\b|edit message\b|(?:(?:open|view) (?:the )?)?profile(?: page| picture)?\b)/i;
    const attachmentControl = /^(?:(?:open|view|play|pause|watch) (?:this |the )?)?(?:shared |attached )?(?:photo|image|video|reel|post|story|attachment|voice (?:message|note)|audio|gif|sticker)(?:\b.*)?$/i;
    const reelMenuLabel = /^(?:more|more options|reel options|post options|options)$/i;
    const shareLabel = /^share\b/i;
    // The story viewer calls its options button "Menu".
    const storyMenuLabel = /^(?:menu|more options|story options|options)$/i;
    let listeners;
    let route;
    let gesture;
    let request;
    let consumed;
    let suspended = false;
    const swipeCapture = {capture: true, passive: false};

    const label = node => (node.getAttribute('aria-label') || node.getAttribute('title') ||
        node.querySelector('svg[aria-label]')?.getAttribute('aria-label') ||
        document.getElementById(node.getAttribute('aria-labelledby'))?.textContent || '').trim();
    const selectionActive = () => window.getSelection()?.type === 'Range';
    const isThread = () => !!page.settings.message_gestures && threadPath.test(location.pathname);
    // A shared Reel opened over a conversation has no Reel URL; tab navigation recognizes it
    // from the mounted viewer player, so the hold-for-menu works there exactly as in the tab.
    const isReel = () => !!page.settings.reel_hold_menu &&
        (reelPath.test(location.pathname) || window.__igBrowserTabNavigation?.isReels() === true);
    const isStory = () => !!page.settings.reel_hold_menu && storyPath.test(location.pathname);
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

    function officialControl(container, name, accepts = () => true) {
        const matches = Array.from(container.querySelectorAll(controls)).filter(node => {
            const named = name.test(label(node)) ||
                name === replyLabel && /^reply$/i.test(node.textContent.trim()) ||
                name === messageMenuLabel && node.getAttribute('aria-haspopup') === 'menu' && /^more$/i.test(label(node));
            return named && accepts(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true' && visible(node);
        });
        return matches.length === 1 ? matches[0] : null;
    }

    function looksLikeMessage(node) {
        if (node.hasAttribute('data-message-id')) return true;
        if (/^(?:video|audio|media) player$/i.test(node.getAttribute('aria-label') || '')) return false;
        if (node.querySelector(bubbleSelector + ',img,video,audio,[role="img"]')) return true;
        return Array.from(node.querySelectorAll('a[href],[role="link"],' + controls))
            .some(control => attachmentControl.test(label(control)));
    }

    function messageOwner(element, list, bubble) {
        let row, fallback;
        for (let node = element, depth = 0; node && node !== list && node !== document.body && depth < 19;
            node = node.parentElement, depth++) {
            if (!node.matches(messageRow)) continue;
            if (node.hasAttribute('data-message-id')) return node;
            if (!looksLikeMessage(node)) {
                if (list && !fallback && node.matches('[role="row"],[role="listitem"]')) fallback = node;
                continue;
            }
            if (!row || bubble && bubble.contains(row) && node.contains(bubble) && node !== bubble ||
                node.querySelector(bubbleSelector)?.contains(row)) row = node;
        }
        return row || fallback;
    }

    function messageSurface(element, x, y) {
        const list = element.closest(messageList);
        const bubble = element.closest(bubbleSelector);
        const row = messageOwner(element, list, bubble);
        if (!row || row.querySelector(editor) || !list && !looksLikeMessage(row)) return null;
        if (!list && !document.querySelector('[data-pagelet^="IGDComposer"],[role="textbox"],[contenteditable="true"]')) return null;
        let attachment = element.closest(attachmentSelector);
        const action = element.closest(controls);
        if (action && row.contains(action) && (messageChrome.test(label(action)) || messageMenuLabel.test(label(action)))) return null;
        if (!attachment && action && attachmentControl.test(label(action))) attachment = action;
        const link = element.closest('a[href],[role="link"]');
        if (link && row.contains(link) && messageChrome.test(label(link))) return null;
        // Media bubbles can be links, unlabeled controls, or a nested player with its own groups.
        const content = bubble && row.contains(bubble) ? bubble : attachment && row.contains(attachment) ? attachment :
            (list || row.hasAttribute('data-message-id')) && element !== row ? element : null;
        if (!content || !row.contains(content) || !visible(content) || !pointIn(content, x, y)) return null;
        return {row, content, element, list, key: messageKey(row, content)};
    }

    function messageKey(row, content) {
        const id = row.getAttribute('data-message-id');
        if (id) return id;
        const link = content.closest('a[href]') || content.querySelector('a[href]');
        const media = content.matches('img,video,audio') ? content : content.querySelector('img,video,audio');
        const text = content.textContent.trim().slice(0, 512);
        const name = content.getAttribute('aria-label') || media?.getAttribute('alt');
        const href = link?.getAttribute('href');
        return [href, name, text, href || name || text ? '' : media?.getAttribute('src') || media?.getAttribute('poster')].join('\n');
    }

    function rowControl(message, name) {
        const {row, list} = message;
        const own = officialControl(row, name, node => {
            const other = node.closest('[data-message-id]');
            return !node.closest(dialog) && (!other || other === row || other.contains(row));
        });
        if (own) return own;
        // An attachment can be nested below a toolbar that is a sibling of the message.
        for (let branch = row, depth = 0; branch.parentElement && depth < 3; branch = branch.parentElement, depth++) {
            const wrapper = branch.parentElement;
            if (wrapper === list || wrapper.matches('main,[role="main"],body,' + messageList) ||
                wrapper.children.length > 6 || wrapper.querySelector(editor)) break;
            const otherMessage = Array.from(wrapper.children).some(sibling => sibling !== branch &&
                (sibling.matches(messageRow) && looksLikeMessage(sibling) ||
                    Array.from(sibling.querySelectorAll(messageRow)).some(looksLikeMessage)));
            if (otherMessage) break;
            const action = officialControl(wrapper, name, node => !branch.contains(node) && !node.closest(dialog));
            if (action) return action;
        }
        return null;
    }

    // Instagram's own share sheet is the quickest path to recent contacts from the page, so a hold
    // on the share button opens it. A plain tap still opens it the normal way.
    function shareControl(element) {
        const button = element.closest('[role="button"],button,a[href]');
        return button && /^share\b/i.test(label(button)) ? button : null;
    }

    function reelSurface(element, x, y) {
        if (page.player?.claimsHold(x, y)) return null;
        const link = element.closest('a,button,input,[role="slider"]');
        const action = element.closest('[role="button"]');
        // A press on the share button is a hold gesture of its own; the rest of the card holds
        // for the options menu.
        const share = shareControl(element);
        if (!share && (link || action && !/^(?:play|pause|play video|pause video)?$/i.test(label(action)))) return null;
        const video = document.elementsFromPoint(x, y).find(node => node instanceof HTMLVideoElement);
        if (!video || video.controls || !visible(video)) return null;
        const layout = window.__igBrowserReelLayout;
        const card = layout?.cardFor(video);
        if (card) {
            if (!layout.isCurrent(card) || card.hasAttribute('data-ig-browser-sponsored-reel')) return null;
            const more = officialControl(card, reelMenuLabel);
            if (!more && !share) return null;
            return {video, more, share, card, source: video.currentSrc, onShare: !!share};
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

    // Swipe-to-reply tracking. The bubble follows the finger with resistance, a reply cue fades in,
    // and everything springs back when the gesture ends. Instagram's own Reply control does the work.
    const replyThreshold = 46;
    const cueIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
        'stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round">' +
        '<path d="M9 15 4 10l5-5"/><path d="M4 10h8a7 7 0 0 1 7 7v3"/></svg>';
    let cue;
    let cueStyle;

    function installCueStyle() {
        if (cueStyle?.isConnected) return;
        cueStyle = document.createElement('style');
        cueStyle.textContent = `
            [data-ig-browser-reply-cue] {
                position:fixed; z-index:2147483000; width:26px; height:26px; display:grid; place-items:center;
                color:#fff; pointer-events:none; opacity:0; will-change:opacity,transform;
                filter:drop-shadow(0 1px 2px #0007);
            }
            [data-ig-browser-reply-cue] svg { width:22px; height:22px; }
        `;
        (document.head || document.documentElement).append(cueStyle);
    }

    function dropCue() {
        if (!cue) return;
        cue.style.opacity = '0';
        const node = cue;
        cue = undefined;
        setTimeout(() => node.remove(), 140);
    }

    function showCue(row, forward) {
        if (cue) return;
        const box = row.getBoundingClientRect();
        if (!box.width) return;
        cue = document.createElement('div');
        cue.setAttribute('data-ig-browser-reply-cue', '');
        cue.innerHTML = cueIcon;
        cue.style.left = Math.round(forward ? box.left + 6 : box.right - 32) + 'px';
        cue.style.top = Math.round(box.top + box.height / 2 - 13) + 'px';
        document.body?.append(cue);
    }

    function springBack(surface, done) {
        if (!surface) return done?.();
        const settle = () => {
            surface.style.transition = '';
            surface.style.transform = '';
            done?.();
        };
        surface.style.transition = 'transform .17s cubic-bezier(.2,.8,.2,1)';
        surface.style.transform = 'translate3d(0,0,0)';
        setTimeout(settle, 180);
    }

    function trackReply(current, shift) {
        const surface = current.surface;
        const forward = shift >= 0;
        if (!surface?.isConnected || !shift) return;
        const reach = Math.abs(shift);
        if (!current.tracking) {
            current.tracking = true;
            surface.style.transition = 'none';
            installCueStyle();
            showCue(current.message.row, forward);
        }
        // Resistance past the threshold keeps the motion smooth and predictable.
        const move = reach <= replyThreshold ? reach * .62 : replyThreshold * .62 + (reach - replyThreshold) * .16;
        current.shift = shift;
        surface.style.transform = 'translate3d(' + (forward ? move : -move).toFixed(1) + 'px,0,0)';
        if (cue) {
            const progress = Math.min(1, reach / replyThreshold);
            cue.style.opacity = String(progress * .9);
            cue.style.transform = 'scale(' + (.8 + progress * .35).toFixed(2) + ')';
        }
        if (!current.armed && reach >= replyThreshold) {
            current.armed = true;
            // A short tick marks the point where releasing would reply.
            try { navigator.vibrate?.(12); } catch (_) {}
        }
    }

    function releaseReply(current, done) {
        dropCue();
        const surface = current.surface;
        current.tracking = false;
        if (surface?.isConnected) springBack(surface, done);
        else done?.();
        current.surface = undefined;
    }

    // A story hold opens the same download menu a Reel hold opens, using the story's own options.
    function storySurface(element, x, y) {
        if (page.player?.claimsHold(x, y)) return null;
        const link = element.closest('a[href],button,input,[role="slider"]');
        const action = element.closest('[role="button"]');
        if (link || action && !/^(?:play|pause|play video|pause video)?$/i.test(label(action))) return null;
        const media = document.elementsFromPoint(x, y).find(node => node instanceof HTMLVideoElement ||
            node instanceof HTMLImageElement);
        if (!media || !visible(media)) return null;
        const container = media.closest('[role="dialog"],main,[role="main"]') || media.parentElement;
        if (!container || container === document.body) return null;
        const more = officialControl(container, storyMenuLabel);
        return {media, more, container, source: media.currentSrc || media.src};
    }

    function cancelGesture() {
        clearTimeout(gesture?.hold);
        if (gesture?.tracking || gesture?.surface?.isConnected) {
            dropCue();
            if (gesture.surface?.isConnected) springBack(gesture.surface);
            gesture.tracking = false;
            gesture.surface = undefined;
        }
        gesture = undefined;
    }

    function cancelRequest() {
        clearTimeout(request?.timer);
        request = undefined;
    }

    function finishGesture(current) {
        consumed = {x: current.x, y: current.y, end: current.end, at: performance.now()};
        cancelGesture();
    }

    function validMessage(message, menuOpen = false) {
        return available() && isThread() && message.row.isConnected && message.row.contains(message.content) &&
            (menuOpen || visible(message.content)) &&
            message.key === messageKey(message.row, message.content) && !selectionActive();
    }

    function revealMessageActions(message, current) {
        const target = message.content.contains(message.element) ? message.element : message.content;
        const init = {bubbles: true, view: window, clientX: current.x, clientY: current.y};
        const pointer = {...init, pointerType: 'mouse', isPrimary: true};
        target.dispatchEvent(new PointerEvent('pointerover', pointer));
        target.dispatchEvent(new MouseEvent('mouseover', init));
        target.dispatchEvent(new MouseEvent('mousemove', init));
        for (const surface of new Set([target, message.content, message.row])) {
            surface.dispatchEvent(new PointerEvent('pointerenter', {...pointer, bubbles: false}));
            surface.dispatchEvent(new MouseEvent('mouseenter', {...init, bubbles: false}));
        }
    }

    function replyFromMenu(pending) {
        if (pending.menuId) {
            const menu = document.getElementById(pending.menuId);
            if (menu && visible(menu) && !menu.querySelector(editor)) return officialControl(menu, replyLabel);
        }
        const options = Array.from(document.querySelectorAll(dialog)).filter(node =>
            !pending.menus.has(node) && visible(node) && !node.querySelector(editor));
        const menu = options.find(node => options.every(other => node === other || node.contains(other)));
        return menu ? officialControl(menu, replyLabel) : null;
    }

    function openMessageAction(message, which, current) {
        if (!validMessage(message)) return;
        cancelRequest();
        const pending = {timer: undefined, until: performance.now() + 420, menus: null};
        request = pending;
        function done(control) {
            cancelRequest();
            finishGesture(current);
            control.click();
        }
        function retry() {
            if (request !== pending) return;
            if (performance.now() >= pending.until || !validMessage(message, !!pending.menus)) {
                cancelRequest();
                return;
            }
            if (pending.menus) {
                const reply = replyFromMenu(pending);
                if (reply) return done(reply);
            } else {
                const control = rowControl(message, which === 'reply' ? replyLabel : messageMenuLabel);
                if (control) return done(control);
                // In the mobile attachment layout Reply can live inside the item's More menu.
                if (which === 'reply' && performance.now() + 260 >= pending.until) {
                    const more = rowControl(message, messageMenuLabel);
                    if (more) {
                        pending.menus = new Set(Array.from(document.querySelectorAll(dialog)).filter(visible));
                        pending.menuId = more.getAttribute('aria-controls');
                        pending.until = performance.now() + 400;
                        more.click();
                    }
                }
            }
            pending.timer = setTimeout(retry, 45);
        }
        revealMessageActions(message, current);
        retry();
    }

    function hold(current) {
        if (gesture !== current || !available() || selectionActive()) return;
        if (current.message) {
            if (validMessage(current.message)) {
                current.openingOptions = true;
                openMessageAction(current.message, 'options', current);
            }
            return;
        }
        const story = current.story;
        if (story) {
            if (!story.container.isConnected || !story.container.contains(story.media) ||
                (story.media.currentSrc || story.media.src) !== story.source) return;
            const top = document.elementFromPoint(current.x, current.y);
            if (!story.container.contains(top) || top.closest(dialog)) return;
            // The story viewer's own menu carries the download row, so open it like a tap would.
            try { navigator.vibrate?.(12); } catch (_) {}
            const menu = story.more || officialControl(story.container, storyMenuLabel);
            if (menu) {
                window.__igBrowserDownloadMenu?.watchOptions(menu);
                menu.click();
            } else if (window.__igBrowserDownloadMenu?.storyMenu(story.media)) {
                // No menu on this surface; hand the story media straight to the download sheet.
            }
            finishGesture(current);
            return;
        }
        const reel = current.reel;
        if (!reel || !isReel() || !reel.card.contains(reel.video) ||
            reel.video.currentSrc !== reel.source || !pointIn(reel.video, current.x, current.y)) return;
        const top = document.elementFromPoint(current.x, current.y);
        // A covering menu rejects the hold, but the viewer a Reel opens in may itself be the
        // dialog (a shared Reel over a conversation), and that shell is the card's own home.
        const shell = top.closest(dialog);
        if (!reel.card.contains(top) || shell && !shell.contains(reel.card)) return;
        if (reel.onShare) {
            // A hold on share opens Instagram's own share sheet, contacts and all.
            if (!reel.share || !visible(reel.share) || officialControl(reel.card, shareLabel) !== reel.share) return;
            try { navigator.vibrate?.(12); } catch (_) {}
            reel.share.click();
            finishGesture(current);
            return;
        }
        if (!visible(reel.more) || officialControl(reel.card, reelMenuLabel) !== reel.more) return;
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
        if (x < 20 || x > innerWidth - 20) return;
        const message = isThread() ? messageSurface(element, x, y) : null;
        const reel = isReel() ? reelSurface(element, x, y) : null;
        if (!message && !reel) return;
        gesture = {x, y, time: event.timeStamp, id: touch.identifier, message, reel,
            surface: message?.content};
        const current = gesture;
        window.addEventListener('touchmove', move, message ? swipeCapture : {capture: true, passive: true});
        current.hold = setTimeout(() => hold(current), 410);
    }

    function move(event) {
        if (!gesture) return;
        const touch = event.touches[0];
        if (event.touches.length !== 1 || touch.identifier !== gesture.id) {
            cancelGesture();
            return;
        }
        const dx = Math.abs(touch.clientX - gesture.x);
        const dy = Math.abs(touch.clientY - gesture.y);
        if (dx > 10 || dy > 10) {
            clearTimeout(gesture.hold);
            cancelRequest();
        }
        if (dy > 16 && dy >= dx * .8) {
            cancelGesture();
            return;
        }
        if (!gesture.message) return;
        const shift = touch.clientX - gesture.x;
        if (!gesture.tracking && (dx < 8 || dx < dy * 1.65)) return;
        if (event.cancelable) event.preventDefault();
        trackReply(gesture, shift);
    }

    function end(event) {
        const current = gesture;
        cancelGesture();
        const replySet = current?.message && current.tracking;
        if (!event.isTrusted || !current?.message || event.touches.length ||
            event.timeStamp - current.time > 1400 || !available()) {
            if (replySet) releaseReply(current);
            return;
        }
        const touch = Array.from(event.changedTouches).find(point => point.identifier === current.id);
        if (!touch) return;
        const shift = touch.clientX - current.x;
        const reach = Math.abs(shift);
        const dy = Math.abs(touch.clientY - current.y);
        // A tracked drag replies past its threshold; a fast flick replies with the legacy reach.
        const shouldReply = dy <= reach * .7 &&
            reach >= (current.tracking ? replyThreshold : 44);
        if (!shouldReply) {
            if (replySet) releaseReply(current);
            return;
        }
        // Let Instagram's own touch handlers finish before using its Reply control.
        if (event.cancelable) event.preventDefault();
        current.end = {x: touch.clientX, y: touch.clientY};
        finishGesture(current);
        // Spring the bubble home first, then hand the message to Instagram's own Reply control.
        releaseReply(current, () => {
            const pending = {timer: setTimeout(() => {
                if (request === pending) openMessageAction(current.message, 'reply', current);
            }, 0)};
            cancelRequest();
            request = pending;
        });
    }

    function ownedPress(x, y) {
        if (!available()) return false;
        if (gesture?.openingOptions && request && Math.hypot(x - gesture.x, y - gesture.y) < 28) return true;
        return !!consumed && performance.now() - consumed.at < 700 &&
            (Math.hypot(x - consumed.x, y - consumed.y) < 28 ||
                consumed.end && Math.hypot(x - consumed.end.x, y - consumed.end.y) < 28);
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
            window.addEventListener('touchend', end, capture);
            window.addEventListener('touchcancel', () => {
                cancelGesture();
                cancelRequest();
            }, passive);
            window.addEventListener('contextmenu', suppressContext, capture);
            window.addEventListener('click', suppressContext, capture);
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
