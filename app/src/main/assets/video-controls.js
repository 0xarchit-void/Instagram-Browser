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
    let hiddenFor;
    let hiddenCard;
    let eyeSpot;
    let cleanNavButton;
    let navSpot;
    let columnObserver;
    let eyeObserver;
    let storyHold;
    let scrubbing = false;
    let seekPointer;
    let hold;
    let immersive = [];
    let immersiveBar = false;
    let resumeGuard;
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
    let autoPaused;
    let deliberatePaused;
    let pendingUnmute;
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

    // The container that holds a Reel together with its own interface (actions, audio credit).
    // The pager card is preferred; anywhere else — a permalink, or the viewer a shared Reel
    // opens over a conversation — the tightest single-video ancestor carrying the Reel's
    // action labels or its audio link is that container. Feed cards are never consulted:
    // callers gate this to Reel surfaces.
    // Memoized per video+source: bind/showBar/update all ask for the context, and each
    // uncached walk reads layout across ancestors — doing that mid-scroll is jank. The entry
    // is revalidated cheaply (same element, same source, still contains the video).
    let contextCache;
    function reelContext(video) {
        if (!(video instanceof HTMLVideoElement)) return null;
        const cached = contextCache;
        if (cached?.video === video && cached.source === video.currentSrc &&
            cached.context?.isConnected && cached.context.contains(video)) return cached.context;
        const context = resolveReelContext(video);
        contextCache = context ? {video, source: video.currentSrc, context} : undefined;
        return context;
    }

    function resolveReelContext(video) {
        const card = reelLayout()?.cardFor(video);
        if (card) return card;
        for (let node = video.parentElement, depth = 0; node && depth < 10 && node !== document.body;
            node = node.parentElement, depth++) {
            if (node.matches?.('main,[role="main"]')) break;
            let videos = 0;
            for (const item of node.querySelectorAll('video')) if (++videos > 1) break;
            if (videos !== 1) break;
            const actions = new Set();
            for (const control of Array.from(node.querySelectorAll('[role="button"],button')).slice(0, 48)) {
                const match = /^(like|unlike|comment|share|more\b)/i.exec(named(control));
                if (match) actions.add(match[1].toLowerCase() === 'unlike' ? 'like' : match[1].toLowerCase());
            }
            if (actions.size >= 2 || (actions.size >= 1 && node.querySelector('a[href*="/reels/audio/"],a[href*="/audio/"]'))) return node;
        }
        return null;
    }

    // Whether this video is the currently open Reel, wherever Instagram opened it. The signal
    // is the mounted player itself: the current pager card, a large player inside a viewer
    // dialog, or a Reel-context player on a Reel route or in a conversation. No URL pattern
    // on its own is ever sufficient, and a conversation's inline previews never qualify.
    function isActiveReel(video) {
        if (!video || video.controls || page.reelView?.active) return false;
        if (!visible(video)) return false;
        const layout = reelLayout();
        const card = layout?.cardFor(video);
        if (card) return layout.isCurrent(card);
        const area = visibleArea(video);
        if (area >= innerWidth * innerHeight * .4 && video.closest(dialogShell)) return true;
        const reelRoute = /^\/(?:reels(?:\/|$)|(?:[\w.]+\/)?reel\/[\w-]+)/i.test(location.pathname) ||
            /^\/direct\/t\//.test(location.pathname);
        return reelRoute && !!reelContext(video);
    }

    function activeReelVideo() {
        // Cheap pre-filter so ordinary pages never pay visibility walks for non-Reels:
        // outside the pager an active Reel is in a dialog or on a Reel route/thread.
        const reelRoute = /^\/(?:reels(?:\/|$)|(?:[\w.]+\/)?reel\/[\w-]+)/i.test(location.pathname) ||
            /^\/direct\/t\//.test(location.pathname);
        let best = null;
        let bestArea = 0;
        for (const video of Array.from(document.querySelectorAll('video')).slice(0, 24)) {
            if (video.controls || !video.isConnected || (!reelRoute && !video.closest(dialogShell))) continue;
            if (!isActiveReel(video)) continue;
            const area = visibleArea(video);
            if (area > bestArea) {
                best = video;
                bestArea = area;
            }
        }
        return best;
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
        // A Reel can arrive frozen at rate 0 (Instagram's press-freeze state outliving the
        // navigation that mounted it). Nobody is holding it then, so unfreeze it here —
        // applyDefaults carries the repair and is a no-op in every healthy state.
        if (target && target.playbackRate === 0 && !target.paused && !target.ended &&
            !hold?.active && !scrubbing && !blocked) applyDefaults();
        // A pause landing right after arrival (Instagram's tap-toggle from the navigation
        // gesture itself) is not a deliberate pause of this Reel: resume it here, where
        // the pause event reaches us. Deliberate pauses are marked first (see bind).
        maybeResumeOnBind();
        if (!bar?.isConnected || !target) {
            // A detached clean-view bar re-attaches on the next scan (showBar always puts it
            // back on the body); without this a paused Reel landing had no later event to heal it.
            if (cleanView && bar && target && !blocked) scheduleScan();
            return;
        }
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
        // Media events are how a paged-to Reel announces it has settled: refresh the eye's
        // spot and the hidden chrome then, not only when the bar is (re)shown. Once this
        // target's chrome is hidden the cached card is reused — re-deriving it on every
        // event is the walk that made the eye repaint randomly while paging.
        if (cleanView && !blocked) {
            const card = hiddenFor === target ? hiddenCard : reelContext(target);
            if (card) {
                stopWatchingForReelChrome();
                hideChrome(card);
                placeEye(card);
            } else watchForReelChrome();
        }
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
        const card = reelContext(video);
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
            if (autoPaused === target) autoPaused = undefined;
            if (target.paused) void target.play().catch(() => {});
            else {
                deliberatePaused = target;
                target.pause();
            }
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
    function likeBox(card) {
        const like = [...card.querySelectorAll('[role="button"],button')].find(node =>
            /^like\b|^unlike\b/i.test(named(node)) && node.getBoundingClientRect().width > 12);
        return like ? like.getBoundingClientRect() : reelActionColumn(card)?.getBoundingClientRect();
    }

    // In clean view the eye takes the bottom navigation's Reels button: that spot never moves
    // while Reels page above it, which is what makes the eye land in one consistent place
    // even mid-scroll. Exiting clean view gives the button its place back and the eye returns
    // to the player controls.
    function findReelsNavButton() {
        let best = null;
        let bestTop = -1;
        for (const link of document.querySelectorAll('a[href="/reels/"],a[href="/reels"]')) {
            if (!link.getClientRects().length) continue;
            const box = link.getBoundingClientRect();
            if (box.width < 16 || box.height < 16 || box.bottom < innerHeight - 140) continue;
            // A viewer dialog can cover the nav without moving it; the landmark (or a
            // direct hit when nothing covers it) is what distinguishes the tab from an
            // in-content link that happens to sit low on the page.
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const hittable = hit && (link.contains(hit) || hit.closest?.('a') === link);
            if (!hittable && !link.closest('nav,[role="navigation"]')) continue;
            if (box.top > bestTop) {
                best = link;
                bestTop = box.top;
            }
        }
        return best;
    }

    function restoreNavButton() {
        if (cleanNavButton) cleanNavButton.style.removeProperty('visibility');
        cleanNavButton = undefined;
        navSpot = undefined;
    }

    // Anchor the eye to the Reels nav button, hiding that button (visibility keeps the nav
    // layout intact). The spot is captured once per button element: scrolling Reels never
    // moves the fixed nav, so the eye keeps the exact same coordinates until clean view ends.
    function anchorEyeToNav() {
        if (cleanNavButton?.isConnected && navSpot) return true;
        const button = findReelsNavButton();
        if (!button) return false;
        restoreNavButton();
        const box = button.getBoundingClientRect();
        if (!box.width) return false;
        cleanNavButton = button;
        navSpot = {left: box.left, top: box.top, width: box.width, height: box.height};
        button.style.setProperty('visibility', 'hidden');
        return true;
    }

    function placeEye(card) {
        if (anchorEyeToNav()) {
            bar.style.left = Math.round(navSpot.left + navSpot.width / 2 - 17) + 'px';
            bar.style.top = Math.round(navSpot.top + Math.max(0, navSpot.height / 2 - 17)) + 'px';
            bar.style.bottom = 'auto';
            bar.style.transform = 'none';
            return;
        }
        let box = likeBox(card);
        const onScreen = !!box?.width && box.bottom > 0 && box.top < innerHeight &&
            box.right > 0 && box.left < innerWidth;
        if (onScreen) eyeSpot = {card, left: box.left, top: box.top, width: box.width};
        else if (eyeSpot?.card === card) {
            // The action column is hidden in clean view, so its Like button measures zero;
            // the spot captured while it was visible is where the eye belongs.
            box = eyeSpot;
        } else box = null;
        // Mid-scroll the incoming Reel's Like button is off-screen; parking the eye at its
        // transient coordinates is what made the eye vanish after paging. Off-screen (or
        // missing) means the fallback spot, clamped on-screen once the card settles.
        if (!box) {
            // Nothing to swap with; the eye floats clear of the system gesture area instead.
            bar.style.left = '';
            bar.style.top = '';
            bar.style.bottom = '';
            bar.style.transform = '';
            return;
        }
        bar.style.left = Math.round(Math.max(0, Math.min(innerWidth - 34, box.left + box.width / 2 - 17))) + 'px';
        bar.style.top = Math.round(Math.max(0, Math.min(innerHeight - 44, box.top))) + 'px';
        bar.style.bottom = 'auto';
        bar.style.transform = 'none';
    }

    // While paging between Reels in clean view, the incoming card's interface may not have
    // mounted yet. The eye stays attached at its fallback spot meanwhile; watch the surface
    // the card mounts into and settle the eye (and the hidden chrome) on the first change.
    function watchForReelChrome() {
        if (eyeObserver || !target) return;
        const scope = reelLayout()?.scrollport || target.closest(dialogShell) ||
            document.querySelector('main,[role="main"]') || document.body;
        if (!scope) return;
        eyeObserver = new MutationObserver(() => {
            eyeObserver?.disconnect();
            eyeObserver = undefined;
            scheduleScan();
        });
        eyeObserver.observe(scope, {childList: true, subtree: true});
    }

    function stopWatchingForReelChrome() {
        eyeObserver?.disconnect();
        eyeObserver = undefined;
    }

    // Idempotent per target: re-hiding the same nodes on every media event would flash
    // Instagram's chrome back into view between the restore and the hide. The finders cannot
    // rediscover nodes they have already hidden (their boxes measure zero), so the hidden set
    // is remembered for the target and only re-derived when the Reel or its card changes —
    // re-deriving blindly on every refresh made chrome and eye flicker between states.
    function hideChrome(card) {
        if (hiddenChrome.length && hiddenFor === target &&
            (!card || hiddenChrome.every(node => node.isConnected && card.contains(node)))) return;
        const next = [reelInfoColumn(target), card ? reelActionColumn(card) : null]
            .filter((node, index, nodes) => node && nodes.indexOf(node) === index);
        restoreChrome();
        hiddenFor = target;
        hiddenCard = card;
        hiddenChrome = next;
        // Capture the eye's spot while the columns it swaps with are still measured.
        const box = card ? likeBox(card) : null;
        if (box?.width && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth) {
            eyeSpot = {card, left: box.left, top: box.top, width: box.width};
        }
        for (const node of hiddenChrome) node.style.display = 'none';
    }

    function restoreChrome() {
        for (const node of hiddenChrome) node.style.removeProperty('display');
        hiddenChrome = [];
        hiddenFor = undefined;
        hiddenCard = undefined;
        eyeSpot = undefined;
    }

    function setCleanView(value) {
        cleanView = value && !!target && !page.reelView?.active;
        if (cleanButton) {
            setIcon(cleanButton, cleanView ? 'eyeOff' : 'eye', cleanView ? 'Show the Reel interface' : 'Hide the Reel interface');
            cleanButton.setAttribute('aria-pressed', String(cleanView));
            cleanButton.blur();
        }
        if (!cleanView) {
            stopWatchingForReelChrome();
            restoreNavButton();
            restoreChrome();
            showBar();
            return;
        }
        const card = reelContext(target);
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
        stopWatchingForReelChrome();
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
        const card = reelContext(video);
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
            // It joins the body unconditionally: after paging, detachBar has removed it, and
            // waiting for the incoming card to mount before re-attaching left the eye gone
            // whenever that card was slow (or the video landed paused, with no later event).
            const card = reelContext(target);
            if (bar.parentElement !== document.body) {
                playerHost = undefined;
                columnHeight = undefined;
                document.body?.append(bar);
            }
            if (card) {
                stopWatchingForReelChrome();
                hideChrome(card);
                placeEye(card);
            } else watchForReelChrome();
            applyDefaults();
            update();
            return;
        }
        if (bar.hasAttribute('data-clean')) {
            bar.removeAttribute('data-clean');
            restoreNavButton();
            bar.style.removeProperty('--ig-video-inset');
            bar.style.left = '';
            bar.style.top = '';
            bar.style.bottom = '';
            bar.style.transform = '';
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
                if (!target || !reelContext(target)) scheduleScan();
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
            // The bar only just became present: playback defaults (sound, frozen-rate
            // repair) gate on it, so apply them now that it exists.
            applyDefaults();
        }
        update();
    }
    // While a Reel is held, nothing but the picture shows: Instagram's info column (username,
    // caption, audio credit), its action column, and our own controls step aside, and every
    // one of them returns on release. In clean view the eye button already hides the columns,
    // so the hold hides only the bar itself there.
    function enterImmersive(video) {
        exitImmersive();
        if (!cleanView) {
            const context = reelContext(video);
            immersive = [reelInfoColumn(video), context ? reelActionColumn(context) : null]
                .filter((node, index, nodes) => node && nodes.indexOf(node) === index && !hiddenChrome.includes(node));
            for (const node of immersive) node.style.display = 'none';
        }
        if (bar?.isConnected) {
            bar.style.display = 'none';
            immersiveBar = true;
        }
    }

    function exitImmersive() {
        for (const node of immersive) node.style.removeProperty('display');
        immersive = [];
        if (immersiveBar) {
            bar?.style.removeProperty('display');
            immersiveBar = false;
        }
    }

    // Instagram can queue a single pause for the press itself; it lands after the release and
    // would leave the Reel frozen on the frame it was playing. Answer that one late pause with
    // one play() — no timers, no retries. The guard ends at the next press (a deliberate pause
    // always starts with one, and press handlers clear it before Instagram sees the gesture),
    // at target reset, or at teardown.
    function clearResumeGuard() {
        resumeGuard?.abort();
        resumeGuard = undefined;
    }

    function armResumeGuard(video, rate) {
        clearResumeGuard();
        const guard = new AbortController();
        resumeGuard = guard;
        const repair = event => {
            if (!event.isTrusted || resumeGuard !== guard || video.ended || blocked || document.hidden || hold) return;
            if (video.playbackRate === 0) video.playbackRate = rate || 1;
            if (video.paused) void video.play().catch(() => {});
        };
        video.addEventListener('pause', repair, {signal: guard.signal});
        video.addEventListener('ratechange', repair, {signal: guard.signal});
    }

    // Turning Auto-play Reels back on resumes the Reel we paused for it — nothing else.
    // A Reel the viewer paused deliberately (tap or player button) clears autoPaused in
    // those handlers, so enabling Auto-play never overrides a deliberate pause.
    function resumeAutoPaused() {
        const video = autoPaused;
        autoPaused = undefined;
        if (!video?.isConnected || !video.paused || video.ended || blocked || document.hidden) return;
        if (config.reel_autoplay === false || !visible(video)) return;
        if (config.video_sound === 'unmute' && !video.muted) {
            pendingUnmute = video;
            if (target === video) setOverride('muted', true);
            else video.muted = true;
        }
        void video.play().catch(() => {});
    }

    function restoreHold() {
        const current = hold;
        hold = undefined;
        exitImmersive();
        if (!current) return;
        cancelAnimationFrame(current.frame);
        current.events.abort();
        const video = current.video;
        const same = video.isConnected && video.currentSrc === current.source && current.href === location.href;
        if (current.active && same) {
            // Instagram can freeze a held Reel at a zero rate. Restore the rate captured at
            // the press only when it was actually zeroed — the hold itself never sets a rate.
            // Its own release handlers run right after this capture handler and do the same,
            // so both sides converge instead of fighting.
            if (video.playbackRate === 0) video.playbackRate = current.rate || 1;
            if (current.resume && !document.hidden && !blocked && !video.ended) {
                if (video.paused) void video.play().catch(() => {});
                armResumeGuard(video, current.rate);
            }
        }
        // Always put the controls back, even when Instagram swapped the player mid-hold:
        // bailing out here is what left the bar (and playback) gone after a hold. A scan
        // binds whatever player is mounted now.
        showBar();
        if (config.video_controls && !bar?.isConnected) scheduleScan();
        if (!same && current.active) scheduleScan();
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
        clearResumeGuard();
        clearTimeout(settleTimer);
        if (!autoPaused?.isConnected) autoPaused = undefined;
        if (!deliberatePaused?.isConnected) deliberatePaused = undefined;
        if (!pendingUnmute?.isConnected) pendingUnmute = undefined;
        if (blocked) restoreNavButton();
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
        const explicitRate = speedSteps.includes(rate) ? rate : undefined;
        // Frozen at rate 0 while supposedly playing (never while a hold owns the player):
        // restore the chosen rate, or 1, instead of leaving a silent still frame.
        const frozen = target.playbackRate === 0 && !target.paused && !target.ended;
        setOverride('playbackRate', enabled ? explicitRate : frozen ? (explicitRate ?? 1) : undefined);
        setOverride('volume', enabled && Number.isFinite(volume) ? volume / 100 : undefined);
        // Sound on/off is a plain playback preference, not a player-bar feature: it applies
        // whenever the viewer chose it, even with the on-player controls turned off. But
        // unmuting a not-yet-playing video makes its autoplay play() reject (NotAllowed),
        // stranding it paused — so while paused, keep it muted and unmute on 'playing'.
        // Prefer Instagram's own mute control: flipping the muted property alone loses to
        // its next re-render, which restores muted from its own store.
        if (config.video_sound === 'mute' || config.video_sound === 'unmute') {
            const wantMuted = config.video_sound === 'mute';
            if (!wantMuted && target.paused && !target.ended) {
                pendingUnmute = target;
                setOverride('muted', true);
            } else if (!wantMuted && navigator.userActivation && !navigator.userActivation.isActive) {
                // No live activation (synthetic navigation arrival): flipping muted now
                // makes Instagram pause and revert it. Stay muted-playing and retry the
                // flip on the next trusted press (see onTouchStart).
                pendingUnmute = target;
                setOverride('muted', true);
            } else {
                pendingUnmute = undefined;
                const scope = reelContext(target);
                const control = scope ? [...scope.querySelectorAll('button,[role="button"]')].find(node => {
                    if (node.closest('[data-ig-browser-player]')) return false;
                    const label = (node.getAttribute('aria-label') || node.getAttribute('title') ||
                        node.querySelector('svg[aria-label]')?.getAttribute('aria-label') || '').trim();
                    return wantMuted ? /^mute\b/i.test(label) : /^unmute\b/i.test(label);
                }) : null;
                if (control) control.click();
                setOverride('muted', wantMuted);
            }
        } else {
            pendingUnmute = undefined;
            setOverride('muted', undefined);
        }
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
        const card = reelContext(target);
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
                // Landed on an image post: there is nothing to start, and polling for a
                // video that will never mount just burns timers until the deadline.
                if (card && !card.querySelector('video') && card.querySelector('img')) return;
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

    // A Reel that never started (paused at 0 on arrival) with Auto-play on and no
    // deliberate user pause gets its autoplay from us — Instagram's own play call does
    // not always survive the navigation/mount sequence with sound enabled.
    let resumeState;
    let settleTimer;
    function maybeResumeOnBind(force = false) {
        if (!target || config.reel_autoplay === false || !target.paused || target.ended ||
            blocked || document.hidden || deliberatePaused === target || hold?.active) return;
        if (target.currentTime > 2 || target.readyState < 1) return;
        // Bounded per mount: Instagram can pause once right after our resume (its mount
        // sequence), which deserves exactly one more try — but never an open-ended loop.
        // A bind after settling (force) is past that sequence, so it may retry once more.
        const now = performance.now();
        if (resumeState?.video !== target) resumeState = {video: target, attempts: 0, firstAt: now};
        if (resumeState.attempts >= 5 && now - resumeState.firstAt < 10000) return;
        if (!force && resumeState.attempts >= 2 && now - resumeState.firstAt < 5000) return;
        if (!visible(target)) return;
        resumeState.attempts++;
        // Play muted first so the browser cannot reject it, then unmute on 'playing'.
        if (config.video_sound === 'unmute' && !target.muted) {
            pendingUnmute = target;
            setOverride('muted', true);
        }
        void target.play().catch(() => {});
        // Bounded settle rechecks: Instagram pauses plays during its mount window
        // (roughly the first 1-2s), so retry after it has had time to finish — each
        // recheck is a single timer, capped by the attempts budget above.
        if (resumeState.attempts < 5) {
            clearTimeout(settleTimer);
            settleTimer = setTimeout(() => maybeResumeOnBind(true), [900, 2200, 3500, 5500][resumeState.attempts - 1] ?? 5500);
        }
    }

    function bind(video) {
        if (target === video && source === video.currentSrc) {
            const wasMounted = bar?.isConnected;
            showBar();
            if (wasMounted !== bar?.isConnected) applyDefaults();
            maybeResumeOnBind(true);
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
        // Registered before update(): a deliberate pause must be marked before update's
        // resume check runs for the same pause event.
        video.addEventListener('pause', () => {
            if (trustedVideo === video && performance.now() - gestureAt < 1000) deliberatePaused = video;
        }, options);
        // Data-ready is when Instagram's own mount gate evaluates (and often pauses and
        // resets rate/muted to its defaults): re-apply preferences after it, then resume.
        video.addEventListener('canplay', () => {
            applyDefaults();
            maybeResumeOnBind(true);
        }, options);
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
        maybeResumeOnBind(true);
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
        // Auto-play Reels off: a Reel Instagram starts on its own (paging into it) stays
        // paused until a trusted tap on it (trustedVideo/gestureAt, set by the press and
        // player handlers) asks for playback. Remember exactly which Reel we paused so
        // turning Auto-play back on can resume it (see resumeAutoPaused).
        if (event.type === 'play' && config.reel_autoplay === false && onPager() &&
            trustedVideo !== video && performance.now() - gestureAt > 1000) {
            autoPaused = video;
            video.pause();
        }
        if (event.type === 'playing') {
            clearTimeout(settleTimer);
            if (pendingUnmute === video) {
                pendingUnmute = undefined;
                if (target === video) applyDefaults();
                else video.muted = false;
            }
            if (trustedVideo === video) {
                if (autoPaused === video) autoPaused = undefined;
                if (deliberatePaused === video) deliberatePaused = undefined;
            }
        }
        if (sameVideo && bar?.isConnected && event.type === 'play') return;
        // Mid-fling, preload neighbors fire play/loadedmetadata for cards that are not the
        // settled one yet. Binding them now forces layout walks and bar churn during the
        // scroll itself (visible as jitter); the scrollend scan binds the landed Reel.
        if (onPager() && reelLayout()?.scrollport && !reelLayout().settled()) {
            scheduleScan();
            return;
        }
        bind(video);
    }

    function currentVideo(allowCovered = false) {
        const layout = reelLayout();
        if (onPager() && layout?.scrollport) {
            const video = layout.currentCard()?.querySelector('video');
            if (video && visible(video, allowCovered)) return video;
            return allowCovered && visible(target, true) ? target : null;
        }
        // A Reel opened over the current page (a shared Reel in a conversation, a viewer
        // dialog anywhere) outranks any merely playing video behind it.
        const reel = activeReelVideo();
        if (reel) return reel;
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

    // One hold for the whole Reel surface: a stationary press anywhere on the active Reel
    // pauses it where it stands and strips the interface away; releasing resumes. There is
    // no second gesture, no rate change, and no badge.
    function armHold(video, point, isTouch) {
        restoreHold();
        clearResumeGuard();
        if (video !== target) bind(video);
        const events = new AbortController();
        const startedAt = performance.now();
        const candidate = {video, events, source: video.currentSrc, href: location.href,
            x: point.clientX, y: point.clientY, id: isTouch ? point.identifier : point.pointerId,
            rate: video.playbackRate,
            // Captured before Instagram reacts to the press, so a pause it queues for the
            // press itself is never mistaken for the viewer pausing the Reel.
            resume: !video.paused && !video.ended, active: false};
        hold = candidate;
        const options = {capture: true, passive: true, signal: events.signal};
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
            if (performance.now() - startedAt < 180) {
                candidate.frame = requestAnimationFrame(watch);
                return;
            }
            activate();
        }
        function activate() {
            if (hold !== candidate) return;
            cancelAnimationFrame(candidate.frame);
            candidate.frame = undefined;
            if (!isCurrent() || !surfaceVisible() || video.ended) return restoreHold();
            candidate.active = true;
            enterImmersive(video);
            // Instagram freezes a pressed Reel its own way (a pause, or a zero rate) and
            // unfreezes it on release. Pausing over the top of that — and then blocking its
            // release handlers — is what cracked the audio and stranded playback. Only step
            // in when it left the Reel playing normally, and answer a restart during the
            // hold per play event rather than on any timer.
            if (!video.paused && video.playbackRate > 0) video.pause();
            video.addEventListener('play', () => {
                if (hold === candidate && !video.paused && video.playbackRate > 0) video.pause();
            }, {signal: events.signal});
        }
        function finish(event) {
            const point = isTouch ? Array.from(event.changedTouches).find(touch => touch.identifier === candidate.id) : event;
            if (!point || !isTouch && point.pointerId !== candidate.id) return;
            if (candidate.active) {
                // The click that follows the release must not toggle Instagram's playback,
                // but its touch/pointer release handlers must run: they are what unfreezes
                // the Reel coherently. Suppress only the click, never the release itself.
                suppressedTap = {href: candidate.href, x: point.clientX, y: point.clientY, until: performance.now() + 650};
            }
            restoreHold();
        }
        window.addEventListener(isTouch ? 'touchmove' : 'pointermove', move, options);
        window.addEventListener(isTouch ? 'touchend' : 'pointerup', finish, options);
        window.addEventListener(isTouch ? 'touchcancel' : 'pointercancel', () => restoreHold(), options);
        candidate.frame = requestAnimationFrame(watch);
    }
    // Pointer and touch are separate gesture families: touches are owned by the touch path
    // below, so a press is armed exactly once and can never run two holds in parallel.
    function onDown(event) {
        if (!event.isTrusted || blocked) return;
        clearResumeGuard();
        cancelNextPlayback();
        gestureAt = performance.now();
        suppressedTap = undefined;
        if (!event.isPrimary) { restoreHold(); lastTap = undefined; return; }
        if (event.pointerType === 'touch' || event.button !== 0) return;
        const element = event.target;
        if (!(element instanceof Element)) return;
        const video = videoSurface(element, event.clientX, event.clientY);
        if (!video) return;
        trustedVideo = video;
        if (autoPaused === video) autoPaused = undefined;
        if (isActiveReel(video)) armHold(video, event, false);
    }

    function onTouchStart(event) {
        if (!event.isTrusted || blocked) return;
        clearResumeGuard();
        restoreHold();
        if (event.touches.length !== 1 || !(event.target instanceof Element) ||
            Math.abs((visualViewport?.scale || 1) - 1) > .02) return;
        const touch = event.touches[0];
        if (touch.clientX < 18 || touch.clientX > innerWidth - 18) return;
        const video = videoSurface(event.target, touch.clientX, touch.clientY);
        if (!video) return;
        trustedVideo = video;
        if (autoPaused === video) autoPaused = undefined;
        // A trusted press is live activation: a deferred unmute can finally apply.
        if (pendingUnmute === video && !video.paused) applyDefaults();
        if (isActiveReel(video)) armHold(video, touch, true);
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
        const enablingAutoplay = config.reel_autoplay === false && value.reel_autoplay === true;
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
        const watchingPlayback = onReel() || config.video_controls || config.no_double_like ||
            config.no_autoplay && location.pathname === '/' || config.auto_advance && onPager() ||
            config.reel_counter && window.__igBrowserTabNavigation?.isReels();
        // Reel-capable routes attach at load even before a Reel is open: opening one (a
        // shared Reel over a conversation) navigates nowhere, so no later configure() would
        // ever attach the listeners that bind its player. The listeners then stay attached
        // and resolve the active Reel from the mounted video whenever it appears.
        const reelCapable = /^\/(?:reels(?:\/|$)|(?:[\w.]+\/)?reel\/[\w-]+)/i.test(location.pathname) ||
            /^\/direct\/t\//.test(location.pathname);
        if (routeOK() && (watchingPlayback || reelCapable)) {
            if (!listeners) attach();
            showBar();
            applyDefaults();
            scheduleScan();
            if (enablingAutoplay) resumeAutoPaused();
        } else {
            listeners?.abort();
            listeners = undefined;
            cleanView = false;
            restoreNavButton();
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
        autoPaused = undefined;
        restoreNavButton();
        resetTarget();
        stopStory();
        playerStyle?.remove();
    });
})();
