(() => {
    'use strict';
    const bridge = window.igBrowserDownload;
    if (window.top !== window || !bridge || window.__igBrowserDownloadMenu) return;
    if (!['https://www.instagram.com', 'https://instagram.com'].includes(location.origin)) return;

    const controls = 'button,[role="button"],[role="menuitem"]';
    const menus = '[role="dialog"],[role="menu"]';
    const media = 'img,video,audio';
    const posts = 'article,[role="article"]';
    const maxCarouselImages = 20;
    const moreLabels = new Set(['more', 'more options', 'post options', 'reel options', 'story options', 'options']);
    const postActions = new Set([
        'report', 'copy link', 'copy profile url', 'copy profile link', 'go to post',
        'about this account', 'embed', 'save', 'unsave', 'share this profile'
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
    let lastLookup;
    let activeLookup;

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
        const onPermalink = Boolean(permalinkKey(location.href));
        let imageScope = null;
        for (let parent = control.parentElement, depth = 0; parent && depth < 19; parent = parent.parentElement, depth++) {
            if (parent.matches('main,[role="main"],body')) break;
            const videos = parent.querySelectorAll('video');
            if (videos.length > 1 || parent.querySelector(posts)) break;
            if (videos.length === 1 && visibleArea(videos[0], parent, geometry)) return parent;
            if (onPermalink && !videoPage && !imageScope) {
                const images = Array.from(parent.querySelectorAll('img')).filter(node => visibleArea(node, parent, geometry));
                if (images.length === 1) imageScope = parent;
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

    function visibleArea(element, scope, geometry) {
        if (element.closest('[hidden],[inert],[aria-hidden="true"]')) return 0;
        const bounds = element.getBoundingClientRect();
        const minWidth = Math.max(110, bounds.width / 2);
        const minHeight = element instanceof HTMLAudioElement ? 22 : 88;
        let left = Math.max(0, bounds.left);
        let right = Math.min(innerWidth, bounds.right);
        let top = Math.max(0, bounds.top);
        let bottom = Math.min(innerHeight, bounds.bottom);
        if (right - left < minWidth || bottom - top < minHeight) return 0;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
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
                !url.searchParams.has('bytestart') && !url.searchParams.has('byteend');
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
                        Array.isArray(value.carousel_media))) {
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
            if (source) items.push({url: source.url, type: 'Video'});
        }
        if (wanted.includes('Audio')) {
            const url = audioFromManifest(record.video_dash_manifest);
            if (url) items.push({url, type: 'Audio'});
        }
        return items;
    }

    function completeMedia(payload, requested, menuPage) {
        if (!payload.streamedVideo || !payload.allowEmbedded || ![undefined, 'Video', 'Audio'].includes(requested)) return payload;
        const wanted = (requested ? [requested] : ['Video', 'Audio'])
            .filter(type => !payload.items.some(item => item.type === type));
        const key = selectedKey(payload, menuPage);
        if (!wanted.length || !key) return payload;
        const items = embeddedSources(embeddedRecord(key), wanted);
        return {...payload, items: [...payload.items, ...items]};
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
        if (!payload.streamedVideo || !payload.allowEmbedded || !['Video', 'Audio'].includes(requested) ||
            resolved.items.some(item => item.type === requested)) return resolved;
        const key = selectedKey(payload, menuPage);
        if (!menuPage || !key || permalinkKey(menuPage) !== key ||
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
        return {...resolved, items: [...resolved.items, ...items.filter(item => item.type === requested)]};
    }

    function downloadChoices(scope, geometry) {
        const candidates = [];
        let streamedVideo = false;
        let visibleVideo = false;
        const withinPost = scope.matches(posts);
        const mediaNodes = scope.matches(media) ? [scope] : Array.prototype.slice.call(scope.querySelectorAll(media), 0, 32)
            .filter(element => !withinPost || element.closest(posts) === scope);
        const scopedVideos = mediaNodes.filter(element => element instanceof HTMLVideoElement);
        if (scopedVideos.length === 1 && scopedVideos[0].currentSrc.startsWith('blob:')) streamedVideo = true;
        for (const element of mediaNodes) {
            const video = element instanceof HTMLVideoElement;
            const audio = element instanceof HTMLAudioElement;
            const area = audio && !element.paused && !element.ended ? 1 :
                visibleArea(element, element === scope ? scope.parentElement : scope, geometry);
            if (!area) continue;
            const url = element.currentSrc || '';
            if (video) {
                visibleVideo = true;
                streamedVideo ||= url.startsWith('blob:');
                if (element.poster.startsWith('https://')) {
                    candidates.push({url: element.poster, type: 'Cover image', area: area - 1});
                }
            }
            if (url.startsWith('https://')) candidates.push({url, type: video ? 'Video' : audio ? 'Audio' : 'Image', area});
        }
        let postKey = visibleVideo || streamedVideo ? boundPermalink(scope) : '';
        if (visibleVideo && postKey) addPublishedMedia(candidates);
        const selectedTypes = new Set();
        const ordered = candidates.sort((a, b) => b.area - a.area);
        const items = ordered.filter(item => {
            if (item.type === 'Image' && visibleVideo) return false;
            if (selectedTypes.has(item.type)) return false;
            selectedTypes.add(item.type);
            if (item.area > 1 && ordered.some(other =>
                other.type === item.type && other.url !== item.url && other.area >= item.area * .94
            )) return false;
            return true;
        }).slice(0, 8).map(({url, type}) => ({url, type}));
        const currentImage = items.find(item => item.type === 'Image');
        const carousel = currentImage ? carouselFor(scope, mediaNodes.find(node => node.currentSrc === currentImage.url)) : null;
        if (carousel) postKey = boundPermalink(scope);
        const allowEmbedded = scopedVideos.length === 1 && !scopedVideos[0].mediaKeys;
        return {items, streamedVideo, path: location.pathname, postKey, allowEmbedded, carousel};
    }

    function carouselFor(scope, image) {
        const listItem = image?.closest('li,[role="listitem"]');
        const list = listItem?.parentElement;
        if (!list || !scope.contains(list) || list.children.length < 2) return null;
        const images = [];
        for (const slide of Array.prototype.slice.call(list.children, 0, maxCarouselImages + 2)) {
            if (!slide.matches('li,[role="listitem"]') || slide.querySelector('video')) continue;
            const photo = Array.from(slide.querySelectorAll('img')).find(node =>
                node.naturalWidth >= 180 && node.naturalHeight >= 120 && completeCdnFile(node.currentSrc));
            if (photo) images.push({url: photo.currentSrc, preview: photo.currentSrc});
        }
        if (!images.some(item => item.url === image.currentSrc)) return null;
        return images.slice(0, maxCarouselImages);
    }

    function albumImages(payload, menuPage) {
        const record = embeddedRecord(selectedKey(payload, menuPage));
        if (record?.carousel_media?.length && record.carousel_media.length <= maxCarouselImages) {
            const photos = record.carousel_media.filter(slide => slide?.media_type === 1);
            const images = photos.flatMap(slide => {
                const versions = (slide.image_versions2?.candidates || []).filter(item => completeCdnFile(item?.url));
                versions.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
                return versions.length ? [{url: versions[0].url, preview: versions.at(-1).url}] : [];
            });
            if (images.length >= payload.carousel.length) {
                return {images, complete: record.carousel_media_count === record.carousel_media.length && images.length === photos.length};
            }
        }
        return {images: payload.carousel, complete: false};
    }

    function imagePicker(row, {images, complete}, save) {
        const existing = row.closest(menus)?.querySelector('[data-ig-browser-image-picker]');
        if (existing) {
            existing.querySelector('input')?.focus();
            return;
        }
        const picker = document.createElement('section');
        picker.dataset.igBrowserImagePicker = '';
        picker.setAttribute('aria-label', 'Choose carousel images');
        Object.assign(picker.style, {padding: '12px', textAlign: 'start'});
        const caption = document.createElement('div');
        caption.textContent = complete ? 'Select images to save' : 'Select from the images Instagram has loaded';
        picker.append(caption);
        const previews = document.createElement('div');
        Object.assign(previews.style, {
            display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px',
            maxHeight: 'min(38vh, 280px)', overflowY: 'auto', marginBlock: '8px'
        });
        const checks = images.map((item, index) => {
            const label = document.createElement('label');
            const image = document.createElement('img');
            image.src = item.preview;
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            Object.assign(image.style, {width: '100%', aspectRatio: '1', objectFit: 'cover', display: 'block'});
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            label.append(image, checkbox, ' Image ' + (index + 1));
            previews.append(label);
            return checkbox;
        });
        picker.append(previews);
        const selected = document.createElement('button');
        selected.type = 'button';
        const all = document.createElement('button');
        all.type = 'button';
        all.textContent = complete ? 'Download all images' : 'Download available images';
        const refresh = () => {
            const count = checks.filter(node => node.checked).length;
            selected.textContent = count ? 'Download selected (' + count + ')' : 'Download selected';
            selected.disabled = !count;
        };
        previews.addEventListener('change', refresh);
        selected.addEventListener('click', event => {
            if (event.isTrusted) save(images.filter((_, index) => checks[index].checked));
        });
        all.addEventListener('click', event => {
            if (event.isTrusted) save(images);
        });
        for (const button of [selected, all]) Object.assign(button.style, {
            display: 'block', width: '100%', minHeight: '44px', color: 'inherit', cursor: 'pointer'
        });
        refresh();
        picker.append(selected, all);
        row.replaceWith(picker);
        checks[0]?.focus();
    }

    function profileChoices(control) {
        const segments = location.pathname.split('/').filter(Boolean);
        if (segments.length !== 1 || !/^[a-z0-9._]{1,30}$/i.test(segments[0]) ||
            nonProfiles.has(segments[0].toLowerCase())) return null;
        const main = document.querySelector('main,[role="main"]');
        if (!main) return null;
        const picture = Array.from(main.querySelectorAll('img[alt*="profile picture" i]')).slice(0, 8)
            .find(img => {
                const rect = img.getBoundingClientRect();
                const header = img.closest('header');
                return header && rect.width >= 50 && rect.height >= 50 && rect.top >= -12 &&
                    rect.top < innerHeight * .48 && (!control || header.contains(control));
            });
        if (!picture) return null;
        const url = picture.currentSrc || picture.src;
        if (!url.startsWith('https://')) return null;
        return {items: [{url, type: 'Profile picture'}], streamedVideo: false, path: location.pathname};
    }

    function inspectVisible() {
        const profile = profileChoices();
        if (profile) return profile;
        const geometry = new Map();
        const center = document.elementsFromPoint(innerWidth / 2, innerHeight / 2);
        const foregroundDialog = center.map(element => element.closest(menus)).find(Boolean);
        const foreground = foregroundDialog ? center.filter(element => foregroundDialog.contains(element)) : center;
        const hit = foreground.find(element => element.matches('img,video') &&
            visibleArea(element, element.closest(posts) || element.parentElement, geometry));
        const centeredPost = foreground.map(element => element.closest(posts)).find(Boolean);
        if (hit && (hit.closest(posts) === centeredPost || (!centeredPost && permalinkKey(location.href)))) {
            return completeMedia(downloadChoices(hit, geometry));
        }
        if (centeredPost) return completeMedia(downloadChoices(centeredPost, geometry));
        const main = foregroundDialog || document.querySelector('main,[role="main"]');
        if (main) {
            const visibleVideos = Array.from(main.querySelectorAll('video')).slice(0, 12)
                .filter(video => visibleArea(video, main, geometry));
            if (visibleVideos.length === 1) return completeMedia(downloadChoices(visibleVideos[0], geometry));
            const audio = Array.from(main.querySelectorAll('audio')).slice(0, 12)
                .filter(node => !node.paused && !node.ended);
            if (audio.length === 1 && !visibleVideos.length) return downloadChoices(audio[0], geometry);
        }
        return {items: [], streamedVideo: false, path: location.pathname};
    }

    function addItem(dialog, payload) {
        if (dialog.querySelector('[data-ig-browser-download]')) return true;
        const buttons = new Map();
        let hasPostAction = false;
        for (const button of dialog.querySelectorAll(controls)) {
            const label = normalized(button.textContent);
            if (!buttons.has(label)) buttons.set(label, button);
            if (postActions.has(label)) hasPostAction = true;
        }
        const named = label => buttons.get(label);
        if (named('download') || named('download media')) return true;
        const reference = named('copy link') || named('copy profile url') || named('copy profile link') ||
            named('go to post') || named('save') || named('about this account') || named('cancel');
        if (!reference || !hasPostAction) return false;
        const postLink = named('go to post')?.querySelector('a[href]') || named('go to post')?.closest('a[href]');
        const reelPage = permalinkKey(postLink?.href) ? postLink.pathname : undefined;
        const justifyContent = getComputedStyle(reference).justifyContent;
        const minHeight = Math.max(44, Math.round(reference.getBoundingClientRect().height)) + 'px';
        const cancel = named('cancel');
        const dismiss = () => {
            if (cancel) cancel.click();
            else dialog.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true}));
        };
        const items = new Set(payload.items.map(item => item.type));
        if (payload.streamedVideo) {
            items.add('Video');
            items.add('Audio');
        }
        if (items.has('Video')) items.add('Audio');
        if (!items.size) items.add('Media');
        if (payload.carousel) {
            items.add('Choose images');
            items.add('All images');
        }
        const rows = document.createDocumentFragment();
        let resolving = false;
        const carouselLabels = {
            Image: 'Download current image',
            'Choose images': 'Choose images…',
            'All images': 'Download all images'
        };
        for (const type of items) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = reference.className;
            row.dataset.igBrowserDownload = type;
            const label = (payload.carousel && carouselLabels[type]) || actionLabels[type] || 'Download media';
            row.textContent = label;
            Object.assign(row.style, {
                display: 'flex',
                width: '100%',
                minHeight,
                boxSizing: 'border-box',
                alignItems: 'center',
                justifyContent: justifyContent === 'normal' ? 'center' : justifyContent
            });
            row.addEventListener('click', async event => {
                if (!event.isTrusted || resolving) return;
                event.preventDefault();
                event.stopPropagation();
                resolving = true;
                const token = attempt;
                const stillOpen = () => token === attempt && location.pathname === payload.path &&
                    dialog.isConnected && dialog.getClientRects().length;
                try {
                    if (type === 'Choose images' || type === 'All images') {
                        const album = albumImages(payload, reelPage);
                        const save = images => {
                            if (!images.length || !stillOpen()) return;
                            dismiss();
                            bridge.postMessage(JSON.stringify({
                                path: payload.path, selectedImages: true, requested: 'Image',
                                items: images.map(({url}) => ({url, type: 'Image'}))
                            }));
                        };
                        if (type === 'All images' && album.complete) save(album.images);
                        else imagePicker(row, album, save);
                        return;
                    }
                    const resolved = await resolveInPlace(payload, type, reelPage, row);
                    if (!stillOpen()) return;
                    dismiss();
                    const {carousel, ...selection} = resolved;
                    bridge.postMessage(JSON.stringify({...selection, requested: type}));
                } finally {
                    row.textContent = label;
                    resolving = false;
                }
            });
            rows.append(row);
        }
        if (cancel?.parentElement === reference.parentElement) cancel.before(rows);
        else reference.after(rows);
        return true;
    }

    function onMenuGesture(event) {
        if (!event.isTrusted || !(event.target instanceof Element)) return;
        if (event.type === 'pointerdown' && (event.button !== 0 || !event.isPrimary)) return;
        if (event.type === 'keydown' && (event.repeat || (event.key !== 'Enter' && event.key !== ' '))) return;
        const control = event.target.closest(controls);
        if (!control) return;
        const now = performance.now();
        if (event.type === 'click' && now - lastPress < 750 && lastControl?.deref() === control) return;
        if (!moreLabels.has(optionLabel(control))) return;
        lastControl = new WeakRef(control);
        lastPress = now;
        const token = ++attempt;
        activeLookup?.abort();
        cancelAnimationFrame(menuFrame);
        clearTimeout(menuRetry);
        const profile = profileChoices(control);
        const geometry = new Map();
        const scope = profile ? null : scopeFor(control, geometry);
        if (!profile && !scope) return;
        const before = new Set(shownMenus());
        const route = location.pathname;
        const payload = profile || downloadChoices(scope, geometry);
        const retryDelays = [80, 220, 450, 900, 1500];
        let next = 0;
        function checkMenu() {
            if (attempt !== token || location.pathname !== route) return;
            if (shownMenus(before).reverse().some(dialog => addItem(dialog, payload))) return;
            const elapsed = performance.now() - now;
            while (retryDelays[next] <= elapsed) next++;
            if (next < retryDelays.length) menuRetry = setTimeout(checkMenu, retryDelays[next++] - elapsed);
        }
        menuFrame = requestAnimationFrame(checkMenu);
    }
    document.addEventListener('pointerdown', onMenuGesture, {capture: true, passive: true});
    document.addEventListener('keydown', onMenuGesture, true);
    document.addEventListener('click', onMenuGesture, true);
    window.__igBrowserDownloadMenu = Object.freeze({inspectVisible});
})();
