(() => {
    'use strict';
    const bridge = window.igBrowserDownload;
    if (window.top !== window || !bridge || window.__igBrowserDownloadMenu) return;
    if (!['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)) return;

    const controls = 'button,[role="button"],[role="menuitem"]';
    const menus = '[role="dialog"],[role="menu"]';
    const media = 'img,video,audio';
    const posts = 'article,[role="article"]';
    const maxItems = 20;
    // Instagram's story viewer labels its options button "Menu"; the rest of the site uses "More".
    const moreLabels = new Set(['more', 'more options', 'post options', 'reel options', 'story options', 'options', 'menu']);
    const postActions = new Set([
        'report', 'report inappropriate', 'report this story', 'copy link', 'copy profile url', 'copy profile link',
        'go to post', 'about this account', 'embed', 'save', 'unsave', 'share this profile', 'copy story link'
    ]);
    const actionLabels = {
        Image: 'Download post image',
        'Cover image': 'Download cover image',
        Video: 'Download video',
        Audio: 'Download audio',
        'Profile picture': 'Download profile picture'
    };
    const nonProfiles = new Set([
        'accounts', 'about', 'direct', 'explore', 'p', 'reel', 'reels',
        'stories', 'challenge', 'privacy', 'legal', 'notifications', 'developer'
    ]);
    let attempt = 0;
    let lastControl;
    let lastPress = 0;
    let menuFrame;
    let menuRetry;
    let menuObserver;
    let lastLookup;
    let activeLookup;
    let generation;
    let autoScrollRow;
    const lifetime = new AbortController();

    const normalized = value => (value || '').trim().toLowerCase();
    const optionLabel = control => {
        const own = normalized(control.getAttribute('aria-label') || control.getAttribute('title'));
        if (moreLabels.has(own)) return own;
        return normalized(control.querySelector('svg[aria-label]')?.getAttribute('aria-label'));
    };
    const shownMenus = previous => Array.from(document.querySelectorAll(menus)).filter(element =>
        !previous?.has(element) && !element.closest('[aria-hidden="true"],[inert]') && element.getClientRects().length
    );

    function scopeFor(control, geometry) {
        const article = control.closest(posts);
        if (article) return article;
        const videoPage = /^\/(?:reels?|stories)(?:\/|$)/.test(location.pathname);
        // The story viewer is a full-screen overlay without the main landmark.
        if (storyRoute()) {
            const landmark = control.closest('[role="dialog"],main,[role="main"]');
            if (landmark) return landmark;
            for (let node = control.parentElement; node && node !== document.body; node = node.parentElement) {
                const box = node.getBoundingClientRect();
                if (box.width >= innerWidth * .9 && box.height >= innerHeight * .9) return node;
            }
            return null;
        }
        if (directRoute()) {
            // The options menu opens over the shared Reel's viewer dialog; scope to that
            // dialog (the menu's own shell contains the control and is never the scope).
            let best = null;
            let bestArea = innerWidth * innerHeight * .4;
            for (const shell of document.querySelectorAll('[role="dialog"],[aria-modal="true"]')) {
                // The viewer dialog itself contains the More control; the options menu that
                // opens over it holds no large video, so the largest-video test excludes it.
                if (!shell.getClientRects().length) continue;
                for (const video of shell.querySelectorAll('video,img')) {
                    const area = visibleArea(video, shell, geometry);
                    if (area > bestArea) {
                        best = shell;
                        bestArea = area;
                    }
                }
            }
            return best;
        }
        const onPermalink = Boolean(permalinkKey(location.href));
        let imageScope = null;
        for (let parent = control.parentElement, depth = 0; parent && depth < 19; parent = parent.parentElement, depth++) {
            if (parent.matches('main,[role="main"],body')) break;
            const videos = parent.querySelectorAll('video');
            if (videos.length > 1 || parent.querySelector(posts)) break;
            if (videos.length === 1 && visibleArea(videos[0], parent, geometry)) return parent;
            // Image posts in the pager have no video at all: the first ancestor holding
            // exactly one large visible image is their scope, on any route (previously
            // only permalinks qualified, so pager image posts got no download rows).
            if (videos.length === 0 && !imageScope) {
                const images = Array.from(parent.querySelectorAll('img')).filter(node => visibleArea(node, parent, geometry));
                if (images.length === 1) {
                    if (videoPage || onPermalink) return parent;
                    imageScope = parent;
                }
            }
        }
        return imageScope;
    }

    function visibilityFor(element, geometry) {
        let info = geometry.get(element);
        if (!info) {
            const style = getComputedStyle(element);
            const hidden = style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0';
            const clipX = style.overflowX !== 'visible';
            const clipY = style.overflowY !== 'visible';
            const clip = !hidden && (clipX || clipY) ? element.getBoundingClientRect() : null;
            info = {hidden, clipX, clipY, clip};
            geometry.set(element, info);
        }
        return info;
    }

    function visibleArea(element, scope, geometry, minimum = 88) {
        if (element.closest('[hidden],[inert],[aria-hidden="true"]') || visibilityFor(element, geometry).hidden) return 0;
        const bounds = element.getBoundingClientRect();
        const minWidth = Math.max(minimum, bounds.width / 2);
        const minHeight = element instanceof HTMLAudioElement ? 22 : minimum;
        let left = Math.max(0, bounds.left);
        let right = Math.min(innerWidth, bounds.right);
        let top = Math.max(0, bounds.top);
        let bottom = Math.min(innerHeight, bounds.bottom);
        if (right - left < minWidth || bottom - top < minHeight) return 0;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (parent === document.body || parent === document.documentElement) break;
            const {hidden, clip, clipX, clipY} = visibilityFor(parent, geometry);
            if (hidden) return 0;
            if (clip) {
                if (clipX) {
                    left = Math.max(left, clip.left);
                    right = Math.min(right, clip.right);
                }
                if (clipY) {
                    top = Math.max(top, clip.top);
                    bottom = Math.min(bottom, clip.bottom);
                }
                if (right - left < minWidth || bottom - top < minHeight) return 0;
            }
            if (parent === scope || parent.matches('main,[role="main"]')) break;
        }
        return (right - left) * (bottom - top);
    }

    function permalinkKey(href) {
        if (!href) return '';
        try {
            const url = new URL(href, location.href);
            if (!['https://www.instagram.com', 'https://instagram.com'].includes(url.origin)) return '';
            const parts = url.pathname.split('/').filter(Boolean);
            const index = parts.length === 2 ? 0 :
                parts.length === 3 && !nonProfiles.has(parts[0].toLowerCase()) ? 1 : -1;
            if (index < 0 || !['p', 'reel', 'reels', 'tv'].includes(parts[index])) return '';
            const key = parts[index + 1];
            return /^[a-z0-9_-]{5,32}$/i.test(key) && key !== 'audio' ? key : '';
        } catch {
            return '';
        }
    }

    function boundPermalink(scope) {
        const key = permalinkKey(location.href);
        if (!key) return '';
        const meta = name => document.querySelector(`meta[property="${name}"]`)?.content;
        const canonical = meta('og:url') || document.querySelector('link[rel="canonical"]')?.href;
        if (permalinkKey(canonical) !== key) return '';
        const post = scope.matches(posts) ? scope : scope.closest(posts);
        const primary = document.querySelector('main article,main [role="article"],[role="main"] article');
        const keys = new Set(Array.from((post || scope).querySelectorAll('a[href]'))
            .slice(0, 32).map(link => permalinkKey(link.href)).filter(Boolean));
        if ([...keys].some(item => item !== key)) return '';
        if (!keys.has(key) && (!post || post !== primary)) {
            const main = document.querySelector('main,[role="main"]');
            const exactVideo = scope.matches('video') ? scope : scope.querySelector('video');
            if (!main || !exactVideo || main.querySelectorAll('video').length !== 1 ||
                main.querySelector('video') !== exactVideo) return '';
        }
        return key;
    }

    function addPublishedMedia(candidates) {
        const meta = name => document.querySelector(`meta[property="${name}"]`)?.content;
        for (const [type, tag] of [['Video', 'og:video'], ['Audio', 'og:audio']]) {
            if (candidates.some(candidate => candidate.type === type)) continue;
            const url = meta(`${tag}:secure_url`) || meta(`${tag}:url`) || meta(tag);
            if (url?.startsWith('https://')) candidates.push({url, type, area: 1});
        }
    }

    function completeCdnFile(href) {
        if (typeof href !== 'string' || href.length > 4096) return false;
        try {
            const url = new URL(href);
            return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
                ['cdninstagram.com', 'fbcdn.net'].some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain)) &&
                !/\.(?:mpd|m3u8|m4s|ts)$/i.test(url.pathname) &&
                ![...url.searchParams.keys()].some(key => /^(?:bytestart|byteend|range)$/i.test(key));
        } catch {
            return false;
        }
    }

    function embeddedRecord(key, root = document) {
        if (!key) return null;
        let budget = 1_500_000;
        let scanned = 0;
        for (const element of root.querySelectorAll('script[type="application/json"]')) {
            const source = element.textContent;
            if (!source || source.length > budget || !source.includes('"' + key + '"')) continue;
            budget -= source.length;
            const pending = [];
            try {
                pending.push(JSON.parse(source));
            } catch {
                continue;
            }
            while (pending.length && scanned++ < 24_000) {
                const value = pending.pop();
                if (!value || typeof value !== 'object') continue;
                if ((value.shortcode === key || value.code === key) &&
                    (Array.isArray(value.video_versions) || typeof value.video_dash_manifest === 'string' ||
                        Array.isArray(value.carousel_media) || value.image_versions2)) {
                    return value;
                }
                for (const child of Object.values(value)) {
                    if (child && typeof child === 'object') pending.push(child);
                }
            }
            if (budget <= 0 || scanned >= 24_000) break;
        }
        return null;
    }

    function audioFromManifest(manifest) {
        if (typeof manifest !== 'string' || manifest.length > 65_536 || /<!DOCTYPE/i.test(manifest)) return '';
        const xml = new DOMParser().parseFromString(manifest, 'application/xml');
        if (xml.documentElement.localName !== 'MPD' || xml.getElementsByTagName('ContentProtection').length) return '';
        const audioSets = Array.from(xml.getElementsByTagName('AdaptationSet'))
            .filter(set => set.getAttribute('contentType') === 'audio' || set.getAttribute('mimeType') === 'audio/mp4');
        if (audioSets.length !== 1) return '';
        const representations = Array.from(audioSets[0].getElementsByTagName('Representation'))
            .filter(track => (track.getAttribute('mimeType') || audioSets[0].getAttribute('mimeType')) === 'audio/mp4')
            .sort((a, b) => Number(b.getAttribute('bandwidth')) - Number(a.getAttribute('bandwidth')));
        for (const track of representations) {
            const base = Array.from(track.children).find(child => child.localName === 'BaseURL');
            if (base && Array.from(track.children).some(child => child.localName === 'SegmentBase')) {
                const url = base.textContent.trim();
                if (completeCdnFile(url)) return url;
            }
        }
        return '';
    }

    function selectedKey(payload, menuPage) {
        const menuKey = permalinkKey(menuPage);
        if (menuKey && payload.postKey && menuKey !== payload.postKey) return '';
        return menuKey || payload.postKey;
    }

    function embeddedSources(record, wanted) {
        if (!record) return [];
        if (typeof record.video_dash_manifest === 'string' &&
            /<(?:(?:[\w-]+):)?ContentProtection\b/i.test(record.video_dash_manifest)) return [];
        const items = [];
        if (wanted.includes('Video') && Array.isArray(record.video_versions)) {
            const source = record.video_versions.filter(item => completeCdnFile(item?.url))
                .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0];
            if (source) items.push({...dimensions(source.url, source.width, source.height), type: 'Video',
                alternatives: versions(record.video_versions).filter(item => item.url !== source.url)});
        }
        if (wanted.includes('Audio')) {
            const url = audioFromManifest(record.video_dash_manifest);
            if (url) items.push({url, type: 'Audio'});
        }
        return items;
    }

    function completeMedia(payload, requested, menuPage) {
        const key = selectedKey(payload, menuPage);
        if (!key) return payload;
        const record = embeddedRecord(key);
        if (!record) return payload;
        const prepared = withRenditions(payload, record);
        if (!payload.allowEmbedded || ![undefined, 'Video', 'Audio'].includes(requested)) return prepared;
        const wanted = (requested ? [requested] : ['Video', 'Audio'])
            .filter(type => !prepared.items.some(item => item.type === type));
        const exact = payload.carousel ? itemRecord(payload, record, sourceOf(payload.element), 'Video') : record;
        const items = embeddedSources(exact, wanted).map(item => ({...item, ...payload.details}));
        return {...prepared, items: [...prepared.items, ...items]};
    }

    async function readPostSources(page, key, controller) {
        const limit = 2 * 1024 * 1024;
        const timeout = setTimeout(() => controller.abort(), 9000);
        try {
            const response = await fetch(page, {
                mode: 'same-origin',
                credentials: 'same-origin',
                headers: {Accept: 'text/html,application/xhtml+xml'},
                redirect: 'error',
                signal: controller.signal
            });
            if (!response.ok || permalinkKey(response.url) !== key ||
                !response.headers.get('Content-Type')?.toLowerCase().startsWith('text/html') ||
                !response.body || Number(response.headers.get('Content-Length')) > limit) {
                return {failed: true, items: []};
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const text = [];
            let size = 0;
            for (;;) {
                const {done, value} = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > limit) return {failed: true, items: []};
                text.push(decoder.decode(value, {stream: true}));
            }
            text.push(decoder.decode());
            const template = document.createElement('template');
            template.innerHTML = text.join('');
            const items = embeddedSources(embeddedRecord(key, template.content), ['Video', 'Audio']);
            return {failed: false, items};
        } catch {
            return {failed: true, items: []};
        } finally {
            clearTimeout(timeout);
            controller.abort();
        }
    }

    async function resolveInPlace(payload, requested, menuPage, row) {
        const resolved = completeMedia(payload, requested, menuPage);
        if (!payload.streamedVideo || !payload.allowEmbedded || payload.carousel || !['Video', 'Audio'].includes(requested) ||
            resolved.items.some(item => item.type === requested)) return resolved;
        const key = selectedKey(payload, menuPage);
        if (!menuPage || !key || permalinkKey(menuPage) !== key || !/\/reel(?:s)?\//i.test(menuPage) ||
            menuPage.replace(/\/$/, '') === location.pathname.replace(/\/$/, '')) return resolved;
        let items;
        if (lastLookup?.key === key && lastLookup.until > Date.now()) {
            items = lastLookup.items;
        } else {
            row.textContent = 'Finding ' + requested.toLowerCase() + '…';
            activeLookup?.abort();
            const controller = new AbortController();
            activeLookup = controller;
            const result = await readPostSources(menuPage, key, controller);
            if (activeLookup === controller) activeLookup = null;
            if (result.failed) return {...resolved, lookupFailed: true};
            items = result.items;
            if (items.length) lastLookup = {key, items, until: Date.now() + 45_000};
        }
        return {...resolved, items: [...resolved.items, ...items.filter(item => item.type === requested)
            .map(item => ({...item, ...payload.details}))]};
    }

    // Instagram's story viewer uses both /stories/<name>/<id>/ and /stories/<name>/ forms.
    const storyRoute = () => /^\/stories\/(?:highlights\/\d+|[a-z0-9._]{1,30}(?:\/\d+)?)\/?$/i.test(location.pathname);
    const directRoute = () => /^\/direct\/t\/[a-z0-9_-]+(?:\/|$)/i.test(location.pathname);
    const selection = () => ({items: [], href: location.href, generation});

    // A Reel shared in a chat opens in a viewer dialog over the thread. Inside that dialog the
    // player is a Reel with a Reel's own menu, not a message attachment, so it follows the
    // Reel paths; inline attachments in the thread itself keep the direct handling untouched.
    function sharedReelDialog(element) {
        if (!(element instanceof HTMLVideoElement || element instanceof HTMLImageElement)) return null;
        const shell = element.closest('[role="dialog"],[aria-modal="true"]');
        return shell && visibleArea(element, shell, new Map()) >= innerWidth * innerHeight * .4 ? shell : null;
    }

    function dialogReelKey(scope) {
        const keys = new Set(Array.from(scope.querySelectorAll('a[href]')).slice(0, 32)
            .map(link => permalinkKey(link.href)).filter(Boolean));
        return keys.size === 1 ? [...keys][0] : '';
    }
    const sourceOf = element => element.currentSrc || element.src || '';
    const slideSelector = 'li,[role="listitem"],[aria-roledescription="slide" i]';
    const dimensions = (url, width, height) => ({url, width: Number(width) || 0, height: Number(height) || 0});

    function versions(candidates) {
        if (!Array.isArray(candidates)) return [];
        return candidates.slice(0, 32).filter(item => completeCdnFile(item?.url) &&
            Number(item.width) > 0 && Number(item.height) > 0)
            .map(item => dimensions(item.url, item.width, item.height))
            .sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 5);
    }

    function imageAlternatives(image) {
        const width = image.naturalWidth;
        const height = image.naturalHeight;
        if (!width || !height || !image.srcset) return [];
        return versions(image.srcset.split(',').slice(0, 20).map(entry => {
            const [url, size] = entry.trim().split(/\s+/);
            const ratio = size?.endsWith('w') ? Number(size.slice(0, -1)) / width :
                size?.endsWith('x') ? Number(size.slice(0, -1)) : 0;
            return dimensions(url, Math.round(width * ratio), Math.round(height * ratio));
        }));
    }

    function fileKey(value) {
        if (!completeCdnFile(value)) return null;
        const path = new URL(value).pathname;
        return /\/[^/]+\.(?:jpe?g|png|webp|mp4|gif|webm|avif)$/i.test(path) ? path : null;
    }

    function sameFile(first, second) {
        if (!first || !second) return false;
        return first === second || (fileKey(first) !== null && fileKey(first) === fileKey(second));
    }

    function storyIdentity(element, scope) {
        if (!storyRoute() || !scope?.isConnected) return '';
        const active = Array.from(scope.querySelectorAll('[aria-current="step"],[role="progressbar"][aria-current="true"]'))
            .filter(node => node.getClientRects().length);
        if (active.length > 1) return '';
        const marker = active[0]?.getAttribute('aria-label') || active[0]?.getAttribute('aria-valuetext') || '';
        const key = sourceOf(element) || element.poster;
        return key ? location.pathname + '\n' + marker.slice(0, 120) + '\n' + key : '';
    }

    function usableMedia(element) {
        if (element instanceof HTMLVideoElement && element.mediaKeys) return false;
        return !element.closest('[hidden],[inert],[aria-hidden="true"],[data-ig-browser-download]');
    }

    function titleDetails(scope) {
        if (directRoute() || !scope) return {};
        const header = scope.querySelector('header');
        const creators = new Set(Array.from(header?.querySelectorAll('a[href]') || []).slice(0, 16)
            .filter(link => link.origin === location.origin)
            .map(link => /^\/([a-z0-9._]{1,30})\/$/i.exec(link.pathname)?.[1])
            .filter(name => name && !nonProfiles.has(name.toLowerCase())));
        const time = scope.querySelector('header time[datetime],a time[datetime]');
        const date = time?.closest('a[href]') && permalinkKey(time.closest('a[href]').href) === uniquePostKey(scope)
            ? time.dateTime : undefined;
        return {creator: creators.size === 1 ? [...creators][0] : undefined, date};
    }

    function directItem(element, type = element instanceof HTMLVideoElement ? 'Video' :
            element instanceof HTMLAudioElement ? 'Audio' : 'Image') {
        const url = sourceOf(element);
        if (!usableMedia(element) || !completeCdnFile(url)) return null;
        const image = element instanceof HTMLImageElement;
        const width = image ? element.naturalWidth : element.videoWidth || 0;
        const height = image ? element.naturalHeight : element.videoHeight || 0;
        return {...dimensions(url, width, height), type, alternatives: image ? imageAlternatives(element) : []};
    }

    function carouselFor(scope, element) {
        const slide = element?.closest(slideSelector);
        const list = slide?.parentElement;
        if (!list || !scope.contains(list) || list.children.length < 2 || list.children.length > maxItems) return null;
        const available = [];
        const children = Array.from(list.children);
        if (children.some(child => !child.matches(slideSelector))) return null;
        const current = children.indexOf(slide);
        const marked = children.filter(child =>
            ['true', 'step'].includes(child.getAttribute('aria-current')) || child.getAttribute('aria-selected') === 'true');
        if (marked.length > 1 || (marked.length === 1 && marked[0] !== slide)) return null;
        for (const [index, child] of children.entries()) {
            const video = child.querySelector('video');
            const pictures = Array.from(child.querySelectorAll('img')).slice(0, 8)
                .filter(img => img.naturalWidth >= 180 && img.naturalHeight >= 120);
            const node = video || (pictures.length === 1 ? pictures[0] : null);
            if (!node || (video && child.querySelectorAll('video').length !== 1)) continue;
            // Swiped-out slides may be marked aria-hidden. Their exposed complete files can be selected as a batch.
            const url = sourceOf(node);
            if (!completeCdnFile(url) || video?.mediaKeys) continue;
            const item = {
                ...dimensions(url, node.naturalWidth || node.videoWidth, node.naturalHeight || node.videoHeight),
                type: video ? 'Video' : 'Image',
                alternatives: video ? [] : imageAlternatives(node)
            };
            available.push({...item, index: index + 1});
        }
        return {available, current, total: children.length, element: list};
    }

    function recordItems(record, type, index) {
        if (!record || typeof record !== 'object' ||
            /<(?:(?:[\w-]+):)?ContentProtection\b/i.test(record.video_dash_manifest || '')) return [];
        const candidates = versions(type === 'Video' ? record.video_versions : record.image_versions2?.candidates);
        return candidates.length ? [{...candidates[0], type, alternatives: candidates.slice(1), index}] : [];
    }

    function itemRecord(payload, record, file, type) {
        const children = record?.carousel_media;
        if (!Array.isArray(children)) return type === 'Video' || type === 'Image' ? record : null;
        if (!payload.carousel || children.length < 2 || children.length > maxItems) return null;
        const preview = payload.element instanceof HTMLVideoElement ? payload.element.poster : '';
        const matches = children.filter(child => {
            if (child.media_type !== (type === 'Video' ? 2 : 1)) return false;
            const candidates = type === 'Video' ? child.video_versions : child.image_versions2?.candidates;
            return versions(candidates).some(item => sameFile(file, item.url)) ||
                (preview && versions(child.image_versions2?.candidates).some(item => sameFile(preview, item.url)));
        });
        if (matches.length !== 1) return null;
        if (payload.carousel.total === children.length && children[payload.carousel.current] !== matches[0]) return null;
        return matches[0];
    }

    function withRenditions(payload, record) {
        return {...payload, items: payload.items.map(item => {
            if (item.type !== 'Image' && item.type !== 'Video') return item;
            const child = itemRecord(payload, record, item.url, item.type);
            const exposed = recordItems(child, item.type).flatMap(source => [source, ...source.alternatives]);
            const creator = record?.owner || record?.user;
            const publicDetails = item.type === 'Image' && creator?.is_private === false && item.creator &&
                creator.username?.toLowerCase() === item.creator.toLowerCase() &&
                [...versions(child?.image_versions2?.candidates)].some(image => sameFile(image.url, item.url));
            return {...item, publicDetails: !!publicDetails, alternatives: [...(item.alternatives || []), ...exposed]};
        })};
    }

    function downloadChoices(scope, geometry, chosen) {
        const result = selection();
        if (!scope?.isConnected) return result;
        const article = scope.matches(posts) ? scope : scope.closest(posts);
        const nodes = chosen ? [chosen] : scope.matches(media) ? [scope] :
            Array.from(scope.querySelectorAll(media)).slice(0, 40);
        const visible = nodes.filter(node => (!article || node.closest(posts) === article) && usableMedia(node))
            .map(node => ({node, area: visibleArea(node, scope === node ? node.parentElement : scope, geometry)}))
            .filter(entry => entry.area > 0)
            .sort((a, b) => b.area - a.area);
        const first = visible[0];
        if (!first) return result;
        const overlaps = (a, b) => {
            const one = a.getBoundingClientRect();
            const two = b.getBoundingClientRect();
            return Math.min(one.right, two.right) - Math.max(one.left, two.left) > one.width * .75 &&
                Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > one.height * .75;
        };
        const video = visible.find(entry => entry.node instanceof HTMLVideoElement &&
            (entry.node === first.node || overlaps(first.node, entry.node)));
        const element = video?.node || first.node;
        if (visible.some(entry => entry.node !== element && entry.area >= first.area * .85 &&
            (entry.node.closest(slideSelector) !== element.closest(slideSelector) ||
                !overlaps(element, entry.node) || entry.node instanceof HTMLVideoElement && entry.node !== video?.node ||
                !(element instanceof HTMLVideoElement) && sourceOf(element) !== sourceOf(entry.node)))) return result;
        const story = storyRoute() ? storyIdentity(element, scope) : '';
        if (storyRoute() && !story) return result;
        const item = directItem(element);
        const carousel = !story && article ? carouselFor(article, element) : null;
        if (!carousel && element.closest('[aria-current="false"],[aria-selected="false"]')) return result;
        const reelDialog = !story && sharedReelDialog(element);
        const postKey = story ? '' : reelDialog ? dialogReelKey(scope) :
            directRoute() ? '' : boundPermalink(article || scope) || uniquePostKey(article || scope);
        const details = titleDetails(article || scope);
        const items = item ? [{...item, ...details, index: carousel ? carousel.current + 1 : undefined}] : [];
        const streamedVideo = element instanceof HTMLVideoElement && sourceOf(element).startsWith('blob:');
        if (element instanceof HTMLVideoElement && completeCdnFile(element.poster)) {
            items.push({url: element.poster, type: 'Cover image', ...details});
        }
        if (element instanceof HTMLVideoElement && !story && !carousel && boundPermalink(article || scope) === postKey && postKey) {
            const published = [];
            addPublishedMedia(published);
            for (const source of published) if (!items.some(item => item.type === source.type)) items.push({...source, ...details});
        }
        const allowEmbedded = streamedVideo && !story && !element.mediaKeys && (!directRoute() || !!reelDialog);
        return {...result, items, streamedVideo, postKey, carousel, element, scope, story, allowEmbedded, details};
    }

    function uniquePostKey(scope) {
        if (!scope?.matches(posts)) return '';
        const dateLink = scope.querySelector('header time[datetime],a time[datetime]')?.closest('a[href]');
        const dateKey = permalinkKey(dateLink?.href);
        if (dateKey) return dateKey;
        const keys = new Set(Array.from(scope.querySelectorAll('a[href]')).slice(0, 32)
            .map(link => permalinkKey(link.href)).filter(Boolean));
        return keys.size === 1 ? [...keys][0] : '';
    }

    function albumItems(payload, menuPage) {
        const record = embeddedRecord(selectedKey(payload, menuPage));
        const children = record?.carousel_media;
        if (Array.isArray(children) && children.length <= maxItems &&
            itemRecord(payload, record, sourceOf(payload.element), payload.element instanceof HTMLVideoElement ? 'Video' : 'Image')) {
            const items = children.flatMap((child, index) =>
                recordItems(child, child.media_type === 2 ? 'Video' : 'Image', index + 1));
            if (items.length >= payload.carousel.available.length) {
                const complete = Number(record.carousel_media_count) === children.length && items.length === children.length;
                const creator = record?.owner || record?.user;
                const publicDetails = creator?.is_private === false && payload.details.creator &&
                    creator.username?.toLowerCase() === payload.details.creator.toLowerCase();
                return {items: items.map(item => ({...item, ...payload.details, publicDetails: !!publicDetails})), complete};
            }
        }
        return {items: payload.carousel.available.map(item => ({...item, ...payload.details})), complete: false};
    }

    function visibleStorySet(payload) {
        if (!payload.story || /^\/stories\/highlights\//.test(location.pathname)) return null;
        const owner = location.pathname.split('/')[2];
        const ownerPath = '/stories/' + owner + '/';
        const group = payload.element.closest('[role="listitem"],[aria-roledescription="slide" i]');
        const list = group?.parentElement;
        if (!list || !payload.scope.contains(list) || list.children.length < 2 || list.children.length > maxItems) return null;
        const items = [];
        const ids = new Set();
        let foundCurrent = false;
        for (const [index, card] of Array.from(list.children).entries()) {
            const links = Array.from(card.querySelectorAll('a[href*="/stories/"]')).slice(0, 10)
                .filter(link => link.origin === location.origin && link.pathname.startsWith(ownerPath) &&
                    /^\d+\/?$/.test(link.pathname.slice(ownerPath.length)));
            if (links.length !== 1 || ids.has(links[0].pathname)) continue;
            ids.add(links[0].pathname);
            const mediaNodes = Array.from(card.querySelectorAll('video,img')).slice(0, 10)
                .filter(node => node instanceof HTMLVideoElement || node.naturalWidth >= 180 && node.naturalHeight >= 120);
            if (mediaNodes.length !== 1 || mediaNodes[0] instanceof HTMLVideoElement && mediaNodes[0].mediaKeys) continue;
            const node = mediaNodes[0];
            const url = sourceOf(node);
            if (!completeCdnFile(url)) continue;
            foundCurrent ||= node === payload.element && links[0].pathname.replace(/\/$/, '') === location.pathname.replace(/\/$/, '');
            items.push({...dimensions(url, node.naturalWidth || node.videoWidth, node.naturalHeight || node.videoHeight),
                type: node instanceof HTMLVideoElement ? 'Video' : 'Image', index: index + 1, ...payload.details});
        }
        return foundCurrent && items.length > 1 ? {items, complete: false} : null;
    }

    function mediaPicker(row, {items, complete}, save) {
        if (!items.length) return;
        const picker = document.createElement('section');
        picker.dataset.igBrowserImagePicker = '';
        picker.setAttribute('aria-label', 'Choose media files');
        Object.assign(picker.style, {padding: '12px', textAlign: 'start'});
        const caption = document.createElement('div');
        caption.textContent = complete ? 'Select files from the complete carousel' : 'Select from the files Instagram has loaded';
        picker.append(caption);
        const list = document.createElement('div');
        Object.assign(list.style, {maxHeight: 'min(38vh, 280px)', overflowY: 'auto'});
        const checks = items.map((item, index) => {
            const label = document.createElement('label');
            Object.assign(label.style, {display: 'flex', alignItems: 'center', gap: '8px', minHeight: '44px'});
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            label.append(checkbox, item.type + ' ' + (item.index || index + 1));
            list.append(label);
            return checkbox;
        });
        picker.append(list);
        const selected = document.createElement('button');
        selected.type = 'button';
        const all = document.createElement('button');
        all.type = 'button';
        all.textContent = complete ? 'Save all files' : 'Save available files';
        const refresh = () => {
            const count = checks.filter(node => node.checked).length;
            selected.textContent = count ? 'Save selected (' + count + ')' : 'Save selected';
            selected.disabled = !count;
        };
        list.addEventListener('change', refresh);
        selected.addEventListener('click', event => {
            if (event.isTrusted) save(items.filter((_, index) => checks[index].checked));
        });
        all.addEventListener('click', event => {
            if (event.isTrusted) save(items);
        });
        for (const button of [selected, all]) Object.assign(button.style, {
            display: 'block', width: '100%', minHeight: '44px', color: 'inherit'
        });
        refresh();
        picker.append(selected, all);
        row.replaceWith(picker);
        checks[0]?.focus();
    }

    function profileChoices(control, specific) {
        const segments = location.pathname.split('/').filter(Boolean);
        if (segments.length !== 1 || !/^[a-z0-9._]{1,30}$/i.test(segments[0]) ||
            nonProfiles.has(segments[0].toLowerCase())) return null;
        const main = document.querySelector('main,[role="main"]');
        if (!main) return null;
        const picture = specific || Array.from(main.querySelectorAll('header img[alt*="profile picture" i]')).slice(0, 8)
            .find(img => {
                const header = img.closest('header');
                return header && (!control || header.contains(control));
            });
        if (!(picture instanceof HTMLImageElement) || !main.contains(picture) ||
            !visibleArea(picture, main, new Map(), 44)) return null;
        const highlight = picture.closest('a[href*="/stories/highlights/"]');
        if (!picture.closest('header') && !highlight) return null;
        if (highlight && highlight.origin !== location.origin) return null;
        const creator = segments[0];
        const item = directItem(picture, highlight ? 'Image' : 'Profile picture');
        return item ? {...selection(), items: [{...item, creator}], element: picture, scope: main, preview: true} : null;
    }

    function inspectVisible() {
        if (directRoute()) {
            // A shared Reel's viewer dialog over the thread is inspectable exactly like a
            // Reel anywhere else; a bare thread without one stays attachment-only.
            let best = null;
            let bestArea = innerWidth * innerHeight * .4;
            for (const video of document.querySelectorAll('video,img')) {
                const shell = sharedReelDialog(video);
                if (!shell) continue;
                const area = visibleArea(video, shell, new Map());
                if (area > bestArea) {
                    best = {shell, video};
                    bestArea = area;
                }
            }
            return best ? stage(completeMedia(downloadChoices(best.shell, new Map(), best.video))) : selection();
        }
        const profile = profileChoices();
        if (profile) return stage(profile);
        const geometry = new Map();
        const center = document.elementsFromPoint(innerWidth / 2, innerHeight / 2);
        const dialog = center.map(element => element.closest(menus)).find(Boolean);
        const visible = dialog ? center.filter(element => dialog.contains(element)) : center;
        const article = visible.map(element => element.closest(posts)).find(Boolean);
        const main = dialog || document.querySelector('main,[role="main"]');
        const hit = visible.find(element => element.matches('img,video') && visibleArea(element, main, geometry));
        const scope = article || (storyRoute() && (hit || main) ? main : hit && (permalinkKey(location.href) ||
            /^\/reels(?:\/|$)/.test(location.pathname)) ? hit : null);
        if (!scope) return selection();
        const payload = downloadChoices(scope, geometry, scope === hit ? hit : undefined);
        const prepared = completeMedia(payload, undefined);
        return stage(prepared);
    }

    function commentGif(element) {
        if (!(element instanceof HTMLImageElement) || element.closest('a[href],header') || directRoute() || storyRoute()) return null;
        const url = sourceOf(element);
        let source;
        try { source = new URL(url); } catch { return null; }
        if (source.protocol !== 'https:' || source.username || source.password || source.port ||
            !/(?:^|\.)fbsbx\.com$/i.test(source.hostname) ||
            [...source.searchParams.keys()].some(key => /^(bytestart|byteend|range)$/i.test(key))) return null;
        const scope = element.closest('li,[role="listitem"],[role="row"]');
        const links = scope ? Array.from(scope.querySelectorAll('a[href]')).slice(0, 12) : [];
        if (!links.some(link => link.origin === location.origin && /^\/(?:p|reel)\/[\w-]+\/c\/\d+\/?$/i.test(link.pathname)) ||
            !visibleArea(element, scope, new Map(), 36)) return null;
        return {...selection(), items: [{url, type: 'GIF'}], element, scope};
    }

    function photoMusic(card) {
        if (!card?.matches(posts) || card.querySelector('video,audio[controls]') || storyRoute() || directRoute()) return null;
        const photo = downloadChoices(card, new Map());
        if (photo.items[0]?.type !== 'Image' || !photo.postKey || photo.carousel) return null;
        const record = embeddedRecord(photo.postKey);
        if (record?.media_type !== 1 || !versions(record.image_versions2?.candidates)
            .some(item => sameFile(item.url, photo.items[0].url))) return null;
        const candidates = [];
        const clean = value => typeof value === 'string' ? value.trim().slice(0, 100) : '';
        for (const root of [record.music_metadata, record.music_info, record.music_asset_info, record.music]) {
            if (!root || typeof root !== 'object') continue;
            const queue = [{node: root, depth: 0}];
            for (let count = 0; queue.length && count < 96; count++) {
                const {node, depth} = queue.pop();
                const metadata = node.music_asset_info || node.asset_info || node;
                const clip = node.music_consumption_info || node.clip_info || node;
                const url = metadata.progressive_download_url;
                const start = clip.audio_asset_start_time_in_ms;
                const length = clip.overlap_duration_in_ms;
                const title = clean(metadata.title);
                const artist = clean(metadata.display_artist);
                if (title || artist || completeCdnFile(url)) {
                    const playable = !metadata.is_encrypted && !metadata.is_drm_protected &&
                        completeCdnFile(url) && typeof start === 'number' && typeof length === 'number' &&
                        Number.isFinite(start) && start >= 0 && start <= 600_000 && Number.isFinite(length) &&
                        length >= 500 && length <= 90_000;
                    candidates.push({title, artist, url: playable ? url : '', start: start / 1000, length: length / 1000});
                }
                if (depth >= 4) continue;
                for (const key of ['music_info', 'music_data', 'music_metadata', 'music_asset_info', 'asset_info', 'track', 'audio']) {
                    if (node[key] && typeof node[key] === 'object') queue.push({node: node[key], depth: depth + 1});
                }
            }
        }
        const playable = candidates.filter(item => item.url);
        const distinct = new Set(playable.map(item => item.url + '\n' + item.start + '\n' + item.length));
        if (distinct.size === 1) return {...playable[0], photo: photo.element, source: sourceOf(photo.element)};
        const credits = candidates.filter(item => item.title || item.artist);
        const creditsByName = new Set(credits.map(item => item.title + '\n' + item.artist));
        return creditsByName.size === 1 ? {...credits[0], url: ''} : null;
    }

    function contextSelection(element) {
        if (!element?.matches('img,video,audio')) return null;
        const standaloneImage = profileChoices(undefined, element) || commentGif(element);
        if (standaloneImage) return standaloneImage;
        if (directRoute()) {
            const shell = sharedReelDialog(element);
            if (shell) return completeMedia(downloadChoices(shell, new Map(), element));
            const message = element.closest('[role="row"],[role="listitem"],[role="group"]');
            const input = element.closest('[aria-label]');
            const aria = [input?.getAttribute('aria-label'), message?.getAttribute('aria-label'), element.alt]
                .filter(Boolean).join(' ').slice(0, 240);
            const attachment = element.matches('video,audio') || /\b(?:photo|picture|image|attachment|gif)\b/i.test(aria);
            if (!attachment || !message || !message.closest('main,[role="main"]') ||
                element.closest('a[href]') || message.querySelector('a[href]') ||
                /\b(?:view once|disappearing|allow replay|tap to view|opened)\b/i.test(
                    (message.getAttribute('aria-label') || '') + ' ' + message.textContent.slice(0, 160)) ||
                element instanceof HTMLImageElement && (element.naturalWidth < 144 || element.naturalHeight < 120 ||
                    /profile picture|avatar/i.test(element.alt))) return null;
            const candidates = Array.from(message.querySelectorAll('img,video,audio')).slice(0, 9).filter(node =>
                node.matches('video,audio') || node.naturalWidth >= 144 && node.naturalHeight >= 120);
            if (candidates.length !== 1 || candidates[0] !== element) return null;
            const item = directItem(element);
            return item ? {...selection(), items: [item], element, scope: message, direct: true} : null;
        }
        const scope = element.closest(posts) || (storyRoute() ? element.closest('main,[role="main"],[role="dialog"]') : null) ||
            (permalinkKey(location.href) || /^\/reels(?:\/|$)/.test(location.pathname) ? element : null);
        if (!scope) return null;
        return completeMedia(downloadChoices(scope, new Map(), element));
    }

    let pendingSelection;
    let selectionId = 0;
    function stage(payload) {
        const items = payload.items.slice(0, maxItems).map(item => ({
            ...item,
            alternatives: payload.batch ? [] : (item.alternatives || []).filter(source => source.url !== item.url).slice(0, 5)
        }));
        const {href, streamedVideo, lookupFailed, requested, batch, complete, preview, direct} = payload;
        const token = ++selectionId;
        if (items.length && payload.element) {
            pendingSelection = {token, element: payload.element, scope: payload.scope, source: sourceOf(payload.element),
                href, generation, story: payload.story, index: payload.carousel?.current, list: payload.carousel?.element,
                postKey: payload.postKey, postScope: payload.scope?.closest(posts), direct,
                urls: new Set(items.flatMap(item => [item.url, ...item.alternatives.map(source => source.url)]))};
        } else pendingSelection = null;
        return {href, generation, items, token: pendingSelection?.token, streamedVideo, lookupFailed,
            requested, batch, complete, preview, direct};
    }

    function verify(token, urls = []) {
        const saved = pendingSelection;
        if (!saved || saved.token !== token || saved.href !== location.href || saved.generation !== generation ||
            !saved.element.isConnected || !saved.scope?.isConnected || sourceOf(saved.element) !== saved.source) return false;
        if (!urls.every(url => saved.urls.has(url))) return false;
        if (saved.story && storyIdentity(saved.element, saved.scope) !== saved.story) return false;
        if (saved.list && (saved.element.closest(slideSelector) !== saved.list.children[saved.index] ||
            !visibleArea(saved.element, saved.list, new Map()))) return false;
        // A shared Reel's dialog is bound by element and source (above), like a pager card;
        // its article carries no permalink of its own to re-derive the key from.
        const dialogBound = directRoute() && saved.scope?.closest?.('[role="dialog"],[aria-modal="true"]');
        if (!dialogBound && saved.postKey && saved.postScope && uniquePostKey(saved.postScope) !== saved.postKey &&
            boundPermalink(saved.postScope) !== saved.postKey) return false;
        if (!visibleArea(saved.element, saved.scope, new Map(), saved.direct ? 24 : 44) &&
            !(saved.direct && saved.element instanceof HTMLAudioElement && !saved.element.paused)) return false;
        if (saved.direct) {
            const current = contextSelection(saved.element);
            if (!current?.direct || current.scope !== saved.scope) return false;
        }
        return true;
    }

    function inspectAt(x, y, width, height) {
        const viewport = window.visualViewport;
        const px = x / width * (viewport?.width || innerWidth) + (viewport?.offsetLeft || 0);
        const py = y / height * (viewport?.height || innerHeight) + (viewport?.offsetTop || 0);
        const nodes = document.elementsFromPoint(px, py);
        const first = nodes[0];
        if (!first || first.closest('input,textarea,[contenteditable],[role="textbox"]')) return null;
        const card = first.closest(posts + ',[role="row"],[role="dialog"],main,header');
        const element = nodes.slice(0, 8).find(node => node.matches(media) && (!card || card.contains(node)));
        const payload = contextSelection(element);
        return payload?.items.length ? stage(payload) : null;
    }

    function refreshAutoScroll() {
        const page = window.__igBrowserPage;
        if (!autoScrollRow?.isConnected || !page) return;
        const enabled = page.settings.auto_advance === true;
        autoScrollRow.setAttribute('aria-checked', String(enabled));
        autoScrollRow.textContent = enabled ? page.settings.auto_scroll_on : page.settings.auto_scroll_off;
    }

    function makeAutoScrollRow(dialog, payload, reel, buttons, makeRow) {
        const page = window.__igBrowserPage;
        if (!reel || !page?.settings.page_signals || page.generation !== payload.generation ||
            [...buttons.keys()].some(label => /^(?:(?:turn (?:on|off)|enable|disable) )?auto[- ]?scroll(?: reels)?$/i.test(label))) return null;
        const row = makeRow('Auto-scroll', page.settings.auto_scroll_off);
        row.setAttribute('role', 'switch');
        const menuAttempt = attempt;
        const reelSource = sourceOf(payload.element);
        row.addEventListener('click', event => {
            if (!event.isTrusted || !dialog.isConnected || !row.isConnected || attempt !== menuAttempt ||
                page.generation !== payload.generation || location.href !== payload.href || page.settings.suspended ||
                !reel.isConnected || sourceOf(payload.element) !== reelSource ||
                !window.__igBrowserReelLayout?.isCurrent(reel)) return;
            event.stopPropagation();
            window.igBrowserSignals.postMessage(JSON.stringify({
                kind: 'reel-auto-scroll', href: payload.href, generation: payload.generation,
                enabled: page.settings.auto_advance !== true
            }));
        });
        autoScrollRow = row;
        return row;
    }

    function addItem(dialog, payload, resolve, reel) {
        if (dialog.querySelector('[data-ig-browser-download]')) return true;
        const buttons = new Map();
        let hasPostAction = false;
        for (const button of dialog.querySelectorAll(controls)) {
            const label = normalized(button.textContent);
            if (!buttons.has(label)) buttons.set(label, button);
            if (postActions.has(label)) hasPostAction = true;
        }
        const named = label => buttons.get(label);
        const nativeDownload = named('download') || named('download media');
        const page = window.__igBrowserPage;
        const reelView = page?.reelView;
        const canOpenReel = reelView?.eligible(payload.element) && !named('full-page view');
        if (nativeDownload && !reel && !canOpenReel) return true;
        const reference = named('copy link') || named('copy profile url') || named('copy profile link') ||
            named('go to post') || named('save') || named('about this account') || named('cancel');
        if (!reference || !hasPostAction) return false;
        const postLink = named('go to post')?.querySelector('a[href]') || named('go to post')?.closest('a[href]');
        const reelPage = postLink?.origin === location.origin && permalinkKey(postLink.href) ? postLink.pathname : undefined;
        const justifyContent = getComputedStyle(reference).justifyContent;
        const minHeight = Math.max(44, Math.round(reference.getBoundingClientRect().height)) + 'px';
        const cancel = named('cancel') || named('close') ||
            dialog.querySelector('button[aria-label="Close" i],[role="button"][aria-label="Close" i]');
        const dismiss = () => {
            if (cancel?.isConnected) cancel.click();
        };
        const items = new Set(payload.items.map(item => item.type));
        if (payload.streamedVideo) {
            items.add('Video');
            items.add('Audio');
        }
        if (items.has('Video')) items.add('Audio');
        if (!items.size) items.add('Media');
        if (payload.carousel || visibleStorySet(payload)) items.add('Choose files');
        const rows = document.createDocumentFragment();
        function makeRow(type, label) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = reference.className;
            row.dataset.igBrowserDownload = type;
            row.textContent = label;
            Object.assign(row.style, {
                display: 'flex',
                width: '100%',
                minHeight,
                boxSizing: 'border-box',
                alignItems: 'center',
                justifyContent: justifyContent === 'normal' ? 'center' : justifyContent
            });
            return row;
        }
        const autoScroll = makeAutoScrollRow(dialog, payload, reel, buttons, makeRow);
        if (autoScroll) rows.append(autoScroll);
        if (canOpenReel) {
            const fullPage = makeRow('Full-page view', page.settings.reel_full_page);
            const source = sourceOf(payload.element);
            const menuAttempt = attempt;
            fullPage.addEventListener('click', event => {
                if (!event.isTrusted || !dialog.isConnected || attempt !== menuAttempt ||
                    location.href !== payload.href || page.generation !== payload.generation ||
                    sourceOf(payload.element) !== source || !reelView.eligible(payload.element)) return;
                event.stopPropagation();
                dismiss();
                reelView.open(payload.element);
            });
            rows.append(fullPage);
        }
        if (nativeDownload) items.clear();
        let resolving = false;
        for (const type of items) {
            // Stories read better as "story" media than "post" media.
            const storyWords = {Image: 'Download story image', 'Cover image': 'Download story cover image',
                Video: 'Download story video', Audio: 'Download story audio', 'Profile picture': 'Download profile picture'};
            const label = type === 'Choose files' ? 'Choose files…' :
                (storyRoute() ? storyWords[type] : null) || actionLabels[type] || 'Download media';
            const row = makeRow(type, label);
            row.addEventListener('click', async event => {
                if (!event.isTrusted || resolving) return;
                event.preventDefault();
                event.stopPropagation();
                resolving = true;
                const token = attempt;
                const stillOpen = () => token === attempt && location.href === payload.href && generation === payload.generation &&
                    dialog.isConnected && dialog.getClientRects().length;
                try {
                    const current = resolve();
                    const sameItem = current?.element === payload.element && (!payload.story || current.story === payload.story) &&
                        current.postKey === payload.postKey && (!!current.carousel === !!payload.carousel) &&
                        current.carousel?.current === payload.carousel?.current;
                    if (!sameItem || !stillOpen()) {
                        if (stillOpen()) bridge.postMessage(JSON.stringify(selection()));
                        return;
                    }
                    if (type === 'Choose files') {
                        const album = current.carousel ? albumItems(current, reelPage) : visibleStorySet(current);
                        if (!album?.items.length) return;
                        mediaPicker(row, album, chosen => {
                            if (!stillOpen() || !chosen.length) return;
                            const best = chosen.map(item => {
                                const candidates = [item, ...(item.alternatives || [])];
                                const source = candidates.reduce((one, two) =>
                                    two.width * two.height > one.width * one.height ? two : one);
                                return {...item, url: source.url, width: source.width, height: source.height};
                            });
                            const offer = stage({...current, items: best, batch: true, complete: album.complete});
                            if (!verify(offer.token)) return;
                            dismiss();
                            bridge.postMessage(JSON.stringify(offer));
                        });
                        return;
                    }
                    const wanted = type === 'Media' ? undefined : type;
                    const resolved = await resolveInPlace(current, wanted, reelPage, row);
                    if (!stillOpen()) return;
                    const offer = stage({...resolved, requested: wanted,
                        items: wanted ? resolved.items.filter(item => item.type === wanted) : resolved.items});
                    if (offer.token && !verify(offer.token)) return;
                    dismiss();
                    bridge.postMessage(JSON.stringify(offer));
                } finally {
                    row.textContent = label;
                    resolving = false;
                }
            });
            rows.append(row);
        }
        if (cancel?.parentElement === reference.parentElement) cancel.before(rows);
        else reference.after(rows);
        refreshAutoScroll();
        return true;
    }

    function watchOptions(control, followsPress = false) {
        if (generation === undefined || !control || !moreLabels.has(optionLabel(control))) return;
        const now = performance.now();
        if (followsPress && now - lastPress < 750 && lastControl?.deref() === control) return;
        lastControl = new WeakRef(control);
        lastPress = now;
        const token = ++attempt;
        activeLookup?.abort();
        cancelAnimationFrame(menuFrame);
        clearTimeout(menuRetry);
        menuObserver?.disconnect();
        menuObserver = undefined;
        const profile = profileChoices(control);
        const geometry = new Map();
        const scope = profile ? null : scopeFor(control, geometry);
        if (!profile && !scope) return;
        const before = new Set(shownMenus());
        const route = location.href;
        const resolve = () => profile ? profileChoices(control) : downloadChoices(scope, new Map());
        const payload = profile || downloadChoices(scope, geometry);
        if (!payload.element) return;
        const initialSource = sourceOf(payload.element);
        const layout = window.__igBrowserReelLayout;
        const reel = layout?.cardFor(payload.element);
        const reelMenu = reel?.contains(control) && layout.isCurrent(reel) &&
            !reel.hasAttribute('data-ig-browser-sponsored-reel') ? reel : null;
        const retryDelays = [80, 220, 450, 900, 1500];
        let next = 0;
        function checkMenu() {
            if (attempt !== token || location.href !== route) {
                menuObserver?.disconnect();
                return;
            }
            if (shownMenus(before).reverse().some(dialog => addItem(dialog, payload, () =>
                sourceOf(payload.element) === initialSource ? resolve() : null, reelMenu))) {
                menuObserver?.disconnect();
                return;
            }
            const elapsed = performance.now() - now;
            while (retryDelays[next] <= elapsed) next++;
            if (next < retryDelays.length) menuRetry = setTimeout(checkMenu, retryDelays[next++] - elapsed);
            else menuObserver?.disconnect();
        }
        menuFrame = requestAnimationFrame(checkMenu);
        // The retry ladder alone missed menus that mount late (recycled cards scroll
        // later in the session): watch for the mount itself and check on the next frame.
        // The ladder remains as a bounded fallback and tears the observer down with it.
        if (document.body) {
            let queued = false;
            menuObserver = new MutationObserver(() => {
                if (attempt !== token) {
                    menuObserver?.disconnect();
                    return;
                }
                if (!queued) {
                    queued = true;
                    requestAnimationFrame(() => {
                        queued = false;
                        checkMenu();
                    });
                }
            });
            menuObserver.observe(document.body, {childList: true, subtree: true});
        }
    }

    function onMenuGesture(event) {
        if (!event.isTrusted || !(event.target instanceof Element)) return;
        if (event.type === 'pointerdown' && (event.button !== 0 || !event.isPrimary)) return;
        watchOptions(event.target.closest(controls), event.type === 'click');
    }
    const options = {capture: true, signal: lifetime.signal};
    document.addEventListener('contextmenu', event => {
        if (!event.isTrusted || !directRoute() || !(event.target instanceof Element)) return;
        const target = document.elementsFromPoint(event.clientX, event.clientY).slice(0, 6).find(node =>
            node.matches('audio,video') && !node.controls);
        const proposed = contextSelection(target);
        if (!proposed?.direct || !proposed.items.length) return;
        event.preventDefault();
        bridge.postMessage(JSON.stringify(stage(proposed)));
    }, options);
    document.addEventListener('pointerdown', onMenuGesture, {...options, passive: true});
    document.addEventListener('click', onMenuGesture, options);
    function cancelPending() {
        attempt++;
        activeLookup?.abort();
        activeLookup = undefined;
        lastLookup = undefined;
        pendingSelection = undefined;
        cancelAnimationFrame(menuFrame);
        clearTimeout(menuRetry);
        menuObserver?.disconnect();
        menuObserver = undefined;
    }

    window.addEventListener('pagehide', cancelPending, {signal: lifetime.signal});
    // A story has no options menu of its own on the web, so the hold hands the story media straight
    // to the app's download sheet, the same way the native long press does for other media.
    function storyMenu(media) {
        if (generation === undefined || !(media instanceof HTMLImageElement || media instanceof HTMLVideoElement) ||
            !media.isConnected) return false;
        const geometry = new Map();
        // The story viewer renders as a full-screen overlay outside the main landmark.
        const main = media.closest('[role="dialog"],main,[role="main"]') || (() => {
            for (let node = media.parentElement; node && node !== document.body; node = node.parentElement) {
                const box = node.getBoundingClientRect();
                if (box.width >= innerWidth * .9 && box.height >= innerHeight * .9) return node;
            }
            return null;
        })();
        if (!main || !main.contains(media)) return false;
        const payload = downloadChoices(main, geometry, media);
        if (!payload.element) return false;
        const prepared = completeMedia(payload, undefined);
        const message = stage(prepared);
        if (!message.items?.length) return false;
        bridge.postMessage(JSON.stringify(message));
        return true;
    }

    window.__igBrowserDownloadMenu = Object.freeze({
        inspectVisible,
        inspectAt,
        photoMusic,
        storyMenu,
        watchOptions,
        verify,
        stop() {
            cancelPending();
            lifetime.abort();
            document.querySelectorAll('[data-ig-browser-download], [data-ig-browser-image-picker]').forEach(node => node.remove());
            delete window.__igBrowserDownloadMenu;
        },
        bind(href, value) {
            if (href !== location.href) return;
            if (generation !== value) {
                cancelPending();
                if (generation !== undefined) {
                    document.querySelectorAll('[data-ig-browser-download],[data-ig-browser-image-picker]')
                        .forEach(node => node.remove());
                    autoScrollRow = undefined;
                }
                generation = value;
            }
            refreshAutoScroll();
        }
    });
})();
