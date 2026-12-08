(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.extras) return;

    let config = {};
    let route = location.href;
    let player;
    let call = null;
    let callObserver;
    let callRoot;
    let callFrame;
    const editing = 'input,textarea,[contenteditable],[role="textbox"]';
    const overlays = '[role="dialog"],[role="menu"],[aria-modal="true"]';

    function onScreen(node) {
        if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
            rect.top < innerHeight && rect.left < innerWidth && getComputedStyle(node).visibility === 'visible';
    }

    function stopAudio() {
        const active = player;
        if (!active) return;
        player = undefined;
        active.events.abort();
        active.watch.disconnect();
        active.dom?.disconnect();
        clearTimeout(active.deadline);
        cancelAnimationFrame(active.frame);
        if (active.audio) {
            active.audio.pause();
            active.audio.removeAttribute('src');
            active.audio.load();
        }
        active.view.remove();
    }

    function stillPhoto(card, clip) {
        if (!card.isConnected || !clip.photo.isConnected || !card.contains(clip.photo) ||
            (clip.photo.currentSrc || clip.photo.src) !== clip.source || !onScreen(clip.photo) || document.hidden ||
            window.getSelection()?.type === 'Range' || document.activeElement?.closest(editing) ||
            Array.from(document.querySelectorAll(overlays)).slice(0, 12).some(onScreen)) return false;
        return !Array.from(document.querySelectorAll('audio,video')).slice(0, 24)
            .some(media => !media.paused && !media.ended);
    }

    function button(text, action) {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = text;
        node.style.cssText = 'min-height:44px;padding:4px 10px;color:inherit;background:#303740;border:0;border-radius:6px';
        node.addEventListener('click', event => {
            if (event.isTrusted) action();
        });
        return node;
    }

    function startClip(active, clip, card) {
        if (player !== active || active.audio || !stillPhoto(card, clip)) {
            stopAudio();
            return;
        }
        const node = document.createElement('audio');
        const {signal} = active.events;
        active.audio = node;
        node.preload = 'none';
        node.muted = true;
        let ready = false;
        function reveal() {
            if (player !== active || node.seeking || ready || Math.abs(node.currentTime - clip.start) > .3) return;
            ready = true;
            node.muted = false;
            active.title.textContent = [clip.title, clip.artist].filter(Boolean).join(' · ') || 'Photo post audio';
            clearTimeout(active.deadline);
            active.deadline = setTimeout(stopAudio, Math.ceil(clip.length * 1000) + 400);
        }
        node.addEventListener('loadedmetadata', () => {
            if (!Number.isFinite(node.duration) || clip.start >= node.duration ||
                clip.start + clip.length > node.duration + .35) {
                stopAudio();
                return;
            }
            if (clip.start > .01) node.currentTime = clip.start;
            else reveal();
        }, {signal});
        node.addEventListener('seeked', reveal, {signal});
        node.addEventListener('timeupdate', () => {
            if (ready && node.currentTime >= clip.start + clip.length) stopAudio();
        }, {signal});
        for (const event of ['error', 'ended', 'pause']) node.addEventListener(event, stopAudio, {signal});
        active.deadline = setTimeout(stopAudio, 8000);
        node.src = clip.url;
        active.play.remove();
        active.view.lastElementChild.textContent = 'Stop audio';
        active.title.textContent = 'Loading photo audio…';
        void node.play().catch(() => { if (player === active) stopAudio(); });
    }

    function offerPhotoAudio() {
        stopAudio();
        if (!config.photo_audio || config.suspended || document.hidden) return false;
        const main = document.querySelector('main,[role="main"]');
        const card = main && page.details?.visibleCard(main);
        const clip = card && window.__igBrowserDownloadMenu?.photoMusic(card);
        if (!clip?.url || !stillPhoto(card, clip)) return false;

        const view = document.createElement('div');
        view.setAttribute('role', 'group');
        view.setAttribute('aria-label', 'Photo post audio');
        view.style.cssText = 'position:fixed;inset-inline:8px;bottom:116px;z-index:2147482999;' +
            'display:flex;align-items:center;gap:8px;margin-inline:auto;max-width:420px;padding:6px 8px;' +
            'border-radius:8px;background:#15191f;color:white;font:14px system-ui';
        const events = new AbortController();
        const title = document.createElement('span');
        title.textContent = [clip.title, clip.artist].filter(Boolean).join(' · ') || 'Photo post audio';
        const play = button('Play clip', () => startClip(active, clip, card));
        const watch = new IntersectionObserver(entries => {
            if (entries[0]?.intersectionRatio < .35) stopAudio();
        }, {threshold: .35});
        const active = {view, events, title, play, watch};
        player = active;
        const {signal} = events;
        const schedule = () => {
            if (active.frame !== undefined) return;
            active.frame = requestAnimationFrame(() => {
                active.frame = undefined;
                if (player === active && !stillPhoto(card, clip)) stopAudio();
            });
        };
        view.append(title, play, button('Close', stopAudio));
        document.body.append(view);
        watch.observe(clip.photo);
        const scrollOptions = {signal, capture: true, passive: true};
        document.addEventListener('scrollend', schedule, scrollOptions);
        document.addEventListener('focusin', schedule, scrollOptions);
        document.addEventListener('pointerup', schedule, scrollOptions);
        document.addEventListener('play', () => stopAudio(), scrollOptions);
        active.dom = new MutationObserver(records => {
            if (records.some(record => !view.contains(record.target) &&
                Array.from(record.addedNodes).some(node => node instanceof Element &&
                    (node.matches(overlays) || node.querySelector(overlays))))) schedule();
        });
        active.dom.observe(document.body, {childList: true, subtree: true});
        play.focus({preventScroll: true});
        return true;
    }

    function elementCallState(main) {
        const hangup = Array.from(main.querySelectorAll('button[aria-label],[role="button"][aria-label]')).slice(0, 40)
            .filter(button => onScreen(button) && /^(?:end call|leave call|hang up)$/i.test(button.getAttribute('aria-label')));
        if (hangup.length !== 1) return null;
        const scope = hangup[0].closest('[role="dialog"],[aria-modal="true"],main,[role="main"]');
        const states = Array.from(scope?.querySelectorAll('[role="status"],[aria-live]') || []).slice(0, 16)
            .filter(node => onScreen(node) && /^(?:call connected|connected to call)$/i.test(
                (node.getAttribute('aria-label') || node.textContent.trim()).trim()));
        if (states.length !== 1) return null;
        const state = states[0];
        const time = state.querySelector('time[datetime][aria-label="Call started" i]') ||
            scope.querySelector('time[datetime][aria-label="Call connected at" i],time[datetime][aria-label="Call started at" i]');
        const value = time?.dateTime;
        const start = value && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
        if (!onScreen(time) || !Number.isFinite(start) || start > Date.now() || Date.now() - start > 86_400_000) return null;
        return {state, start, time};
    }

    function clearCall() {
        if (!call) return;
        clearInterval(call.interval);
        call.timer.remove();
        call = null;
    }

    function renderCall() {
        callFrame = undefined;
        const active = !!config.call_timer && !config.suspended && !document.hidden &&
            /^\/(?:call(?:\/|$)|direct\/(?:[^/]+\/){0,4}call(?:\/|$))/.test(location.pathname);
        if (!active) {
            clearCall();
            callObserver?.disconnect();
            callObserver = callRoot = undefined;
            return;
        }
        const main = document.querySelector('main,[role="main"]') || document.body;
        if (!main) return;
        if (callRoot !== main) {
            callObserver?.disconnect();
            callRoot = main;
            callObserver = new MutationObserver(records => {
                if (records.some(record => !call?.timer.contains(record.target))) scheduleCall();
            });
            callObserver.observe(main, {childList: true, subtree: true, characterData: true,
                attributes: true, attributeFilter: ['aria-label', 'aria-hidden', 'datetime', 'hidden']});
        }
        const state = elementCallState(main);
        if (call?.state === state?.state && call?.start === state?.start && call?.timer.isConnected) return;
        clearCall();
        if (!state) return;
        const timer = document.createElement('span');
        timer.setAttribute('role', 'timer');
        timer.setAttribute('aria-live', 'off');
        timer.style.marginInlineStart = '8px';
        state.time.after(timer);
        const update = () => {
            if (!state.state.isConnected || !state.time.isConnected) { clearCall(); return; }
            const seconds = Math.max(0, Math.floor((Date.now() - state.start) / 1000));
            const minute = Math.floor(seconds / 60);
            timer.textContent = minute + ':' + String(seconds % 60).padStart(2, '0');
        };
        call = {...state, timer, interval: setInterval(update, 1000)};
        update();
    }

    function scheduleCall() {
        if (callFrame === undefined) callFrame = requestAnimationFrame(renderCall);
    }

    function sync(value) {
        const changed = route !== location.href;
        config = value;
        route = location.href;
        if (changed || config.suspended || !config.photo_audio) stopAudio();
        if (config.call_timer || callObserver) scheduleCall();
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopAudio();
        if (config.call_timer || callObserver) scheduleCall();
    }, {signal: page.signal});
    page.onChange(sync);
    page.onStop(() => {
        stopAudio();
        callObserver?.disconnect();
        cancelAnimationFrame(callFrame);
        clearCall();
    });
    page.extras = {offerPhotoAudio, suspend(value) { sync({...config, suspended: value}); }};
})();
