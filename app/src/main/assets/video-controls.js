(() => {
    'use strict';
    const page = window.__igBrowserPage;
    if (!page || page.player) return;

    const editor = 'input,textarea,select,[contenteditable],[role="textbox"]';
    const playerControl = 'button,a[href],[role="button"],[role="link"]';
    const blockedSurface = '[role="slider"],[data-ig-browser-player],' + editor;
    const dialogShell = '[role="dialog"],[role="menu"],[aria-modal="true"]';
    const sitePlayer = '[aria-label="Video player" i]';
    // A conversation holds shared Reels and other video, so the thread is a player surface too.
    const routeOK = () => /^(?:\/$|\/(?:p|reels?|tv|explore)(?:\/|$)|\/[a-z0-9._]+\/(?:reel|p)\/|\/direct\/t\/[\w.%-]+\/?)/i.test(location.pathname);
    const storyPath = () => /^\/stories\/[^/]+\/[^/]+\/?$/.test(location.pathname);
    const speedSteps = [.5, .75, 1, 1.25, 1.5, 1.75, 2];
    const reelLayout = () => window.__igBrowserReelLayout;
    const onPager = () => window.__igBrowserTabNavigation?.isReelPager() === true;
    const onReel = () => window.__igBrowserTabNavigation?.isReels() === true;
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
    let volume;
    let playerHost;
    let playerStyle;
    let playerRow;
    let utilityRow;
    let cleanButton;
    let collapseButton;
    let volumeHint;
    let columnHeight;
    let cleanView = false;
    let collapsed = false;
    let hiddenChrome = [];
    let columnObserver;
    let storyHold;
    let scrubbing = false;
    let seekPointer;
    let hold;
    let speedBadge;
    let progressFrame;
    let lastProgress = -1;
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
        // A covering dialog hides the Reel, unless the Reel is open inside it.
        const shell = top?.closest(dialogShell);
        if (!top || shell && !shell.contains(video)) return false;
        if (card) return layout.isCurrent(card) && card.contains(top);
        if (hits.slice(0, 10).includes(video) || top.closest(sitePlayer)?.contains(video)) return true;
        // Instagram's tap layer can cover the picture while the player is still the surface.
        const box = top.getBoundingClientRect();
        return top !== video && (video.parentElement?.contains(top) || sharesSurface(video, top)) &&
            box.width >= rect.width * .8 && box.height >= rect.height * .8;
    }

    // A Reel opened from a shared message puts Instagram's tap layer beside the video rather than
    // inside it, so the two share a surface ancestor instead of a parent-child link.
    function sharesSurface(video, node) {
        for (let scope = video.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
            if (!scope.contains(node)) continue;
            const box = scope.getBoundingClientRect();
            const frame = video.getBoundingClientRect();
            return box.width >= frame.width * .8 && box.height >= frame.height * .8;
        }
        return false;
    }

    function visibleArea(video) {
        const rect = video.getBoundingClientRect();
        return Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) *
            Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
    }

    function videoUnder(x, y, element) {
        const direct = document.elementsFromPoint(x, y).find(node => node instanceof HTMLVideoElement);
        if (direct) return direct;
        const player = element?.closest(sitePlayer);
        const inPlayer = player?.querySelector('video');
        if (inPlayer) return inPlayer;
        const current = reelLayout()?.currentCard()?.querySelector('video');
        if (current) return current;
        const region = document.querySelector('main,[role="main"]') || document.body;
        let best = null;
        let bestArea = 0;
        for (const node of Array.from(region?.querySelectorAll('video') || []).slice(0, 24)) {
            if (!node.isConnected || node.controls) continue;
            const bounds = node.getBoundingClientRect();
            if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue;
            const area = visibleArea(node);
            if (area > bestArea) {
                best = node;
                bestArea = area;
            }
        }
        return best;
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
        repeat: '<path d="M17 2.5 21 6.5 17 10.5"/><path d="M3 12.5V11a4 4 0 0 1 4-4h14"/>' +
            '<path d="M7 21.5 3 17.5 7 13.5"/><path d="M21 11.5V13a4 4 0 0 1-4 4H3"/>',
        eye: '<path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
        eyeOff: '<path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>' +
            '<path d="M3 3l18 18"/>',
        chevronDown: '<path d="M6 9l6 6 6-6"/>',
        chevronUp: '<path d="M6 15l6-6 6 6"/>'
    };

    function setIcon(node, name, label) {
        if (node.dataset.icon !== name) {
            node.dataset.icon = name;
            node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
                'stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">' + icons[name] + '</svg>';
        }
        if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
    }

    function updateProgress() {
        // Instagram can re-render the info column and drop our row; re-attach on the next frame.
        if (bar && !bar.isConnected) {
            detachBar();
            if (target && !blocked && config.video_controls) scheduleScan();
            return;
        }
        if (!bar?.isConnected || !target) return;
        const duration = Number.isFinite(target.duration) ? target.duration : 0;
        const position = scrubbing ? seek.valueAsNumber : target.currentTime;
        const progress = duration > 0 ? Math.max(0, Math.min(1000, Math.round(position / duration * 1000))) : 0;
        if (progress !== lastProgress) {
            lastProgress = progress;
            bar.style.setProperty('--ig-video-played', progress / 10 + '%');
        }
        if (Number(seek.max) !== duration) seek.max = String(duration);
        if (!scrubbing && Math.abs(seek.valueAsNumber - position) >= .05) seek.valueAsNumber = position;
        caption(time, elapsed(position) + ' / ' + elapsed(duration));
    }

    function scheduleProgress() {
        if (!bar?.isConnected || progressFrame !== undefined) return;
        progressFrame = requestAnimationFrame(() => {
            progressFrame = undefined;
            updateProgress();
        });
    }

    function update() {
        if (!bar?.isConnected || !target) return;
        seek.disabled = target.seekable.length === 0 || !Number.isFinite(target.duration) || target.duration <= 0;
        updateProgress();
        setIcon(play, target.paused ? 'play' : 'pause', target.paused ? 'Play' : 'Pause');
        setIcon(sound, target.muted ? 'mute' : 'sound', target.muted ? 'Unmute' : 'Mute');
        caption(rateButton, target.playbackRate + '×');
        rateButton.setAttribute('aria-label', 'Video playback speed · ' + target.playbackRate + '×');
        caption(volume, Math.round(target.volume * 100) + '%');
        if (volumeHint) volume.setAttribute('title', volumeHint);
        setIcon(repeat, 'repeat', target.loop ? 'Repeat · On' : 'Repeat · Off');
        if (repeat.getAttribute('aria-pressed') !== String(target.loop)) repeat.setAttribute('aria-pressed', String(target.loop));
    }

    function remember(key, value) {
        if (!config.save_playback || page.generation === undefined) return;
        window.igBrowserSignals?.postMessage(JSON.stringify({
            kind: 'playback', href: location.href, generation: page.generation, key, value
        }));
    }

    // The story hold button keeps its own pill styling; it is not a player control.
    function makeStoryButton(name, action) {
        const button = makeButton(name, action);
        button.setAttribute('data-player-story-hold', '');
        return button;
    }

    function makeButton(name, action, icon) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', name);
        if (icon) setIcon(button, icon, name);
        else button.textContent = name;
        activate(button, action);
        return button;
    }

    // A compact text control for values such as the speed and volume levels.
    function makeValue(name, action, text) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('data-player-value', '');
        button.setAttribute('aria-label', name);
        button.textContent = text;
        activate(button, action);
        return button;
    }

    // Run on the first tap, never focus or leave a pressed state behind, and never
    // pass the press on to Instagram's own navigation handlers.
    function activate(button, action) {
        let press;
        const release = () => { press = undefined; };
        // A tap runs the action exactly once, on the click the WebView still fires for touch.
        // Acting on pointerup as well made every control run twice and cancel itself out.
        button.addEventListener('pointerdown', event => {
            if (!event.isTrusted || !event.isPrimary || event.button > 0) return;
            press = {id: event.pointerId, x: event.clientX, y: event.clientY};
            event.preventDefault();
            event.stopPropagation();
        }, {capture: true, passive: false});
        button.addEventListener('pointermove', event => {
            if (!press || event.pointerId !== press.id) return;
            if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 14) release();
        }, {capture: true, passive: true});
        button.addEventListener('pointerup', event => {
            if (!press || event.pointerId !== press.id) return;
            release();
            event.preventDefault();
            event.stopPropagation();
            button.blur();
        }, {capture: true, passive: false});
        button.addEventListener('pointercancel', release, {capture: true, passive: true});
        button.addEventListener('lostpointercapture', release, {capture: true, passive: true});
        button.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            action();
        });
        button.addEventListener('click', event => {
            event.stopPropagation();
            event.preventDefault();
            action();
        });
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
                display:flex; flex-direction:column; width:100%; box-sizing:border-box;
                color:#fff; font:12px/1.1 system-ui,sans-serif; pointer-events:none;
                text-shadow:0 1px 2px #0009; margin-block-start:3px;
            }
            /* Fallback placement over the video when no Reel info column exists. */
            [data-ig-browser-player][data-overlay] {
                position:absolute; z-index:4; inset-inline:10px; bottom:var(--ig-video-inset, 0px);
                width:auto; padding:0 3px; isolation:isolate;
            }
            [data-ig-browser-player][data-overlay][data-reel] { inset-inline-end:58px; }
            [data-ig-browser-player] [hidden] { display:none !important; }
            /* The utility strip keeps reachable buttons when the row or the chrome is hidden. */
            [data-ig-browser-player] [data-player-utility] { display:flex; align-items:center; gap:1px; }
            [data-ig-browser-player] [data-player-utility] button:last-child { margin-inline-start:auto; }
            [data-ig-browser-player][data-collapsed] input[type="range"],
            [data-ig-browser-player][data-collapsed] [data-player-row] { display:none; }
            [data-ig-browser-player][data-clean] {
                position:fixed; z-index:2147483000; left:50%; bottom:76px; transform:translateX(-50%);
                width:auto; padding:0 4px;
            }
            /* In clean view only the eye remains, and it sits where Instagram's Like button was. */
            [data-ig-browser-player][data-clean] [data-player-utility] { transform:none; }
            [data-ig-browser-player][data-clean] [data-player-utility] button:last-child { display:none; }
            [data-ig-browser-player][data-clean] input[type="range"],
            [data-ig-browser-player][data-clean] [data-player-row] { display:none; }
            [data-ig-browser-player] button {
                display:inline-grid; place-items:center; width:34px; height:34px; padding:0; color:inherit;
                pointer-events:auto; border:0; background:transparent; border-radius:17px; cursor:pointer;
                margin:0; touch-action:manipulation; text-shadow:inherit; -webkit-tap-highlight-color:transparent;
                -webkit-user-select:none; user-select:none; -webkit-appearance:none; font:inherit; color:inherit;
            }
            [data-ig-browser-player] button:active { background:#ffffff2b; }
            [data-ig-browser-player] button:focus-visible, [data-ig-browser-player] input:focus-visible {
                outline:2px solid #ffffffb0; outline-offset:-2px;
            }
            [data-ig-browser-player] button svg { width:19px; height:19px; }
            [data-ig-browser-player] button[aria-pressed="false"] svg { opacity:.52; }
            [data-ig-browser-player] [data-player-row] { display:flex; align-items:center; gap:1px; }
            [data-ig-browser-player] [data-player-time] {
                margin-inline:3px auto 2px; white-space:nowrap; font-size:11px; min-width:66px;
                font-variant-numeric:tabular-nums; color:#ffffffdb;
            }
            [data-ig-browser-player] [data-player-value] {
                display:inline-grid; place-items:center; width:auto; min-width:32px; height:34px;
                padding:0 7px; border-radius:17px; font-variant-numeric:tabular-nums;
            }
            [data-ig-browser-player] input[type="range"] {
                display:block; appearance:none; background:transparent; pointer-events:none; touch-action:none;
                box-sizing:border-box; margin:0; padding:0; width:100%; height:15px; cursor:pointer;
            }
            [data-ig-browser-player] input[type="range"]:enabled { pointer-events:auto; }
            [data-ig-browser-player] input[type="range"]::-webkit-slider-runnable-track {
                height:2px; border-radius:1px; background:linear-gradient(to right,
                    #fff 0 var(--ig-video-played, 0%), #ffffff40 var(--ig-video-played, 0%) 100%);
            }
            [data-ig-browser-player] input[type="range"]::-webkit-slider-thumb {
                appearance:none; width:10px; height:10px; border-radius:50%; margin-top:-4px; background:#fff;
            }
            [data-ig-browser-player] input[type="range"]:disabled { opacity:.4; pointer-events:none; }
            [data-player-story-hold] {
                min-height:44px !important; width:auto !important; height:auto !important;
                padding:4px 10px !important; border-radius:8px !important; color:#fff !important;
                background:#1c1f24e6 !important; font:600 12px/1.2 system-ui,sans-serif !important;
                text-shadow:none !important; white-space:nowrap !important;
            }
            [data-ig-browser-speed-hold] {
                position:fixed; z-index:2147483000; transform:translateX(-50%); pointer-events:none;
                border-radius:18px; padding:5px 11px; color:#fff; background:#171717b8;
                font:600 13px system-ui,sans-serif;
            }
        `;
        (document.head || document.documentElement).append(playerStyle);
    }
    function makeBar() {
        installPlayerStyle();
        bar = document.createElement('div');
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', 'Video controls');
        bar.setAttribute('data-ig-browser-player', '');
        // Keep the bar's own gestures away from Instagram's player and pager.
        for (const name of ['click', 'pointerdown', 'pointerup', 'pointercancel', 'pointermove',
            'touchstart', 'touchend', 'touchcancel', 'touchmove']) {
            bar.addEventListener(name, event => event.stopPropagation(), {passive: true});
        }
        seek = document.createElement('input');
        seek.type = 'range';
        seek.min = '0';
        seek.step = '.1';
        seek.setAttribute('aria-label', 'Video position');
        seek.addEventListener('pointerdown', event => {
            if (!event.isTrusted || !event.isPrimary || event.button !== 0 || !target || seek.disabled || scrubbing) return;
            scrubbing = true;
            seekPointer = event.pointerId;
            // Capture the drag so it keeps seeking even when the finger leaves the bar.
            try { seek.setPointerCapture(event.pointerId); } catch (_) {}
            updateProgress();
        });
        seek.addEventListener('pointerup', event => {
            if (!scrubbing || event.pointerId !== seekPointer) return;
            event.preventDefault();
            finishSeek(true);
        });
        seek.addEventListener('pointercancel', event => {
            if (event.pointerId === seekPointer) finishSeek(false);
        });
        seek.addEventListener('lostpointercapture', event => {
            if (event.pointerId === seekPointer) finishSeek(false);
        });
        seek.addEventListener('blur', () => finishSeek(false));
        seek.addEventListener('contextmenu', event => {
            event.preventDefault();
            event.stopPropagation();
        }, {capture: true});
        seek.addEventListener('input', event => {
            if (!event.isTrusted || !target || seek.disabled) return;
            if (scrubbing) scheduleProgress();
            else commitSeek();
        });
        seek.addEventListener('change', event => {
            if (!event.isTrusted || !target || seek.disabled) return;
            // The native slider can finish without a pointerup this handler sees.
            if (scrubbing) finishSeek(true);
            else commitSeek();
        });
        playerRow = document.createElement('div');
        playerRow.setAttribute('data-player-row', '');
        play = makeButton('Play or pause', () => {
            if (!target) return;
            gestureAt = performance.now();
            trustedVideo = target;
            if (target.paused) void target.play().catch(() => {});
            else target.pause();
            update();
        }, 'play');
        time = document.createElement('span');
        time.setAttribute('data-player-time', '');
        time.setAttribute('aria-hidden', 'true');
        sound = makeButton('Mute or unmute video', () => {
            if (!target) return;
            setOverride('muted', !target.muted);
            remember('video_sound', target.muted ? 'mute' : 'unmute');
            update();
        }, 'sound');
        rateButton = makeValue('Video playback speed', () => {
            if (!target) return;
            const next = speedSteps[(speedSteps.indexOf(target.playbackRate) + 1) % speedSteps.length];
            setOverride('playbackRate', next);
            remember('video_speed', String(next));
            update();
        }, '1×');
        volume = makeValue('Change video volume', () => {
            if (!target) return;
            const level = (Math.round(target.volume * 4) + 1) % 5 * 25;
            setOverride('volume', level / 100);
            const applied = Math.abs(target.volume - level / 100) < .01;
            // Instagram can own the gain; keep the value honest when it does.
            volumeHint = applied ? undefined : 'Use device volume';
            if (applied) remember('video_volume', String(level));
            update();
        }, '100%');
        repeat = makeButton('Loop video', () => {
            if (!target) return;
            setOverride('loop', !target.loop);
            remember('video_repeat', target.loop ? 'loop' : 'once');
            update();
        }, 'repeat');
        repeat.setAttribute('aria-pressed', 'false');
        cleanButton = makeButton('Hide the Reel interface', () => setCleanView(!cleanView), 'eye');
        cleanButton.setAttribute('aria-pressed', 'false');
        collapseButton = makeButton('Collapse the video controls', () => setCollapsed(!collapsed), 'chevronDown');
        // These two stay reachable even when the rest of the row is hidden.
        utilityRow = document.createElement('div');
        utilityRow.setAttribute('data-player-utility', '');
        utilityRow.append(cleanButton, collapseButton);
        playerRow.append(play, time, sound, rateButton, volume, repeat);
        bar.append(seek, playerRow, utilityRow);
    }

    // The eye hides Instagram's own chrome for the current Reel: no username, caption, audio,
    // actions or player controls, just the video and the eye itself to bring them back.
    const named = node => ((node.getAttribute('aria-label') || node.getAttribute('title') ||
        node.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '') || '').trim();

    function reelActionColumn(card) {
        const actions = [...card.querySelectorAll('[role="button"],button')].filter(node => {
            const bounds = node.getBoundingClientRect();
            if (bounds.width < 12 || bounds.bottom < 0 || bounds.top > innerHeight) return false;
            return /^(?:like|unlike|comment|share|more\b)/i.test(named(node));
        });
        if (actions.length < 2) return null;
        let node = actions[0];
        while (node && node !== card && !actions.slice(1).every(other => node.contains(other))) node = node.parentElement;
        return node && node !== card ? node : null;
    }

    // The eye takes the place of Instagram's Like button, so a mis-tap in the action column
    // restores the interface instead of acting on the Reel.
    function placeEye(card) {
        const like = [...card.querySelectorAll('[role="button"],button')].find(node =>
            /^like\b|^unlike\b/i.test(named(node)) && node.getBoundingClientRect().width > 12);
        const box = like ? like.getBoundingClientRect() : reelActionColumn(card)?.getBoundingClientRect();
        if (!box || !box.width) {
            // Nothing to swap with; the eye floats clear of the system gesture area instead.
            bar.style.left = '';
            bar.style.top = '';
            bar.style.bottom = '';
            return;
        }
        bar.style.left = Math.round(box.left + box.width / 2 - 17) + 'px';
        bar.style.top = Math.round(box.top) + 'px';
        bar.style.bottom = 'auto';
    }

    // Idempotent: re-hiding the same nodes on every media event would flash Instagram's chrome
    // back into view between the restore and the hide.
    function hideChrome(card) {
        const next = [reelInfoColumn(target), reelActionColumn(card)].filter(Boolean);
        if (next.length === hiddenChrome.length && next.every((node, index) => node === hiddenChrome[index])) return;
        restoreChrome();
        hiddenChrome = next;
        for (const node of hiddenChrome) node.style.display = 'none';
    }

    function restoreChrome() {
        for (const node of hiddenChrome) node.style.removeProperty('display');
        hiddenChrome = [];
    }

    function setCleanView(value) {
        cleanView = value && !!target && !page.reelView?.active;
        if (cleanButton) {
            setIcon(cleanButton, cleanView ? 'eyeOff' : 'eye', cleanView ? 'Show the Reel interface' : 'Hide the Reel interface');
            cleanButton.setAttribute('aria-pressed', String(cleanView));
            cleanButton.blur();
        }
        if (!cleanView) {
            restoreChrome();
            showBar();
            return;
        }
        const card = reelLayout()?.cardFor(target);
        if (!card) { cleanView = false; return; }
        // Move the bar out of the hidden column so the eye stays reachable over the video.
        bar.removeAttribute('data-overlay');
        bar.setAttribute('data-clean', '');
        bar.style.removeProperty('--ig-video-inset');
        playerHost = undefined;
        columnHeight = undefined;
        document.body?.append(bar);
        hideChrome(card);
        placeEye(card);
    }

    function setCollapsed(value) {
        collapsed = value;
        if (collapseButton) {
            setIcon(collapseButton, collapsed ? 'chevronUp' : 'chevronDown',
                collapsed ? 'Expand the video controls' : 'Collapse the video controls');
            collapseButton.setAttribute('aria-pressed', String(collapsed));
            collapseButton.blur();
        }
        bar?.toggleAttribute('data-collapsed', collapsed);
    }

        function finishSeek(commit) {
        if (!scrubbing) return;
        scrubbing = false;
        seekPointer = undefined;
        if (document.activeElement === seek) seek.blur();
        if (commit) commitSeek();
        updateProgress();
    }

    function commitSeek() {
        if (!target || source !== target.currentSrc || !bar?.isConnected || seek.disabled) return;
        const value = seek.valueAsNumber;
        const ranges = target.seekable;
        let nearest;
        for (let i = 0; i < ranges.length; i++) {
            const position = Math.max(ranges.start(i), Math.min(value, ranges.end(i)));
            if (nearest === undefined || Math.abs(position - value) < Math.abs(nearest - value)) nearest = position;
            if (nearest === value) break;
        }
        if (nearest === undefined || Math.abs(target.currentTime - nearest) < .05) return;
        seekAt = gestureAt = performance.now();
        target.currentTime = nearest;
    }

    function detachBar() {
        cancelAnimationFrame(progressFrame);
        progressFrame = undefined;
        columnObserver?.disconnect();
        columnObserver = undefined;
        finishSeek(false);
        restoreChrome();
        bar?.remove();
        if (columnHeight) {
            columnHeight.style.maxHeight = '';
            columnHeight = undefined;
        }
        playerHost?.removeAttribute('data-ig-browser-video-host');
        playerHost = undefined;
        scrubbing = false;
        volumeHint = undefined;
    }

    // The controls join Instagram's info column so they read as part of the interface. Anchor on the
    // username, caption or audio row; the audio link is missing on some Reels.
    function reelInfoColumn(video) {
        const card = reelLayout()?.cardFor(video);
        if (!card || page.reelView?.active) return null;
        const frame = video.getBoundingClientRect();
        const floor = frame.top + frame.height * .35;
        const anchors = [...card.querySelectorAll('a[href*="/audio/"],a[href*="/reels/audio/"],a[href^="/"]')].filter(link => {
            const box = link.getBoundingClientRect();
            if (box.width < 20 || box.height < 8 || box.top < floor || box.top > frame.bottom) return false;
            if (box.left > frame.left + frame.width * .5) return false;
            const href = link.getAttribute('href') || '';
            return /\/audio\//.test(href) || /^\/[a-z0-9._]{2,30}\/?$/.test(href);
        });
        for (const anchor of anchors) {
            for (let node = anchor.parentElement; node && node !== card; node = node.parentElement) {
                const box = node.getBoundingClientRect();
                if (box.width > 150 && box.height > 48 && node.querySelectorAll('a[href]').length >= 2) return node;
            }
        }
        return null;
    }

    function showBar() {
        if (!target || !config.video_controls || blocked || target.controls || page.reelView?.active) {
            detachBar();
            return;
        }
        if (!bar) makeBar();
        if (cleanView) {
            // The bar floats over the video and Instagram's chrome stays hidden for this Reel.
            const card = reelLayout()?.cardFor(target);
            if (bar.parentElement !== document.body && card) {
                playerHost = undefined;
                columnHeight = undefined;
                document.body?.append(bar);
            }
            if (card) {
                hideChrome(card);
                placeEye(card);
            }
            update();
            return;
        }
        if (bar.hasAttribute('data-clean')) {
            bar.removeAttribute('data-clean');
            bar.style.removeProperty('--ig-video-inset');
            bar.style.left = '';
            bar.style.top = '';
            bar.style.bottom = '';
        }
        const column = reelInfoColumn(target);
        const host = column || (!nativeSeek(target) && visible(target) ? findPlayerHost(target) : null);
        if (!host) {
            detachBar();
            return;
        }
        if (bar.parentElement !== host) {
            detachBar();
            host.append(bar);
            playerHost = host;
            // Instagram re-renders this column and can drop our row; watch and restore it.
            columnObserver?.disconnect();
            columnObserver = new MutationObserver(() => {
                if (!bar || bar.isConnected || cleanView || blocked) return;
                // The Reel can change while the row is detached; retarget before re-attaching.
                if (!target || !reelLayout()?.cardFor(target)) scheduleScan();
                else showBar();
            });
            columnObserver.observe(host, {childList: true});
            if (column) {
                bar.removeAttribute('data-overlay');
                bar.removeAttribute('data-reel');
                bar.style.removeProperty('--ig-video-inset');
                columnHeight = column;
                column.style.maxHeight = 'none';
            } else {
                if (getComputedStyle(host).position === 'static') host.setAttribute('data-ig-browser-video-host', '');
                bar.setAttribute('data-overlay', '');
                bar.style.setProperty('--ig-video-inset', reelFooterInset(target) + 'px');
                bar.toggleAttribute('data-reel', reelFooterInset(target) > 0);
            }
            lastProgress = -1;
        }
        update();
    }
    // Instagram queues a pause for the press and it lands after the release, cancelling a play()
    // that was called too early. Retries wait for that pause to land before playing again, so the
    // release leaves the Reel playing instead of stuck.
    function guardResume(video, heldTime) {
        const startedAt = performance.now();
        let attempts = 0;
        let last = 0;
        const revive = () => {
            if (!video.isConnected || video.ended || !video.paused) return;
            // A fresh press or a different Reel means the user moved on.
            if (performance.now() - gestureAt < 60 || Math.abs(video.currentTime - heldTime) > 8) return;
            const now = performance.now();
            if (attempts >= 4 || now - startedAt > 3000) return;
            // Space the retries so Instagram's queued pause can land in between.
            if (now - last < 380) return;
            attempts++;
            last = now;
            void video.play().catch(() => {});
        };
        video.addEventListener('pause', revive, {signal: AbortSignal.timeout(3000)});
        setTimeout(revive, 420);
    }

    function restoreHold() {
        const current = hold;
        hold = undefined;
        speedBadge?.remove();
        if (!current) return;
        cancelAnimationFrame(current.frame);
        current.events.abort();
        const video = current.video;
        const same = video.isConnected && video.currentSrc === current.source && current.href === location.href;
        if (!current.active || !same) return;
        // Instagram can leave the player frozen at a zero rate; undo that before anything else.
        if (video.playbackRate === 0) video.playbackRate = current.rate;
        if (current.kind === 'speed') {
            if (video.playbackRate === 2) video.playbackRate = current.rate;
            // The hold plays at 2x, so normal playback continues at the previous rate on release.
            if (!document.hidden && !blocked && !video.ended) {
                if (!video.paused) void video.play().catch(() => {});
                guardResume(video, current.time);
            }
        } else if (current.kind === 'pause' && current.resume && !document.hidden && !blocked && !video.ended) {
            // Resuming from the held frame keeps playback continuous.
            if (Number.isFinite(current.time) && Math.abs(video.currentTime - current.time) > .25) {
                try { video.currentTime = current.time; } catch (_) {}
            }
            if (video.paused) void video.play().catch(() => {});
            guardResume(video, current.time);
        }
        // Whatever the hold left hidden or detached comes back with the release.
        setCollapsed(false);
        showBar();
        update();
    }

    function heldAt(x, y) {
        const current = hold?.active ? hold : suppressedTap;
        return !!current && current.href === location.href &&
            performance.now() < (current.until ?? Infinity) && Math.hypot(x - current.x, y - current.y) < 30;
    }

    function suppressHoldActivation(event) {
        if (!event.isTrusted || !heldAt(event.clientX, event.clientY)) return false;
        event.preventDefault();
        event.stopImmediatePropagation();
        return true;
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
        detachBar();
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
        if (!target || !before || hold?.active) return;
        const enabled = config.video_controls && bar?.isConnected;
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
        return config.auto_advance && onPager() && !blocked && !document.hidden && !page.reelView?.active && target === video && source &&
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
            if (now - began > 4600 || !config.auto_advance || blocked || page.reelView?.active ||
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
            const wasMounted = bar?.isConnected;
            showBar();
            if (wasMounted !== bar?.isConnected) applyDefaults();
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
        for (const name of ['play', 'pause', 'canplay', 'ratechange', 'volumechange', 'durationchange', 'seeked']) {
            video.addEventListener(name, update, options);
        }
        video.addEventListener('timeupdate', () => {
            scheduleProgress();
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
            if (target === video && entries[0]?.isIntersecting === false) resetTarget();
        });
        seen.observe(video);
        showBar();
        applyDefaults();
        recordReel();
    }

    function onMedia(event) {
        if (page.reelView?.active) return;
        const video = event.target;
        if (target && (scrubbing || hold?.video === target) && video !== target) return;
        const sameVideo = target === video && source === video.currentSrc;
        if (sameVideo && bar?.isConnected && event.type === 'playing') {
            recordReel();
            return;
        }
        if (blocked || !visible(video, config.auto_advance && onPager())) return;
        if (target !== video && event.type === 'loadedmetadata' && target && !target.paused && visible(target)) return;
        if (event.type === 'play' && config.no_autoplay && location.pathname === '/' && video.closest('article,[role="article"]') &&
            !video.controls && trustedVideo !== video && performance.now() - gestureAt > 1000) {
            video.pause();
        }
        if (sameVideo && bar?.isConnected && event.type === 'play') return;
        bind(video);
    }

    function currentVideo(allowCovered = false) {
        const layout = reelLayout();
        if (onPager() && layout?.scrollport) {
            const video = layout.currentCard()?.querySelector('video');
            if (video && visible(video, allowCovered)) return video;
            return allowCovered && visible(target, true) ? target : null;
        }
        if (target && !target.paused && visible(target, allowCovered)) return target;
        const region = document.querySelector('main,[role="main"]') || document.body;
        const videos = Array.from(region?.querySelectorAll('video') || []).slice(0, 16);
        return videos.find(video => !video.paused && visible(video, allowCovered)) ||
            videos.find(video => visible(video, allowCovered));
    }

    function scheduleScan() {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            if (blocked || document.hidden || !routeOK() || page.reelView?.active) return;
            if (target && (scrubbing || hold?.video === target) && visible(target)) return;
            const video = currentVideo(config.auto_advance && onPager());
            if (video) bind(video);
            else resetTarget();
        });
    }

    function videoSurface(element, x, y) {
        // A dialog or menu covers the player surface, unless the Reel itself opens inside that
        // dialog the way a Reel shared in a message does.
        const shell = element.closest(dialogShell);
        if (shell) {
            const inside = videoUnder(x, y, element);
            if (!inside || !shell.contains(inside)) return null;
        } else if (element.closest(blockedSurface)) return null;
        if (page.reelView?.active) return element === page.reelView.video ? element : null;
        const layout = reelLayout();
        const stack = document.elementsFromPoint(x, y);
        const video = videoUnder(x, y, element);
        if (!video || video.controls || !visible(video)) return null;
        if (onPager()) {
            const bounds = video.getBoundingClientRect();
            const center = (Math.max(0, bounds.top) + Math.min(innerHeight, bounds.bottom)) / 2;
            if (Math.abs(center - innerHeight / 2) > innerHeight * .2) return null;
        }
        const bounds = video.getBoundingClientRect();
        if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
        const surface = layout?.cardFor(video) || video.closest(sitePlayer) || video.parentElement;
        // The tap layer beside the video still counts as the video's own surface.
        if (!stack.includes(video) && !surface?.contains(element) && !sharesSurface(video, element)) return null;
        const button = element.closest(playerControl);
        if (!button) return video;
        const label = (button.getAttribute('aria-label') || button.getAttribute('title') ||
            button.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
        const boundsOfControl = button.getBoundingClientRect();
        const coversVideo = boundsOfControl.width >= bounds.width * .8 && boundsOfControl.height >= bounds.height * .8;
        if (button.matches('a[href]')) {
            return coversVideo && button.origin === location.origin &&
                /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]+\/?$/.test(button.pathname) &&
                button.contains(video) ? video : null;
        }
        return /^(?:play|pause)(?: (?:video|reel))?$/i.test(label) ||
            coversVideo && (!label || button.matches(sitePlayer)) ? video : null;
    }

    function showSpeedBadge(video) {
        installPlayerStyle();
        if (!speedBadge) {
            speedBadge = document.createElement('div');
            speedBadge.setAttribute('data-ig-browser-speed-hold', '');
            speedBadge.setAttribute('role', 'status');
            speedBadge.textContent = '2× speed';
        }
        const bounds = video.getBoundingClientRect();
        speedBadge.style.left = Math.round((Math.max(0, bounds.left) + Math.min(innerWidth, bounds.right)) / 2) + 'px';
        speedBadge.style.top = Math.round(Math.max(12, bounds.top + 16)) + 'px';
        if (page.reelView?.active) return;
        document.body?.append(speedBadge);
    }

    function centered(video, x) {
        const bounds = video.getBoundingClientRect();
        const left = Math.max(0, bounds.left);
        const right = Math.min(innerWidth, bounds.right);
        return right > left && Math.abs((x - left) / (right - left) - .5) <= .22;
    }

    function holdKind(video, x) {
        if (!video || page.reelView?.active) return null;
        // The center of a Reel pauses playback while held; the sides are the 2x target.
        if (onReel() && centered(video, x)) return 'pause';
        return config.fast_hold ? 'speed' : null;
    }

    function armHold(video, point, kind, isTouch) {
        restoreHold();
        if (video !== target) bind(video);
        const events = new AbortController();
        const threshold = kind === 'pause' ? 150 : 180;
        const startedAt = performance.now();
        const candidate = {video, kind, events, source: video.currentSrc, href: location.href,
            x: point.clientX, y: point.clientY, id: isTouch ? point.identifier : point.pointerId,
            rate: video.playbackRate, time: video.currentTime,
            // Capture the state before Instagram reacts to the press.
            resume: !video.paused && !video.ended, active: false};
        hold = candidate;
        const options = {capture: true, passive: true, signal: events.signal};
        const ending = {...options, passive: false};
        const isCurrent = () => hold === candidate && !blocked && !document.hidden &&
            candidate.href === location.href && candidate.source === video.currentSrc && video.isConnected;
        const surfaceVisible = () => visible(video) || page.reelView?.video === video;
        function move(event) {
            const position = isTouch ? event.touches[0] : event;
            if (isTouch ? event.touches.length !== 1 || position.identifier !== candidate.id : position.pointerId !== candidate.id) return;
            if (Math.hypot(position.clientX - candidate.x, position.clientY - candidate.y) > 14) restoreHold();
        }
        // Instagram defers its timers while a touch is held, so the hold deadline runs on frames.
        function watch() {
            candidate.frame = undefined;
            if (hold !== candidate) return;
            if (performance.now() - startedAt < threshold) {
                candidate.frame = requestAnimationFrame(watch);
                return;
            }
            activate();
        }
        function activate() {
            if (hold !== candidate) return;
            cancelAnimationFrame(candidate.frame);
            candidate.frame = undefined;
            if (!isCurrent() || !surfaceVisible()) return restoreHold();
            candidate.time = video.currentTime;
            if (kind === 'pause') {
                candidate.active = true;
                // Keep the held frame still even if Instagram restarts its player during the press.
                video.addEventListener('play', () => {
                    if (hold === candidate) video.pause();
                }, {signal: events.signal});
                if (video.playbackRate === 0) video.playbackRate = candidate.rate;
                if (!video.paused) video.pause();
                return;
            }
            if (video.ended) return restoreHold();
            // Keep the rate captured at the press; a zero means Instagram already froze it.
            if (video.playbackRate > 0) candidate.rate = video.playbackRate;
            candidate.active = true;
            // The rate is written once here. Instagram can freeze a held Reel by writing a zero
            // rate with deferred work, so the hold answers that discrete change on the event
            // rather than rewriting the rate every frame, which glitched audio and stuttered.
            video.addEventListener('ratechange', () => {
                if (isCurrent() && video.playbackRate === 0) video.playbackRate = 2;
            }, {signal: events.signal});
            if (video.playbackRate !== 2) video.playbackRate = 2;
            video.addEventListener('pause', event => {
                if (!isCurrent() || video.ended || !event.isTrusted || !surfaceVisible()) return;
                // Instagram queues a pause for the press; the held reel keeps playing.
                if (video.paused) void video.play().catch(() => {});
            }, {signal: events.signal});
            if (video.paused) void video.play().catch(() => {});
            showSpeedBadge(video);
        }
        function finish(event) {
            const point = isTouch ? Array.from(event.changedTouches).find(touch => touch.identifier === candidate.id) : event;
            if (!point || !isTouch && point.pointerId !== candidate.id) return;
            if (candidate.active) {
                // The press was consumed by the hold; keep it from reaching Instagram's tap handlers.
                suppressedTap = {href: candidate.href, x: point.clientX, y: point.clientY, until: performance.now() + 650};
                if (event.cancelable) event.preventDefault();
                event.stopImmediatePropagation();
            }
            restoreHold();
        }
        window.addEventListener(isTouch ? 'touchmove' : 'pointermove', move, options);
        window.addEventListener(isTouch ? 'touchend' : 'pointerup', finish, ending);
        window.addEventListener(isTouch ? 'touchcancel' : 'pointercancel', () => restoreHold(), options);
        if (isTouch) window.addEventListener('pointerup', event => {
            if (event.pointerType === 'touch' && candidate.active && heldAt(event.clientX, event.clientY)) {
                if (event.cancelable) event.preventDefault();
                event.stopImmediatePropagation();
            }
        }, ending);
        candidate.frame = requestAnimationFrame(watch);
    }
    function onDown(event) {
        if (!event.isTrusted || blocked) return;
        cancelNextPlayback();
        gestureAt = performance.now();
        suppressedTap = undefined;
        if (!event.isPrimary) { restoreHold(); lastTap = undefined; return; }
        const element = event.target;
        if (!(element instanceof Element)) return;
        if (event.pointerType === 'touch' && (config.fast_hold || onReel())) return;
        if (!config.fast_hold && !config.no_autoplay && !onReel()) return;
        const video = videoSurface(element, event.clientX, event.clientY);
        if (!video) return;
        trustedVideo = video;
        const kind = holdKind(video, event.clientX);
        if (kind && event.button === 0) armHold(video, event, kind, false);
    }

    function onTouchStart(event) {
        if (!event.isTrusted || blocked) return;
        restoreHold();
        if ((!config.fast_hold && !onReel()) || event.touches.length !== 1 || !(event.target instanceof Element) ||
            Math.abs((visualViewport?.scale || 1) - 1) > .02) return;
        const touch = event.touches[0];
        if (touch.clientX < 18 || touch.clientX > innerWidth - 18) return;
        const video = videoSurface(event.target, touch.clientX, touch.clientY);
        if (!video) return;
        trustedVideo = video;
        const kind = holdKind(video, touch.clientX);
        if (kind) armHold(video, touch, kind, true);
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
        storyHold = makeStoryButton('Hold story', () => {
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
        const capture = {...options, passive: false};
        for (const name of ['play', 'playing', 'loadedmetadata']) document.addEventListener(name, onMedia, options);
        window.addEventListener('pointerdown', onDown, options);
        window.addEventListener('touchstart', onTouchStart, options);
        document.addEventListener('wheel', event => {
            if (!event.isTrusted || !config.auto_advance || !reelLayout()?.scrollport) return;
            cancelNextPlayback();
            gestureAt = performance.now();
        }, options);
        window.addEventListener('contextmenu', suppressHoldActivation, capture);
        window.addEventListener('dblclick', blockDoubleTap, capture);
        window.addEventListener('click', event => {
            const stopped = suppressHoldActivation(event);
            suppressedTap = undefined;
            if (!stopped) blockDoubleTap(event);
        }, capture);
        document.addEventListener('scrollend', scheduleScan, options);
    }

    function sync(value) {
        if (config.auto_advance !== value.auto_advance) {
            cancelAdvance();
            cancelNextPlayback();
            lastTime = lastSampleAt = undefined;
        }
        if (!value.fast_hold && hold?.kind === 'speed') restoreHold();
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
        const watchingPlayback = onReel() || config.video_controls || config.fast_hold || config.no_double_like ||
            config.no_autoplay && location.pathname === '/' || config.auto_advance && onPager() ||
            config.reel_counter && window.__igBrowserTabNavigation?.isReels();
        if (routeOK() && watchingPlayback) {
            if (!listeners) attach();
            showBar();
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
        claimsHold(x, y) {
            return !!hold && Math.hypot(x - hold.x, y - hold.y) < 12;
        },
        ownsPress(x, y, width, height) {
            return heldAt(x * innerWidth / width, y * innerHeight / height);
        },
        reelViewChanged() {
            cancelAdvance();
            cancelNextPlayback();
            if (page.reelView.active) detachBar();
            else scheduleScan();
        },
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
        columnObserver?.disconnect();
        columnObserver = undefined;
        cancelAnimationFrame(frame);
        cancelNextPlayback();
        resetTarget();
        stopStory();
        speedBadge?.remove();
        playerStyle?.remove();
    });
})();
