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
    let storyHold;
    let scrubbing = false;
    let hold;
    let holdPlayed = false;
    let gestureAt = -Infinity;
    let lastTime;
    let lastSampleAt;
    let storyRoot;
    let storyObserver;
    let storyFrame;
    let lastReel;
    let source;
    let advanceTimer;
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

    function update() {
        if (!bar || !target) return;
        if (!scrubbing) seek.value = String(target.currentTime);
        seek.max = Number.isFinite(target.duration) ? String(target.duration) : '0';
        seek.disabled = target.seekable.length === 0 || !Number.isFinite(target.duration);
        caption(time, elapsed(target.currentTime) + ' / ' + elapsed(target.duration));
        caption(play, target.paused ? 'Play' : 'Pause');
        caption(rateButton, target.playbackRate + '×');
        caption(sound, target.muted ? 'Unmute' : 'Mute');
        caption(repeat, target.loop ? 'Loop on' : 'Loop off');
        repeat.setAttribute('aria-pressed', String(target.loop));
    }

    function remember(key, value) {
        if (!config.save_playback || page.generation === undefined) return;
        window.igBrowserSignals?.postMessage(JSON.stringify({
            kind: 'playback', href: location.href, generation: page.generation, key, value
        }));
    }

    function makeButton(name, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', name);
        button.textContent = name;
        button.addEventListener('click', event => {
            if (event.isTrusted) action();
        });
        Object.assign(button.style, {
            minHeight: '44px', padding: '4px 8px', color: 'inherit', background: '#252a31',
            border: 'none', borderRadius: '6px', fontSize: 'inherit', whiteSpace: 'nowrap'
        });
        return button;
    }

    function makeBar() {
        bar = document.createElement('div');
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', 'Video controls');
        bar.setAttribute('data-ig-browser-player', '');
        Object.assign(bar.style, {
            position: 'fixed', zIndex: '2147483000', insetInline: '8px',
            bottom: '116px', marginInline: 'auto', maxWidth: '420px', background: '#15191f',
            color: '#fff', font: '14px system-ui', padding: '4px 8px', borderRadius: '8px'
        });
        const row = document.createElement('div');
        Object.assign(row.style, {display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap'});
        play = makeButton('Play or pause', () => {
            if (!target) return;
            gestureAt = performance.now();
            trustedVideo = target;
            if (target.paused) void target.play().catch(() => {});
            else target.pause();
        });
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
            update();
        });
        repeat = makeButton('Loop video', () => {
            if (!target) return;
            setOverride('loop', !target.loop);
            remember('video_repeat', target.loop ? 'loop' : 'once');
            update();
        });
        time = document.createElement('span');
        seek = document.createElement('input');
        seek.type = 'range';
        seek.min = '0';
        seek.step = '.1';
        seek.setAttribute('aria-label', 'Video position');
        seek.style.width = '100%';
        seek.addEventListener('pointerdown', event => {
            if (event.isTrusted) scrubbing = true;
        });
        for (const type of ['pointerup', 'pointercancel', 'blur']) seek.addEventListener(type, () => { scrubbing = false; });
        seek.addEventListener('input', event => {
            if (!event.isTrusted || !target || seek.disabled) return;
            const value = Number(seek.value);
            for (let i = 0; i < target.seekable.length; i++) {
                if (value >= target.seekable.start(i) && value <= target.seekable.end(i)) {
                    target.currentTime = value;
                    gestureAt = performance.now();
                    break;
                }
            }
        });
        const volume = makeButton('Change video volume', () => {
            if (!target) return;
            const level = (Math.round(target.volume * 4) + 1) % 5 * 25;
            setOverride('volume', level / 100);
            if (Math.abs(target.volume - level / 100) < .01) remember('video_volume', String(level));
            else caption(volume, 'Use device volume');
        });
        volume.textContent = 'Volume';
        row.append(play, rateButton, sound, volume, repeat, time);
        bar.append(seek, row);
        document.body?.append(bar);
    }

    function showBar() {
        if (!target || !config.video_controls || blocked || nativeSeek(target) || !visible(target)) {
            bar?.remove();
            bar = null;
            return;
        }
        if (!bar) makeBar();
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
        bar?.remove();
        bar = null;
        scrubbing = false;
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
        clearTimeout(advanceTimer);
        advanceTimer = undefined;
    }

    function canAdvance(video) {
        return config.auto_advance && onPager() && !blocked && !document.hidden && target === video && source &&
            video.currentSrc === source && !scrubbing && !hold && performance.now() - gestureAt >= 1100;
    }

    function advance(video) {
        if (advanceTimer !== undefined || !canAdvance(video) || video.seeking || !visible(video)) return;
        const layout = reelLayout();
        const card = layout?.cardFor(video);
        const next = card?.nextElementSibling;
        const nextVideo = next?.querySelector('video');
        if (!card || !nextVideo || layout.cardFor(nextVideo) !== next ||
            card.hasAttribute('data-ig-browser-sponsored-reel') || next.hasAttribute('data-ig-browser-sponsored-reel')) return;
        const href = location.href;
        const previousSource = source;
        const previousId = reelId(card);
        let retries = 0;
        function move() {
            advanceTimer = undefined;
            if (location.href !== href || !canAdvance(video) || !visible(video) || video.seeking ||
                video.currentSrc !== previousSource || card.nextElementSibling !== next ||
                layout.cardFor(nextVideo) !== next || !layout.settled() ||
                next.hasAttribute('data-ig-browser-sponsored-reel')) return;
            const nextId = reelId(next);
            if (previousId && nextId === previousId) return;
            const identified = nextVideo.currentSrc && nextVideo.currentSrc !== previousSource &&
                (nextVideo.readyState >= HTMLMediaElement.HAVE_METADATA || !!nextId);
            if (identified) {
                if (layout.move(card, next, 1)) {
                    resetTarget();
                    scheduleScan();
                }
            } else if (retries++ < 2) {
                advanceTimer = setTimeout(move, 200);
            }
        }
        move();
    }

    function looped(video, now) {
        const duration = video.duration;
        const elapsed = (now - lastSampleAt) / 1000;
        const rate = Math.max(.25, video.playbackRate);
        return video.currentTime < lastTime && canAdvance(video) && Number.isFinite(duration) && duration >= 1 &&
            elapsed >= 0 && elapsed < .85 && lastTime >= duration - Math.min(duration / 3, 1.2) &&
            lastTime + elapsed * rate + .35 >= duration && video.currentTime <= Math.min(duration / 3, .7);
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
            if (looped(video, now)) advance(video);
            if (target === video) {
                lastTime = video.currentTime;
                lastSampleAt = now;
            }
        }, options);
        video.addEventListener('ended', event => {
            if (event.isTrusted) advance(video);
        }, options);
        video.addEventListener('seeking', () => {
            cancelAdvance();
            if (!looped(video, performance.now())) lastTime = lastSampleAt = undefined;
        }, options);
        video.addEventListener('seeked', () => {
            if (looped(video, performance.now())) {
                lastTime = lastSampleAt = undefined;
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
        gestureAt = performance.now();
        if (!event.isPrimary) { restoreHold(); lastTap = undefined; return; }
        if (hold) restoreHold();
        const element = event.target;
        if (!(element instanceof Element) || element.closest(control)) return;
        const video = document.elementsFromPoint(event.clientX, event.clientY).find(node => node instanceof HTMLVideoElement);
        if (!video || !visible(video)) return;
        trustedVideo = video;
        if (!config.fast_hold || event.button !== 0 || !event.isPrimary || video.paused) return;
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
        for (const type of ['keydown', 'touchstart', 'wheel']) {
            document.addEventListener(type, event => {
                if (event.isTrusted && config.auto_advance && reelLayout()?.scrollport) gestureAt = performance.now();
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
            lastTime = lastSampleAt = undefined;
        }
        config = value;
        blocked = value.suspended === true;
        if (blocked) resetTarget();
        if (documentRoute !== location.href) {
            resetTarget();
            documentRoute = location.href;
            trustedVideo = lastReel = lastTap = undefined;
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
        if (value) resetTarget();
        else if (listeners) scheduleScan();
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
        if (document.hidden) resetTarget();
        else if (listeners) scheduleScan();
        syncStory();
    }, {signal: page.signal});
    page.onStop(() => {
        listeners?.abort();
        cancelAnimationFrame(frame);
        resetTarget();
        stopStory();
    });
})();
