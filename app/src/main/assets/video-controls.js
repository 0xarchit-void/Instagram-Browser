(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.player) return;

    const editor = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const control = 'button,a,[role="button"],[role="slider"],[role="dialog"],[role="menu"],' + editor;
    const routeOK = () => /^(?:\/$|\/(?:p|reels?|tv|explore)(?:\/|$)|\/[a-z0-9._]+\/(?:reel|p)\/)/i.test(location.pathname);
    const storyPath = () => /^\/stories\/[^/]+\/[^/]+\/?$/.test(location.pathname);
    const speedSteps = [.5, .75, 1, 1.25, 1.5, 1.75, 2];
    const reelLayout = () => window.__igBrowserReelLayout;
    const onPager = () => window.__igBrowserTabNavigation?.isReelPager() === true;
    let config = {};
    let listeners;
    let target;
    let mediaEvents;
    let seen;
    let before;
    let bar;
    let seek;
    let play;
    let rateButton;
    let sound;
    let repeat;
    let time;
    let playerHost;
    let playerStyle;
    let controlsButton;
    let playerRow;
    let optionsMenu;
    let settingsButton;
    let volume;
    let hideControls;
    let storyHold;
    let scrubbing = false;
    let hold;
    let holdPlayed = false;
    let gestureAt = -Infinity;
    let seekAt = -Infinity;
    let lastTime;
    let lastSampleAt;
    let storyRoot;
    let storyObserver;
    let storyFrame;
    let lastReel;
    let source;
    let advanceFrame;
    let bufferedEndTimer;
    let nextPlaybackTimer;
    let nextSeekWasAutomatic = false;
    let blocked = false;
    let frame;
    let trustedVideo;
    let suppressedTap;
    let lastTap;

    function visible(video, allowCovered = false) {
        if (!(video instanceof HTMLVideoElement) || !video.isConnected) return false;
        const layout = reelLayout();
        const card = layout?.cardFor(video);
        // Keep observing the current Reel when its options menu covers the player.
        if (allowCovered && card) return layout.isCurrent(card);
        if (video.closest('[inert],[aria-hidden="true"]')) return false;
        const rect = video.getBoundingClientRect();
        const x = Math.max(0, rect.left) + (Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) / 2;
        const y = Math.max(0, rect.top) + (Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)) / 2;
        if (Math.min(innerWidth, rect.right) - Math.max(0, rect.left) < 90 ||
            Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top) < 90) return false;
        const hits = document.elementsFromPoint(x, y);
        const top = hits[0];
        if (!top || top.closest('[role="dialog"],[aria-modal="true"],[role="menu"]')) return false;
        return card ? layout.isCurrent(card) && card.contains(top) : hits.slice(0, 10).includes(video);
    }

    function nativeSeek(video) {
        const parent = video.closest('article,[role="article"]') || video.parentElement?.parentElement;
        return video.controls || Array.from(parent?.querySelectorAll('[role="slider"],input[type="range"]') || [])
            .some(node => node !== seek && node.getClientRects().length &&
                /seek|progress|playback|time/i.test(node.getAttribute('aria-label') || ''));
    }

    const elapsed = value => {
        if (!Number.isFinite(value)) return '–:––';
        const seconds = Math.max(0, Math.floor(value));
        return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    };
    const caption = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const icons = {
        play: '<path fill="currentColor" stroke="none" d="M8 5v14l11-7z"/>',
        pause: '<path fill="currentColor" stroke="none" d="M7 5h4v14H7zm6 0h4v14h-4z"/>',
        sound: '<path d="M4 9v6h4l4 4V5L8 9zm12-1a6 6 0 0 1 0 8m2.5-10.5a9 9 0 0 1 0 13"/>',
        mute: '<path d="M4 9v6h4l4 4V5L8 9zm12 1 5 5m0-5-5 5"/>',
        controls: '<path d="M4 7h5m4 0h7M4 12h11m4 0h1M4 17h2m4 0h10"/>'+
            '<circle cx="11" cy="7" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="8" cy="17" r="2"/>',
        more: '<path d="M5 12h.1m6.9 0h.1m6.9 0h.1" stroke-width="3"/>'
    };

    function setIcon(node, name, label) {
        if (node.dataset.icon !== name) {
            node.dataset.icon = name;
            node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
                'stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">' + icons[name] + '</svg>';
        }
        if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
    }

    function update() {
        if (!bar || !target) return;
        const duration = Number.isFinite(target.duration) ? target.duration : 0;
        if (Number(seek.max) !== duration) seek.max = String(duration);
        if (!scrubbing) seek.value = String(target.currentTime);
        seek.disabled = target.seekable.length === 0 || duration === 0;
        const progress = duration > 0 ? Math.max(0, Math.min(100, target.currentTime / duration * 100)) : 0;
        bar.style.setProperty('--ig-video-played', progress.toFixed(1) + '%');
        if (playerRow.hidden) return;
        caption(time, elapsed(target.currentTime) + ' / ' + elapsed(target.duration));
        setIcon(play, target.paused ? 'play' : 'pause', target.paused ? 'Play' : 'Pause');
        setIcon(sound, target.muted ? 'mute' : 'sound', target.muted ? 'Unmute' : 'Mute');
        caption(rateButton, 'Speed · ' + target.playbackRate + '×');
        caption(volume, 'Volume · ' + Math.round(target.volume * 100) + '%');
        caption(repeat, target.loop ? 'Repeat · On' : 'Repeat · Off');
        repeat.setAttribute('aria-pressed', String(target.loop));
    }

    function remember(key, value) {
        if (!config.save_playback || page.generation === undefined) return;
        window.igBrowserSignals?.postMessage(JSON.stringify({
            kind: 'playback', href: location.href, generation: page.generation, key, value
        }));
    }

    function makeButton(name, action, icon) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', name);
        if (icon) setIcon(button, icon, name);
        else button.textContent = name;
        button.addEventListener('click', event => {
            if (!event.isTrusted) return;
            event.stopPropagation();
            action();
        });
        if (!icon && name === 'Hold story') Object.assign(button.style, {
            minHeight: '44px', padding: '4px 8px', color: 'inherit', background: '#252a31',
            border: 'none', borderRadius: '6px', fontSize: 'inherit', whiteSpace: 'nowrap'
        });
        return button;
    }

    function findPlayerHost(video) {
        const frame = video.getBoundingClientRect();
        let fallback;
        for (let node = video.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth++) {
            const box = node.getBoundingClientRect();
            if (Math.abs(box.width - frame.width) > 4 || Math.abs(box.height - frame.height) > 4 ||
                Math.abs(box.left - frame.left) > 4 || Math.abs(box.top - frame.top) > 4) break;
            const display = getComputedStyle(node);
            if (display.position !== 'static') return node;
            if (display.display !== 'contents') fallback ||= node;
        }
        return fallback;
    }

    function reelFooterInset(video) {
        const card = reelLayout()?.cardFor(video);
        if (!card) return 0;
        const frame = video.getBoundingClientRect();
        let inset = 0;
        for (const link of card.querySelectorAll('a[role="link"],a[href*="/reels/audio/"]')) {
            const bounds = link.getBoundingClientRect();
            const distance = frame.bottom - bounds.top;
            if (bounds.width > 40 && bounds.height > 0 && distance > 0 && distance <= 165 &&
                bounds.left < frame.left + 40) inset = Math.max(inset, distance + 6);
        }
        return Math.round(Math.max(inset, 45));
    }

    function installPlayerStyle() {
        if (playerStyle?.isConnected) return;
        playerStyle = document.createElement('style');
        playerStyle.textContent = `
            [data-ig-browser-video-host] { position: relative !important; }
            [data-ig-browser-player] {
                position:absolute; z-index:4; inset-inline:10px; bottom:var(--ig-video-inset, 0px);
                color:#fff; font:13px system-ui,sans-serif; pointer-events:none; isolation:isolate;
                text-shadow:0 1px 3px #000c; padding:0 3px;
            }
            [data-ig-browser-player][data-reel] { inset-inline-end:58px; }
            [data-ig-browser-player][data-expanded] {
                background:linear-gradient(0deg,#000a, #0005 78%, transparent); border-radius:12px;
            }
            [data-ig-browser-player] [hidden] { display:none !important; }
            [data-ig-browser-player] button {
                display:inline-grid; place-items:center; width:44px; height:44px; padding:0; color:inherit;
                pointer-events:auto; border:0; background:transparent; border-radius:50%; cursor:pointer;
                margin:0; touch-action:manipulation; text-shadow:inherit;
            }
            [data-ig-browser-player] button:focus-visible, [data-ig-browser-player] input:focus-visible {
                outline:2px solid #fff; outline-offset:-3px;
            }
            [data-ig-browser-player] button svg { width:21px; height:21px; filter:drop-shadow(0 1px 2px #0009); }
            [data-ig-browser-player] [data-player-controls-toggle] { display:grid; margin-inline-start:auto; position:relative; }
            [data-ig-browser-player] [data-player-controls-toggle]::before {
                content:""; position:absolute; inset:6px; background:#16161699; border-radius:50%; z-index:-1;
            }
            [data-ig-browser-player] [data-player-row] { display:flex; align-items:center; }
            [data-ig-browser-player] [data-player-time] {
                margin-inline-end:auto; white-space:nowrap; font-size:11px; font-variant-numeric:tabular-nums;
            }
            [data-ig-browser-player] input[type="range"] {
                display:block; appearance:none; background:transparent; pointer-events:none; touch-action:none;
                box-sizing:border-box; margin:0; padding:0; width:100%; height:16px; cursor:pointer;
            }
            [data-ig-browser-player][data-expanded] input[type="range"]:enabled { height:30px; pointer-events:auto; }
            [data-ig-browser-player] input[type="range"]::-webkit-slider-runnable-track {
                height:2px; border-radius:2px; background:linear-gradient(to right,
                    #fff 0 var(--ig-video-played, 0%), #fff5 var(--ig-video-played, 0%) 100%);
            }
            [data-ig-browser-player] input[type="range"]::-webkit-slider-thumb {
                appearance:none; width:9px; height:9px; border-radius:50%; margin-top:-3.5px; background:#fff;
            }
            [data-ig-browser-player] input[type="range"]:disabled { opacity:.44; pointer-events:none; }
            [data-ig-browser-player] [data-ig-browser-video-menu] {
                position:absolute; bottom:100%; inset-inline-end:2px; background:#141414e6;
                border:1px solid #fff2; border-radius:12px; min-width:132px; padding:3px; pointer-events:auto;
            }
            [data-ig-browser-player] [data-ig-browser-video-menu] button {
                display:flex; justify-content:flex-start; width:100%; padding:0 12px; border-radius:8px; text-align:start;
            }
        `;
        (document.head || document.documentElement).append(playerStyle);
    }

    function revealControls(visible) {
        if (!bar) return;
        clearTimeout(hideControls);
        bar.toggleAttribute('data-expanded', visible);
        controlsButton.setAttribute('aria-expanded', String(visible));
        playerRow.hidden = !visible;
        controlsButton.hidden = visible;
        seek.tabIndex = visible ? 0 : -1;
        if (!visible) {
            optionsMenu.hidden = true;
            settingsButton.setAttribute('aria-expanded', 'false');
            return;
        }
        update();
        hideControls = setTimeout(() => {
            if (!scrubbing && optionsMenu.hidden && !bar.querySelector(':focus-visible')) revealControls(false);
        }, 3500);
    }

    function makeBar(host) {
        installPlayerStyle();
        playerHost = host;
        if (getComputedStyle(host).position === 'static') host.setAttribute('data-ig-browser-video-host', '');
        bar = document.createElement('div');
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', 'Video controls');
        bar.setAttribute('data-ig-browser-player', '');
        playerRow = document.createElement('div');
        playerRow.setAttribute('data-player-row', '');
        playerRow.hidden = true;
        controlsButton = makeButton('Show player controls', () => {
            const moveFocus = controlsButton.matches(':focus-visible');
            revealControls(true);
            if (moveFocus) play.focus({preventScroll: true});
        }, 'controls');
        controlsButton.setAttribute('data-player-controls-toggle', '');
        controlsButton.setAttribute('aria-expanded', 'false');
        play = makeButton('Play or pause', () => {
            if (!target) return;
            gestureAt = performance.now();
            trustedVideo = target;
            if (target.paused) void target.play().catch(() => {});
            else target.pause();
            revealControls(true);
        }, 'play');
        rateButton = makeButton('Video playback speed', () => {
            if (!target) return;
            const next = speedSteps[(speedSteps.indexOf(target.playbackRate) + 1) % speedSteps.length];
            setOverride('playbackRate', next);
            remember('video_speed', String(next));
            update();
        });
        sound = makeButton('Mute or unmute video', () => {
            if (!target) return;
            setOverride('muted', !target.muted);
            remember('video_sound', target.muted ? 'mute' : 'unmute');
            revealControls(true);
        }, 'sound');
        repeat = makeButton('Loop video', () => {
            if (!target) return;
            setOverride('loop', !target.loop);
            remember('video_repeat', target.loop ? 'loop' : 'once');
            update();
        });
        time = document.createElement('span');
        time.setAttribute('data-player-time', '');
        time.setAttribute('aria-hidden', 'true');
        seek = document.createElement('input');
        seek.type = 'range';
        seek.min = '0';
        seek.step = '.1';
        seek.tabIndex = -1;
        seek.setAttribute('aria-label', 'Video position');
        seek.addEventListener('pointerdown', event => {
            if (event.isTrusted) scrubbing = true;
        });
        for (const type of ['pointerup', 'pointercancel', 'blur']) seek.addEventListener(type, () => {
            scrubbing = false;
            if (!playerRow.hidden) revealControls(true);
        });
        seek.addEventListener('input', event => {
            if (!event.isTrusted || !target || seek.disabled) return;
            const value = Number(seek.value);
            for (let i = 0; i < target.seekable.length; i++) {
                if (value >= target.seekable.start(i) && value <= target.seekable.end(i)) {
                    seekAt = performance.now();
                    target.currentTime = value;
                    gestureAt = seekAt;
                    break;
                }
            }
        });
        volume = makeButton('Change video volume', () => {
            if (!target) return;
            const level = (Math.round(target.volume * 4) + 1) % 5 * 25;
            setOverride('volume', level / 100);
            if (Math.abs(target.volume - level / 100) < .01) remember('video_volume', String(level));
            else caption(volume, 'Use device volume');
        });
        settingsButton = makeButton('Playback options', () => {
            optionsMenu.hidden = !optionsMenu.hidden;
            settingsButton.setAttribute('aria-expanded', String(!optionsMenu.hidden));
            if (optionsMenu.hidden) revealControls(true);
        }, 'more');
        settingsButton.setAttribute('aria-expanded', 'false');
        optionsMenu = document.createElement('div');
        optionsMenu.setAttribute('role', 'group');
        optionsMenu.setAttribute('aria-label', 'Playback options');
        optionsMenu.setAttribute('data-ig-browser-video-menu', '');
        optionsMenu.hidden = true;
        optionsMenu.append(rateButton, volume, repeat);
        playerRow.append(play, time, sound, settingsButton);
        bar.append(optionsMenu, controlsButton, playerRow, seek);
        bar.addEventListener('focusout', event => {
            if (!playerRow.hidden && !bar.contains(event.relatedTarget) && optionsMenu.hidden) revealControls(true);
        });
        const inset = reelFooterInset(target);
        if (inset) {
            bar.setAttribute('data-reel', '');
            bar.style.setProperty('--ig-video-inset', inset + 'px');
        }
        playerHost.append(bar);
    }

    function removeBar() {
        clearTimeout(hideControls);
        bar?.remove();
        playerHost?.removeAttribute('data-ig-browser-video-host');
        bar = playerHost = undefined;
        scrubbing = false;
    }

    function showBar() {
        if (!target || !config.video_controls || blocked || nativeSeek(target) || !visible(target)) {
            removeBar();
            return;
        }
        if (!bar?.isConnected || !playerHost?.contains(target)) {
            removeBar();
            const host = findPlayerHost(target);
            if (!host) return;
            makeBar(host);
        }
        update();
    }

    function restoreHold(event) {
        if (!hold) return;
        clearTimeout(hold.timer);
        if (holdPlayed) {
            if (hold.video.playbackRate === 2) hold.video.playbackRate = hold.rate;
            if (event?.type === 'pointerup') suppressedTap = {at: performance.now(), video: hold.video};
        }
        hold = undefined;
        holdPlayed = false;
    }

    function resetTarget() {
        restoreHold();
        cancelAdvance();
        seen?.disconnect();
        mediaEvents?.abort();
        if (target && before) {
            for (const property of Object.keys(before)) setOverride(property, undefined);
        }
        target = before = source = undefined;
        removeBar();
    }

    function setOverride(property, value) {
        const previous = before[property];
        if (value === undefined) {
            if (previous && target[property] === previous.applied) target[property] = previous.original;
            delete before[property];
            return;
        }
        if (!previous || target[property] !== previous.applied) {
            before[property] = {original: target[property], applied: value};
        } else previous.applied = value;
        if (target[property] !== value) target[property] = value;
    }

    function applyDefaults() {
        if (!target || !before || holdPlayed) return;
        const enabled = config.video_controls && visible(target) && !nativeSeek(target);
        const rate = Number(config.video_speed);
        const volume = Number(config.video_volume);
        setOverride('playbackRate', enabled && speedSteps.includes(rate) ? rate : undefined);
        setOverride('volume', enabled && Number.isFinite(volume) ? volume / 100 : undefined);
        setOverride('muted', enabled && ['mute', 'unmute'].includes(config.video_sound) ? config.video_sound === 'mute' : undefined);
        setOverride('loop', enabled && ['loop', 'once'].includes(config.video_repeat) ? config.video_repeat === 'loop' : undefined);
    }

    function reelId(card) {
        const links = new Set(Array.from(card?.querySelectorAll('a[href*="/reel/"],a[href*="/reels/"]') || []).slice(0, 16)
            .filter(link => link.origin === location.origin)
            .map(link => /\/reels?\/([a-z0-9_-]{5,32})\/?$/i.exec(link.pathname)?.[1])
            .filter(id => id && id !== 'audio'));
        return links.size === 1 ? [...links][0] : null;
    }

    function recordReel() {
        if (!config.reel_counter || !target || target.paused || blocked || !visible(target)) return;
        const card = reelLayout()?.cardFor(target);
        if (card?.hasAttribute('data-ig-browser-sponsored-reel')) return;
        const id = reelId(card) || /\/reel\/([a-z0-9_-]{5,32})\/?$/i.exec(location.pathname)?.[1];
        if (!id || id === lastReel) return;
        if (!window.igBrowserSignals || page.generation === undefined) return;
        lastReel = id;
        window.igBrowserSignals.postMessage(JSON.stringify({kind: 'reel', href: location.href, generation: page.generation, id}));
    }

    function cancelAdvance() {
        cancelAnimationFrame(advanceFrame);
        advanceFrame = undefined;
        clearTimeout(bufferedEndTimer);
        bufferedEndTimer = undefined;
        nextSeekWasAutomatic = false;
    }

    function canAdvance(video) {
        return config.auto_advance && onPager() && !blocked && !document.hidden && target === video && source &&
            video.currentSrc === source && !scrubbing && !hold && performance.now() - seekAt > 450;
    }

    function cancelNextPlayback() {
        clearTimeout(nextPlaybackTimer);
        nextPlaybackTimer = undefined;
    }

    function continuePlayback(layout, position) {
        cancelNextPlayback();
        const port = layout.scrollport;
        const began = performance.now();
        let observed;
        function startWhenReady() {
            nextPlaybackTimer = undefined;
            const now = performance.now();
            if (now - began > 4600 || !config.auto_advance || blocked ||
                document.hidden || !onPager() || layout.scrollport !== port) return;
            if (Math.abs(port.scrollTop - position) > 24) return;
            if (layout.canMove()) {
                // The slot stays in place when Instagram remounts its card or video.
                const card = layout.currentCard();
                if (card?.hasAttribute('data-ig-browser-sponsored-reel')) return;
                const video = card?.querySelector('video');
                if (video?.currentSrc && video.readyState >= HTMLMediaElement.HAVE_METADATA && layout.cardFor(video) === card) {
                    if (observed?.video !== video || observed.source !== video.currentSrc) {
                        observed = {video, source: video.currentSrc, time: video.currentTime, attempts: 0, lastAttempt: -Infinity};
                    }
                    if (video.ended || !video.paused && Math.abs(video.currentTime - observed.time) > .12) return;
                    if (video.paused && observed.attempts < 2 && now - observed.lastAttempt >= 500) {
                        observed.lastAttempt = now;
                        observed.attempts++;
                        void video.play().catch(() => {});
                    }
                }
            }
            nextPlaybackTimer = setTimeout(startWhenReady, 150);
        }
        nextPlaybackTimer = setTimeout(startWhenReady, 150);
    }

    function advance(video) {
        if (advanceFrame !== undefined || !canAdvance(video)) return;
        const layout = reelLayout();
        const card = layout?.cardFor(video);
        if (!layout?.isCurrent(card) || card.hasAttribute('data-ig-browser-sponsored-reel')) return;
        const href = location.href;
        const previousSource = source;
        const previousGesture = gestureAt;
        advanceFrame = requestAnimationFrame(() => {
            advanceFrame = undefined;
            if (location.href !== href || !canAdvance(video) || source !== previousSource ||
                gestureAt !== previousGesture ||
                !visible(video) || !layout.isCurrent(card) || layout.cardFor(video) !== card) return;
            let next = layout.nextCard(card);
            if (next?.hasAttribute('data-ig-browser-sponsored-reel')) {
                next = layout.nextCard(next);
                if (next?.hasAttribute('data-ig-browser-sponsored-reel')) return;
            }
            const position = layout.positionOf(next);
            if (Number.isFinite(position) && layout.move(card, next, 1)) {
                resetTarget();
                continuePlayback(layout, position);
            }
        });
    }

    function checkBufferedEnd(video) {
        const atEnd = () => {
            const duration = video.duration;
            const buffered = video.buffered;
            const tail = buffered.length - 1;
            return canAdvance(video) && !video.paused && !video.seeking && Number.isFinite(duration) &&
                duration >= .5 && video.currentTime >= duration - .08 && tail >= 0 &&
                buffered.start(tail) <= video.currentTime && buffered.end(tail) >= duration - .08;
        };
        if (bufferedEndTimer !== undefined || !atEnd()) return;
        // Some Instagram streams wait at their buffered end without firing 'ended'.
        const observedTime = video.currentTime;
        const observedGesture = gestureAt;
        bufferedEndTimer = setTimeout(() => {
            bufferedEndTimer = undefined;
            if (gestureAt === observedGesture && performance.now() - observedGesture >= 650 &&
                atEnd() && Math.abs(observedTime - video.currentTime) < .025) advance(video);
        }, 350);
    }

    function looped(video, now) {
        const duration = video.duration;
        const elapsed = (now - lastSampleAt) / 1000;
        const rate = Math.max(.25, video.playbackRate);
        return video.currentTime < lastTime && canAdvance(video) && now - gestureAt >= 700 &&
            Number.isFinite(duration) && duration >= .5 && elapsed >= 0 && elapsed < 1.15 &&
            lastTime >= duration - Math.min(duration * .35, 1.4) &&
            lastTime + elapsed * rate + .45 >= duration && video.currentTime <= Math.min(duration * .35, .85);
    }

    function bind(video) {
        if (target === video && source === video.currentSrc) {
            if (!bar) applyDefaults();
            showBar();
            recordReel();
            return;
        }
        resetTarget();
        target = video;
        source = video.currentSrc;
        before = {};
        lastTime = lastSampleAt = undefined;
        mediaEvents = new AbortController();
        const options = {signal: mediaEvents.signal};
        for (const name of ['pause', 'ratechange', 'volumechange', 'durationchange', 'seeked']) {
            video.addEventListener(name, update, options);
        }
        video.addEventListener('timeupdate', () => {
            update();
            const now = performance.now();
            if (!config.auto_advance || !onPager() || video.seeking) return;
            if (nextSeekWasAutomatic || looped(video, now)) {
                nextSeekWasAutomatic = false;
                advance(video);
            }
            if (target === video) {
                lastTime = video.currentTime;
                lastSampleAt = now;
            }
        }, options);
        video.addEventListener('ended', event => {
            if (event.isTrusted) advance(video);
        }, options);
        video.addEventListener('waiting', () => checkBufferedEnd(video), options);
        video.addEventListener('seeking', () => {
            clearTimeout(bufferedEndTimer);
            bufferedEndTimer = undefined;
            nextSeekWasAutomatic = looped(video, performance.now());
            lastTime = lastSampleAt = undefined;
        }, options);
        video.addEventListener('seeked', () => {
            if (nextSeekWasAutomatic) {
                nextSeekWasAutomatic = false;
                advance(video);
            }
        }, options);
        video.addEventListener('emptied', () => { if (target === video) resetTarget(); }, options);
        seen = new IntersectionObserver(entries => {
            if (entries[0]?.isIntersecting === false) resetTarget();
        });
        seen.observe(video);
        applyDefaults();
        showBar();
        recordReel();
    }

    function onMedia(event) {
        const video = event.target;
        if (blocked || !visible(video, config.auto_advance && onPager())) return;
        if (event.type === 'play' && config.no_autoplay && location.pathname === '/' && video.closest('article,[role="article"]') &&
            !video.controls && trustedVideo !== video && performance.now() - gestureAt > 1000) {
            video.pause();
        }
        bind(video);
    }

    function currentVideo(allowCovered = false) {
        const region = reelLayout()?.scrollport || document.querySelector('main,[role="main"]');
        return Array.from(region?.querySelectorAll('video') || []).slice(0, 16)
            .find(video => visible(video, allowCovered));
    }

    function scheduleScan() {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            if (blocked || document.hidden || !routeOK()) return;
            const video = currentVideo(config.auto_advance && onPager());
            if (video) bind(video);
            else resetTarget();
        });
    }

    function onDown(event) {
        if (!event.isTrusted || blocked) return;
        cancelNextPlayback();
        gestureAt = performance.now();
        if (!event.isPrimary) { restoreHold(); lastTap = undefined; return; }
        if (hold) restoreHold();
        const element = event.target;
        if (!(element instanceof Element)) return;
        if (bar && !bar.contains(element) && !playerRow.hidden) revealControls(false);
        if (element.closest(control)) return;
        const video = document.elementsFromPoint(event.clientX, event.clientY).find(node => node instanceof HTMLVideoElement);
        if (!video || !visible(video)) return;
        trustedVideo = video;
        if (!config.fast_hold || event.button !== 0 || !event.isPrimary || video.paused ||
            page.gestures?.claimReelHold(event.clientX)) return;
        const candidate = {video, id: event.pointerId, x: event.clientX, y: event.clientY, rate: video.playbackRate};
        candidate.timer = setTimeout(() => {
            if (hold !== candidate || !visible(video) || blocked) return;
            video.playbackRate = 2;
            holdPlayed = true;
        }, 220);
        hold = candidate;
    }

    function onMove(event) {
        if (hold?.id !== event.pointerId) return;
        if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) restoreHold();
    }

    function blockDoubleTap(event) {
        if (!config.no_double_like || !event.isTrusted || blocked || event.detail < 1) return;
        const element = event.target;
        if (!(element instanceof HTMLVideoElement) || element.controls || !visible(element) ||
            event.sourceCapabilities?.firesTouchEvents && !getComputedStyle(element).touchAction.includes('manipulation') ||
            !element.closest('article,[role="article"]') ||
            !element.closest('article,[role="article"]').querySelector('[aria-label="Like" i]')) return;
        const now = performance.now();
        const double = lastTap?.video === element && now - lastTap.at < 350 &&
            Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 24;
        lastTap = {video: element, at: now, x: event.clientX, y: event.clientY};
        if (double || event.type === 'dblclick') {
            lastTap = undefined;
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }

    function storyVisible(element) {
        if (!element?.isConnected || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight &&
            rect.left < innerWidth && getComputedStyle(element).visibility === 'visible';
    }

    function storyControl(root, label) {
        const matches = Array.from(root.querySelectorAll('button,[role="button"]')).slice(0, 48).filter(node => {
            const name = node.getAttribute('aria-label') || node.querySelector('svg[aria-label]')?.getAttribute('aria-label');
            return label.test(name || '') && storyVisible(node) && !node.disabled &&
                !node.closest('[contenteditable],form,[role="menu"]');
        });
        return matches.length === 1 ? matches[0] : null;
    }

    function storyProgress(root) {
        const progress = Array.from(root.querySelectorAll('[role="progressbar"][aria-valuenow]')).slice(0, 24)
            .filter(node => storyVisible(node) && node.hasAttribute('aria-valuenow') &&
                +node.getAttribute('aria-valuenow') > 0 &&
                +node.getAttribute('aria-valuenow') < +(node.getAttribute('aria-valuemax') || 100));
        return progress.length === 1 ? progress[0] : null;
    }

    function stopStory() {
        storyHold?.remove();
        storyHold = undefined;
        storyObserver?.disconnect();
        storyObserver = storyRoot = undefined;
        cancelAnimationFrame(storyFrame);
        storyFrame = undefined;
    }

    function syncStory() {
        storyFrame = undefined;
        if (!storyPath() || !config.story_hold || blocked || document.hidden) {
            stopStory();
            return;
        }
        const root = document.querySelector('main,[role="main"]') || document.body;
        if (!root) return;
        if (storyRoot !== root) {
            storyObserver?.disconnect();
            storyRoot = root;
            storyObserver = new MutationObserver(records => {
                if (storyFrame === undefined && records.some(record =>
                    record.attributeName !== 'aria-valuenow' || !storyHold)) {
                    storyFrame = requestAnimationFrame(syncStory);
                }
            });
            storyObserver.observe(root, {childList: true, subtree: true, attributes: true,
                attributeFilter: ['aria-label', 'aria-hidden', 'aria-valuenow', 'disabled']});
        }
        const pauseLabel = /^(?:pause|pause story)$/i;
        const pause = storyControl(root, pauseLabel);
        const progress = storyProgress(root);
        const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        const dialog = top?.closest('[role="dialog"],[aria-modal="true"],[role="menu"]');
        if (!pause || !progress || dialog && !dialog.contains(pause)) {
            storyHold?.remove();
            storyHold = undefined;
            return;
        }
        if (storyHold) return;
        storyHold = makeButton('Hold story', () => {
            const current = storyControl(root, pauseLabel);
            const meter = storyProgress(root);
            if (!current || !meter || !storyPath() || blocked) return;
            const route = location.href;
            const before = meter.getAttribute('aria-valuenow');
            current.click();
            storyHold?.remove();
            storyHold = undefined;
            setTimeout(() => {
                if (lifetimeEnded() || location.href !== route || blocked) return;
                const playing = storyControl(root, /^(?:play|play story|resume story)$/i);
                if (!playing || meter !== storyProgress(root) ||
                    Math.abs(+meter.getAttribute('aria-valuenow') - +before) > 4) stopStory();
            }, 240);
        });
        Object.assign(storyHold.style, {position: 'fixed', insetInlineEnd: '12px', bottom: '72px', zIndex: '2147483000'});
        document.body?.append(storyHold);
    }

    const lifetimeEnded = () => page.signal.aborted;

    let documentRoute;
    function attach() {
        listeners = new AbortController();
        const options = {capture: true, passive: true, signal: listeners.signal};
        for (const name of ['play', 'playing', 'loadedmetadata']) document.addEventListener(name, onMedia, options);
        document.addEventListener('pointerdown', onDown, options);
        for (const type of ['touchstart', 'wheel']) {
            document.addEventListener(type, event => {
                if (!event.isTrusted || !config.auto_advance || !reelLayout()?.scrollport) return;
                cancelNextPlayback();
                gestureAt = performance.now();
            }, options);
        }
        document.addEventListener('pointermove', onMove, options);
        for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, restoreHold, options);
        document.addEventListener('dblclick', blockDoubleTap, {...options, passive: false});
        document.addEventListener('click', event => {
            blockDoubleTap(event);
            const tap = suppressedTap;
            suppressedTap = undefined;
            if (tap && event.isTrusted && performance.now() - tap.at < 350 &&
                (event.target === tap.video || document.elementsFromPoint(event.clientX, event.clientY).includes(tap.video))) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        }, {...options, passive: false});
        document.addEventListener('scrollend', scheduleScan, options);
    }

    function sync(value) {
        if (config.auto_advance !== value.auto_advance) {
            cancelAdvance();
            cancelNextPlayback();
            lastTime = lastSampleAt = undefined;
        }
        config = value;
        blocked = value.suspended === true;
        if (blocked) {
            cancelNextPlayback();
            resetTarget();
        }
        if (documentRoute !== location.href) {
            resetTarget();
            if (!onPager()) cancelNextPlayback();
            documentRoute = location.href;
            trustedVideo = lastReel = lastTap = undefined;
            seekAt = -Infinity;
        }
        const watchingPlayback = config.video_controls || config.fast_hold || config.no_double_like ||
            config.no_autoplay && location.pathname === '/' || config.auto_advance && onPager() ||
            config.reel_counter && window.__igBrowserTabNavigation?.isReels();
        if (routeOK() && watchingPlayback) {
            if (!listeners) attach();
            applyDefaults();
            scheduleScan();
        } else {
            listeners?.abort();
            listeners = undefined;
            resetTarget();
        }
        syncStory();
    }

    function suspend(value) {
        config = {...config, suspended: value};
        blocked = value;
        if (value) {
            cancelNextPlayback();
            resetTarget();
        } else if (listeners) scheduleScan();
        syncStory();
    }

    page.player = {
        suspend,
        toggle() {
            if (blocked || page.settings.suspended || !routeOK() || document.hidden) return false;
            const video = target && visible(target) ? target : currentVideo();
            if (!video) return false;
            trustedVideo = video;
            gestureAt = performance.now();
            if (video.paused) void video.play().catch(() => {});
            else video.pause();
            return true;
        }
    };
    page.onChange(sync);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            cancelNextPlayback();
            resetTarget();
        } else if (listeners) scheduleScan();
        syncStory();
    }, {signal: page.signal});
    page.onStop(() => {
        listeners?.abort();
        cancelAnimationFrame(frame);
        cancelNextPlayback();
        resetTarget();
        stopStory();
        playerStyle?.remove();
    });
})();
