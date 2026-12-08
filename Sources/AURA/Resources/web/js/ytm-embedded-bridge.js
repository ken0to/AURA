// AURA Embedded YouTube Music Bridge (runs inside AURA's built-in WKWebView on music.youtube.com)
// Streams live playback state, queue (deduplicated!), auth status, and executes SPA Library/Search
// browsing (Liked Songs, Playlists, Home, History, Search) + instant playback without Chrome.

(function () {
  'use strict';

  if (!location.hostname.includes('music.youtube.com')) return;
  if (window.__auraEmbeddedBridgeV1) return;
  window.__auraEmbeddedBridgeV1 = true;

  let lastSignature = '';
  let lastSentAt = 0;
  let lastAuthSent = null;
  let pendingBrowseTimer = null;
  let preferMusicVideo = true;
  let cinemaVideoMode = false;
  let lastAutoVideoSwitchKey = '';
  let autoVideoSwitchAttempts = 0;
  let lastAutoVideoSwitchAt = 0;
  let isBrowsingLibrary = false;
  let lastCaptionsVideoId = '';
  let captionsFetchToken = 0;

  async function fetchCaptionsForVideo(videoId, attempt = 0) {
    if (!videoId || (attempt === 0 && videoId === lastCaptionsVideoId)) return;
    if (attempt === 0) lastCaptionsVideoId = videoId;
    const myToken = attempt === 0 ? ++captionsFetchToken : captionsFetchToken;

    try {
      let playerResp = null;
      const mp = getMoviePlayer();
      if (mp && typeof mp.getPlayerResponse === 'function') {
        playerResp = mp.getPlayerResponse();
      }
      if (!playerResp || playerResp?.videoDetails?.videoId !== videoId) {
        if (window.ytInitialPlayerResponse?.videoDetails?.videoId === videoId) {
          playerResp = window.ytInitialPlayerResponse;
        } else if (attempt < 2) {
          setTimeout(() => {
            if (myToken === captionsFetchToken) fetchCaptionsForVideo(videoId, attempt + 1);
          }, 900);
          return;
        }
      }

      const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (!Array.isArray(tracks) || tracks.length === 0) {
        if (myToken === captionsFetchToken) {
          postSwift({ type: 'video_captions', videoId, isAsr: false, cues: [] });
        }
        return;
      }

      // Prefer manual captions over ASR; prefer English or first available
      const sorted = [...tracks].sort((a, b) => {
        const aAsr = a.kind === 'asr' ? 1 : 0;
        const bAsr = b.kind === 'asr' ? 1 : 0;
        if (aAsr !== bAsr) return aAsr - bAsr;
        const aEn = (a.languageCode || '').startsWith('en') ? 0 : 1;
        const bEn = (b.languageCode || '').startsWith('en') ? 0 : 1;
        return aEn - bEn;
      });

      const chosen = sorted[0];
      if (!chosen || !chosen.baseUrl) {
        if (myToken === captionsFetchToken) {
          postSwift({ type: 'video_captions', videoId, isAsr: false, cues: [] });
        }
        return;
      }

      const url = chosen.baseUrl + (chosen.baseUrl.includes('?') ? '&' : '?') + 'fmt=json3';
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) throw new Error('caption fetch failed');
      const data = await resp.json();
      if (myToken !== captionsFetchToken) return;

      const cues = [];
      const events = Array.isArray(data?.events) ? data.events : [];
      for (const ev of events) {
        if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
        const rawText = ev.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
        if (!rawText) continue;
        // Skip non-vocal tags like [Music], [Applause], ♪, (Music)
        if (/^[\[\(]?\s*(?:music|applause|laughter|cheering|instrumental|silence|__)\s*[\]\)]?$/i.test(rawText)) continue;
        if (/^[♪♫•.\-\s]+$/.test(rawText)) continue;
        cues.push({
          t: ev.tStartMs / 1000,
          d: typeof ev.dDurationMs === 'number' ? ev.dDurationMs / 1000 : 2.5,
          text: rawText
        });
      }

      postSwift({
        type: 'video_captions',
        videoId,
        isAsr: chosen.kind === 'asr',
        cues
      });
    } catch (_) {
      if (myToken === captionsFetchToken) {
        postSwift({ type: 'video_captions', videoId, isAsr: false, cues: [] });
      }
    }
  }

  function ensureCinemaStyle() {
    if (document.getElementById('aura-cinema-video-css')) return;
    const style = document.createElement('style');
    style.id = 'aura-cinema-video-css';
    style.textContent = `
      html.aura-cinema-video, body.aura-cinema-video {
        overflow: hidden !important;
        background: #000 !important;
      }
      body.aura-cinema-video ytmusic-nav-bar,
      body.aura-cinema-video ytmusic-player-bar,
      body.aura-cinema-video #side-panel,
      body.aura-cinema-video ytmusic-guide-renderer,
      body.aura-cinema-video #player-bar-background,
      body.aura-cinema-video .ytp-chrome-top,
      body.aura-cinema-video .ytp-chrome-bottom,
      body.aura-cinema-video .ytp-gradient-top,
      body.aura-cinema-video .ytp-gradient-bottom,
      body.aura-cinema-video .ytp-watermark,
      body.aura-cinema-video .ytp-pause-overlay,
      body.aura-cinema-video .ytp-spinner,
      body.aura-cinema-video .ytp-bezel-text-hide,
      body.aura-cinema-video ytmusic-av-toggle,
      body.aura-cinema-video #song-image {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      body.aura-cinema-video ytmusic-player-page,
      body.aura-cinema-video #player-page,
      body.aura-cinema-video #main-panel,
      body.aura-cinema-video ytmusic-player,
      body.aura-cinema-video #song-video,
      body.aura-cinema-video #player {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        max-width: none !important;
        max-height: none !important;
        margin: 0 !important;
        padding: 0 !important;
        transform: none !important;
        z-index: 999900 !important;
        background: transparent !important;
      }
      body.aura-cinema-video #movie_player,
      body.aura-cinema-video .html5-video-container {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        max-width: none !important;
        max-height: none !important;
        z-index: 999950 !important;
        background: transparent !important;
        transform: none !important;
      }
      body.aura-cinema-video video.html5-main-video {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
        position: fixed !important;
        inset: 0 !important;
        left: 0 !important;
        top: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        object-fit: contain !important;
        background: transparent !important;
        z-index: 999960 !important;
        transform: none !important;
      }
      #aura-video-ambient-blur {
        display: none;
      }
      body.aura-cinema-video #aura-video-ambient-blur {
        display: block !important;
        position: fixed !important;
        inset: -10% !important;
        width: 120vw !important;
        height: 120vh !important;
        object-fit: cover !important;
        filter: blur(52px) saturate(1.45) brightness(0.78) !important;
        transform: scale(1.08) !important;
        z-index: 999890 !important;
        pointer-events: none !important;
        opacity: 1 !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  let lastResizeKickVid = '';
  let ambientCanvas = null;
  let ambientCtx = null;

  function ensureAmbientBlurCanvas() {
    if (!document.body) return;
    if (!ambientCanvas || !ambientCanvas.isConnected) {
      ambientCanvas = document.getElementById('aura-video-ambient-blur');
      if (!ambientCanvas) {
        ambientCanvas = document.createElement('canvas');
        ambientCanvas.id = 'aura-video-ambient-blur';
        ambientCanvas.width = 64;
        ambientCanvas.height = 36;
        document.body.appendChild(ambientCanvas);
      }
      ambientCtx = ambientCanvas.getContext('2d', { alpha: false });
    }
  }

  function updateAmbientBlurFrame() {
    if (!cinemaVideoMode) return;
    ensureAmbientBlurCanvas();
    if (!ambientCtx) return;
    const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
    if (v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      try {
        ambientCtx.drawImage(v, 0, 0, 64, 36);
      } catch (_) {}
    }
  }

  setInterval(updateAmbientBlurFrame, 80);

  function enforceHDQuality(mp) {
    if (!mp) return;
    try {
      if (typeof mp.getAvailableQualityLevels === 'function') {
        const levels = mp.getAvailableQualityLevels();
        if (Array.isArray(levels) && levels.length > 0) {
          const preferred = ['hd2160', 'hd1440', 'hd1080', 'hd720', 'highres'];
          const best = preferred.find((q) => levels.includes(q)) || levels[0];
          if (best && best !== 'auto') {
            const cur = typeof mp.getPlaybackQuality === 'function' ? mp.getPlaybackQuality() : '';
            if (cur !== best) {
              if (typeof mp.setPlaybackQualityRange === 'function') mp.setPlaybackQualityRange(best, best);
              if (typeof mp.setPlaybackQuality === 'function') mp.setPlaybackQuality(best);
            }
          }
        }
      }
    } catch (_) {}
  }

  function applyCinemaVideoMode(enabled) {
    const changed = cinemaVideoMode !== Boolean(enabled);
    cinemaVideoMode = Boolean(enabled);
    ensureCinemaStyle();
    document.documentElement.classList.toggle('aura-cinema-video', cinemaVideoMode);
    if (document.body) {
      document.body.classList.toggle('aura-cinema-video', cinemaVideoMode);
    }
    if (cinemaVideoMode && changed) {
      try {
        const mp = getMoviePlayer();
        if (mp && typeof mp.setSize === 'function') mp.setSize();
        window.dispatchEvent(new Event('resize'));
        enforceHDQuality(mp);
      } catch (_) {}
    }
  }

  function ensurePlayerPageExpandedIfNeeded(hasTrack) {
    if (!hasTrack || isBrowsingLibrary) return;
    try {
      const layout = document.querySelector('ytmusic-app-layout');
      const isOpen = layout && layout.hasAttribute('player-page-open_');
      if (!isOpen) {
        const toggleBtn = document.querySelector('ytmusic-player-bar .toggle-player-page-button, ytmusic-player-bar tp-yt-paper-icon-button.toggle-player-page-button');
        if (toggleBtn) toggleBtn.click();
      }
    } catch (_) {}
  }

  function detectVideoState(videoId, title) {
    const video = document.querySelector('video.html5-main-video') || document.querySelector('video');
    const avToggle = document.querySelector('ytmusic-av-toggle');
    let videoAvailable = false;
    let isVideoToggleActive = false;

    if (avToggle && !avToggle.hasAttribute('playback-mode-disabled')) {
      const buttons = Array.from(avToggle.querySelectorAll('.video-button, .song-button, tp-yt-paper-button, button'));
      const videoBtn =
        avToggle.querySelector('.video-button') ||
        avToggle.querySelector('[aria-label*="Video" i], [aria-label*="Видео" i]') ||
        (buttons.length >= 2 ? buttons[1] : null);

      if (videoBtn && !videoBtn.hasAttribute('disabled') && videoBtn.getAttribute('aria-disabled') !== 'true') {
        videoAvailable = true;
        const modeAttr = avToggle.getAttribute('playback-mode') || '';
        isVideoToggleActive =
          modeAttr === 'OMV_PREFERRED' ||
          videoBtn.getAttribute('aria-pressed') === 'true' ||
          videoBtn.hasAttribute('selected') ||
          videoBtn.classList.contains('selected');

        const switchKey = `${videoId}::${title}`;
        if (switchKey !== lastAutoVideoSwitchKey) {
          lastAutoVideoSwitchKey = switchKey;
          autoVideoSwitchAttempts = 0;
          lastAutoVideoSwitchAt = 0;
        }
        const nowTs = Date.now();
        if (preferMusicVideo && !isVideoToggleActive && title && autoVideoSwitchAttempts < 3 && (nowTs - lastAutoVideoSwitchAt) > 1200) {
          autoVideoSwitchAttempts += 1;
          lastAutoVideoSwitchAt = nowTs;
          try {
            videoBtn.click();
          } catch (_) {}
        }
      }
    }

    // Detect an actual moving video stream (16:9 / widescreen / Video toggle active / OMV metadata),
    // never rejecting just because YTM left player-ui-state in MINIPLAYER!
    let hasPlayableVideo = false;
    let isOMV = false;
    try {
      const mp = getMoviePlayer();
      const mvType = mp && typeof mp.getPlayerResponse === 'function'
        ? mp.getPlayerResponse()?.videoDetails?.musicVideoType
        : '';
      isOMV = (mvType === 'MUSIC_VIDEO_TYPE_OMV' || mvType === 'MUSIC_VIDEO_TYPE_UGC');
    } catch (_) {}

    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      const aspect = video.videoWidth / video.videoHeight;
      const titleHintsVideo = /\b(?:official\s+(?:music\s+)?video|music\s+video|visualizer|live|mv)\b/i.test(title || '');
      // Static YouTube Music Art Tracks are 1:1 square (aspect ~1.0) or hidden;
      // real Music Videos are widescreen (> 1.10) or explicitly switched to Video mode.
      if (aspect > 1.10 || isVideoToggleActive || isOMV || titleHintsVideo) {
        hasPlayableVideo = true;
      }
    }

    return { hasPlayableVideo, videoAvailable };
  }

  function postSwift(obj) {
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.auraYTM) {
        window.webkit.messageHandlers.auraYTM.postMessage(obj);
      }
    } catch (_) {}
  }

  function upgradeArtwork(url, size = 1000) {
    if (!url || typeof url !== 'string' || !url.startsWith('http')) return '';
    if (url.includes('placeholder') || url.includes('data:image')) return '';
    let u = url;
    if (u.includes('lh3.googleusercontent.com') || u.includes('yt3.ggpht.com')) {
      u = u.replace(/=w\d+-h\d+[^&?]*/g, `=w${size}-h${size}-l90-rj`);
      u = u.replace(/=s\d+[^&?]*/g, `=s${size}-l90-rj`);
    }
    return u;
  }

  function getMoviePlayer() {
    return document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  }

  function detectSignedIn() {
    try {
      if (window.ytcfg && typeof window.ytcfg.get === 'function') {
        const loggedIn = window.ytcfg.get('LOGGED_IN');
        if (typeof loggedIn === 'boolean') return loggedIn;
      }
    } catch (_) {}
    const signInBtn = document.querySelector('a.sign-in-link, ytmusic-nav-bar a[href*="ServiceLogin"]');
    const avatarBtn = document.querySelector('ytmusic-settings-button img#img, ytmusic-nav-bar img#img');
    if (avatarBtn && avatarBtn.src) return true;
    if (signInBtn) return false;
    return false;
  }

  // ── Track & Playback Extraction ────────────────────────────────────────────

  function extractTrackMetadata() {
    let title = '';
    let artist = '';
    let album = '';
    let artworkUrl = '';
    let videoId = '';

    try {
      const ms = navigator.mediaSession && navigator.mediaSession.metadata;
      if (ms) {
        if (ms.title) title = ms.title.trim();
        if (ms.artist) artist = ms.artist.trim();
        if (ms.album) album = ms.album.trim();
        if (Array.isArray(ms.artwork) && ms.artwork.length > 0) {
          const sorted = [...ms.artwork].sort((a, b) => {
            const sa = parseInt((a.sizes || '0').split('x')[0], 10) || 0;
            const sb = parseInt((b.sizes || '0').split('x')[0], 10) || 0;
            return sb - sa;
          });
          artworkUrl = upgradeArtwork(sorted[0].src, 1000);
        }
      }
    } catch (_) {}

    const bar = document.querySelector('ytmusic-player-bar');
    if (bar) {
      if (!title) {
        const titleEl = bar.querySelector('yt-formatted-string.title, .title.ytmusic-player-bar');
        if (titleEl && titleEl.textContent) title = titleEl.textContent.trim();
      }
      const byline = bar.querySelector('yt-formatted-string.byline, .byline.ytmusic-player-bar');
      if (byline) {
        const links = Array.from(byline.querySelectorAll('a'))
          .map((a) => (a.textContent || '').trim())
          .filter(Boolean);
        if (!artist && links.length > 0) artist = links[0];
        else if (!artist && byline.textContent) artist = byline.textContent.split('•')[0].trim();
        if (!album && links.length > 1) {
          const cand = links.find((t, idx) => idx > 0 && !/^\d{4}$/.test(t) && !/views|plays/i.test(t));
          if (cand) album = cand;
        }
      }
      if (!artworkUrl) {
        const img = bar.querySelector('img.image, #song-image img, img');
        if (img && img.src) artworkUrl = upgradeArtwork(img.src, 1000);
      }
    }

    const mp = getMoviePlayer();
    if (mp && typeof mp.getVideoData === 'function') {
      try {
        const vd = mp.getVideoData();
        if (vd) {
          if (vd.video_id) videoId = vd.video_id;
          if (!title && vd.title) title = vd.title.trim();
          if (!artist && vd.author) artist = vd.author.replace(/ - Topic$/i, '').trim();
        }
      } catch (_) {}
    }

    if (!artworkUrl && videoId) {
      artworkUrl = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
    }

    let isLiked = false;
    try {
      const likeBtn = document.querySelector('ytmusic-player-bar #button-shape-like button, ytmusic-player-bar ytmusic-like-button-renderer .like button');
      if (likeBtn) isLiked = likeBtn.getAttribute('aria-pressed') === 'true';
    } catch (_) {}

    return { title, artist, album, artworkUrl, videoId, isLiked };
  }

  function extractPlaybackMetrics() {
    let currentTime = 0;
    let duration = 0;
    let isPlaying = false;
    let volume = 0.85;
    let isMuted = false;

    const mp = getMoviePlayer();
    const video = document.querySelector('video.html5-main-video') || document.querySelector('video');

    if (mp) {
      try {
        if (typeof mp.getCurrentTime === 'function') {
          const ct = Number(mp.getCurrentTime());
          if (Number.isFinite(ct) && ct >= 0) currentTime = ct;
        }
        if (typeof mp.getDuration === 'function') {
          const dur = Number(mp.getDuration());
          if (Number.isFinite(dur) && dur > 0) duration = dur;
        }
        if (typeof mp.getPlayerState === 'function' && mp.getPlayerState() === 1) {
          isPlaying = true;
        }
        if (typeof mp.getVolume === 'function') {
          const v = Number(mp.getVolume());
          if (Number.isFinite(v)) volume = Math.max(0, Math.min(1, v / 100));
        }
        if (typeof mp.isMuted === 'function') {
          isMuted = Boolean(mp.isMuted());
        }
      } catch (_) {}
    }

    if (video) {
      if (currentTime === 0 && Number.isFinite(video.currentTime) && video.currentTime > 0) currentTime = video.currentTime;
      if (duration === 0 && Number.isFinite(video.duration) && video.duration > 0) duration = video.duration;
      if (!isPlaying && !video.paused && !video.ended && video.readyState >= 2) isPlaying = true;
    }

    let shuffle = false;
    const shuffleBtn = document.querySelector('ytmusic-player-bar .shuffle, ytmusic-player-bar tp-yt-paper-icon-button.shuffle');
    if (shuffleBtn) {
      shuffle = shuffleBtn.getAttribute('aria-pressed') === 'true' || (shuffleBtn.getAttribute('aria-label') || '').toLowerCase().includes('shuffle on');
    }

    let repeatMode = 'off';
    const bar = document.querySelector('ytmusic-player-bar');
    if (bar && typeof bar.repeatMode === 'string') {
      const rm = bar.repeatMode.toUpperCase();
      if (rm === 'ONE') repeatMode = 'one';
      else if (rm === 'ALL') repeatMode = 'all';
    }

    return {
      currentTime,
      duration,
      isPlaying,
      volume,
      isMuted,
      shuffle,
      repeatMode,
      capabilities: {
        seek: Boolean(mp || video),
        volume: Boolean(mp || video),
        shuffle: Boolean(shuffleBtn),
        repeatControl: Boolean(document.querySelector('ytmusic-player-bar .repeat')),
        queueSelect: true
      }
    };
  }

  function extractQueue(currentTitle, currentVideoId) {
    const queue = [];

    // Strategy 1 (Preferred — works even when embedded window is hidden & Up Next drawer is closed,
    // and naturally avoids Song/Video duplicates by reading only primaryRenderer!)
    try {
      const qEl = document.querySelector('ytmusic-player-queue');
      const rawItems = qEl && qEl.queue && typeof qEl.queue.getState === 'function'
        ? qEl.queue.getState().items
        : null;
      if (Array.isArray(rawItems) && rawItems.length > 0) {
        rawItems.forEach((entry, idx) => {
          const r =
            entry.playlistPanelVideoRenderer ||
            entry.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
          if (!r) return;
          const title = (r.title?.runs || []).map((x) => x.text).join('').trim();
          if (!title) return;
          const artist = (r.shortBylineText?.runs || []).map((x) => x.text).join('').trim();
          const durationText = (r.lengthText?.runs || []).map((x) => x.text).join('').trim();
          const thumbs = r.thumbnail?.thumbnails || [];
          const artworkUrl = thumbs.length ? upgradeArtwork(thumbs[thumbs.length - 1].url, 600) : '';
          const videoId = r.videoId || '';
          queue.push({
            index: idx,
            title,
            artist,
            album: '',
            durationText,
            artworkUrl,
            isActive: Boolean(r.selected),
            videoId
          });
        });
      }
    } catch (_) {}

    // Strategy 2: DOM fallback (never uses offsetParent since window may be hidden offscreen!)
    if (queue.length === 0) {
      const domItems = document.querySelectorAll('ytmusic-player-queue-item');
      if (domItems && domItems.length > 0) {
        const seen = new Set();
        domItems.forEach((el, domIdx) => {
          if (el.hasAttribute('hidden') || el.closest('[hidden]')) return;
          if (el.parentElement && el.parentElement.tagName === 'YTMUSIC-PLAYLIST-PANEL-VIDEO-WRAPPER-RENDERER') {
            // Skip secondary counterpart sibling inside wrapper
            const firstItem = el.parentElement.querySelector('ytmusic-player-queue-item');
            if (firstItem && firstItem !== el) return;
          }

          const titleEl = el.querySelector('.song-title, yt-formatted-string.song-title, .title');
          const title = titleEl ? titleEl.textContent.trim() : '';
          if (!title) return;

          const artistEl = el.querySelector('.byline, yt-formatted-string.byline');
          const artist = artistEl ? artistEl.textContent.trim() : '';
          const durEl = el.querySelector('.duration, yt-formatted-string.duration');
          const durationText = durEl ? durEl.textContent.trim() : '';

          const img = el.querySelector('img');
          let artworkUrl = img ? upgradeArtwork(img.src, 600) : '';
          let videoId = '';

          try {
            const d = el.data || (el.__data && el.__data.data);
            if (d) {
              videoId = d.videoId || d.navigationEndpoint?.watchEndpoint?.videoId || '';
              const thumbs = d.thumbnail?.thumbnails;
              if (Array.isArray(thumbs) && thumbs.length > 0) {
                artworkUrl = upgradeArtwork(thumbs[thumbs.length - 1].url, 600);
              }
            }
          } catch (_) {}

          const dedupeKey = videoId || `${title.toLowerCase()}::${artist.toLowerCase()}`;
          if (seen.has(dedupeKey)) return;
          seen.add(dedupeKey);

          const isSelected = el.hasAttribute('selected') || el.classList.contains('iron-selected');
          queue.push({ index: domIdx, title, artist, album: '', durationText, artworkUrl, isActive: isSelected, videoId });
        });
      }
    }

    if (queue.length > 0) {
      let chosen = -1;
      if (currentVideoId) chosen = queue.findIndex((q) => q.videoId && q.videoId === currentVideoId);
      if (chosen < 0 && currentTitle) {
        chosen = queue.findIndex((q) => q.isActive && q.title.toLowerCase() === currentTitle.toLowerCase());
      }
      if (chosen < 0 && currentTitle) {
        chosen = queue.findIndex((q) => q.title.toLowerCase() === currentTitle.toLowerCase());
      }
      if (chosen < 0) {
        for (let i = queue.length - 1; i >= 0; i--) {
          if (queue[i].isActive) { chosen = i; break; }
        }
      }
      queue.forEach((q, i) => { q.isActive = (i === chosen); });

      if (queue.length > 25) {
        const anchor = chosen >= 0 ? chosen : 0;
        const start = Math.max(0, Math.min(queue.length - 25, anchor - 12));
        return queue.slice(start, start + 25);
      }
    }
    return queue;
  }

  function broadcastState(force = false) {
    const signedIn = detectSignedIn();
    if (signedIn !== lastAuthSent) {
      lastAuthSent = signedIn;
      postSwift({ type: 'auth', signedIn });
    }

    const meta = extractTrackMetadata();
    if (meta.videoId && meta.videoId !== lastCaptionsVideoId) {
      fetchCaptionsForVideo(meta.videoId);
    }
    const metrics = extractPlaybackMetrics();
    const queue = extractQueue(meta.title, meta.videoId);
    if (preferMusicVideo && meta.title && metrics.isPlaying) {
      ensurePlayerPageExpandedIfNeeded(true);
    }
    const videoInfo = detectVideoState(meta.videoId, meta.title);
    const mp = getMoviePlayer();
    // Enforce highest available HD quality (1080p/1440p/4K) and full player viewport metrics
    if (mp && (videoInfo.hasPlayableVideo || cinemaVideoMode)) {
      enforceHDQuality(mp);
      if (meta.videoId && meta.videoId !== lastResizeKickVid) {
        lastResizeKickVid = meta.videoId;
        try {
          if (typeof mp.setSize === 'function') mp.setSize();
          window.dispatchEvent(new Event('resize'));
        } catch (_) {}
      }
    }
    // Keep embedded YTM player at 100% unmuted so macOS System Volume controls output cleanly
    try {
      if (mp && typeof mp.getVolume === 'function' && mp.getVolume() < 95) mp.setVolume(100);
      if (mp && typeof mp.isMuted === 'function' && mp.isMuted()) mp.unMute();
    } catch (_) {}
    const isBuffering = Boolean(mp && typeof mp.getPlayerState === 'function' && mp.getPlayerState() === 3);

    const payload = {
      type: 'state',
      version: '4.0.0-embedded',
      signedIn,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      artworkUrl: meta.artworkUrl,
      videoId: meta.videoId,
      isLiked: meta.isLiked,
      currentTime: metrics.currentTime,
      duration: metrics.duration,
      isPlaying: metrics.isPlaying,
      volume: metrics.volume,
      isMuted: metrics.isMuted,
      shuffle: metrics.shuffle,
      repeatMode: metrics.repeatMode,
      hasPlayableVideo: videoInfo.hasPlayableVideo,
      videoAvailable: videoInfo.videoAvailable,
      isBuffering,
      capabilities: metrics.capabilities,
      queue,
      timestamp: Date.now()
    };

    const now = Date.now();
    const sig = JSON.stringify([
      payload.title, payload.artist, payload.isPlaying,
      Math.floor(payload.currentTime), Math.floor(payload.duration),
      Math.round(payload.volume * 100), payload.isMuted,
      payload.shuffle, payload.repeatMode,
      payload.hasPlayableVideo, payload.isBuffering,
      payload.queue.length,
      payload.queue.findIndex((q) => q.isActive)
    ]);

    if (force || sig !== lastSignature || (now - lastSentAt) > 3500) {
      lastSignature = sig;
      lastSentAt = now;
      postSwift(payload);
    }
  }

  // ── SPA Navigation & Library Scraper (Keeps audio playing uninterrupted!) ──

  function navigateSPA(endpoint) {
    const app = document.querySelector('ytmusic-app');
    if (app && typeof app.fire === 'function') {
      app.fire('yt-navigate', { endpoint });
      return true;
    }
    if (app) {
      app.dispatchEvent(new CustomEvent('yt-navigate', { detail: { endpoint }, bubbles: true, composed: true }));
      return true;
    }
    return false;
  }

  function scrapeCurrentPageItems(section, headingFallback) {
    const tracks = [];
    const collections = [];
    const seenTracks = new Set();
    const seenCols = new Set();

    // 1. Song rows (Liked Songs, Playlist tracks, Search songs, History)
    const rows = document.querySelectorAll('#contents ytmusic-responsive-list-item-renderer, ytmusic-shelf-renderer ytmusic-responsive-list-item-renderer, ytmusic-playlist-shelf-renderer ytmusic-responsive-list-item-renderer');
    rows.forEach((row) => {
      if (tracks.length >= 80) return;
      if (row.hasAttribute('hidden') || row.closest('[hidden]')) return;
      try {
        const d = row.data || (row.__data && row.__data.data) || null;
        let videoId = '';
        let playlistId = '';
        let browseId = '';

        if (d) {
          videoId =
            d.playlistItemData?.videoId ||
            d.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
            '';
          playlistId =
            d.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.playlistId ||
            d.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
            '';
          browseId = d.navigationEndpoint?.browseEndpoint?.browseId || '';
        }

        // Fallback videoId from link href
        if (!videoId) {
          const watchLink = row.querySelector('a[href*="watch?v="]');
          if (watchLink) {
            const u = new URL(watchLink.href, location.origin);
            videoId = u.searchParams.get('v') || '';
            if (!playlistId) playlistId = u.searchParams.get('list') || '';
          }
        }

        const titleEl = row.querySelector('.title-column yt-formatted-string, yt-formatted-string.title, a.yt-simple-endpoint');
        const title = titleEl ? titleEl.textContent.trim() : '';
        if (!title) return;

        const secCols = Array.from(row.querySelectorAll('.secondary-flex-columns yt-formatted-string'))
          .map((el) => el.textContent.trim())
          .filter(Boolean);
        const artist = secCols[0] || '';
        const album = secCols[1] || '';

        const durEl = row.querySelector('.fixed-columns yt-formatted-string');
        const durationText = durEl ? durEl.textContent.trim() : '';

        const img = row.querySelector('img');
        let artworkUrl = img ? upgradeArtwork(img.src, 300) : '';
        if (d?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.length) {
          const thumbs = d.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails;
          artworkUrl = upgradeArtwork(thumbs[thumbs.length - 1].url, 300);
        }

        if (videoId) {
          const key = `${videoId}::${title}`;
          if (seenTracks.has(key)) return;
          seenTracks.add(key);
          tracks.push({ title, artist, album, durationText, artworkUrl, videoId, playlistId });
        } else if (browseId) {
          if (seenCols.has(browseId)) return;
          seenCols.add(browseId);
          collections.push({ title, subtitle: artist, artworkUrl, browseId, playlistId });
        }
      } catch (_) {}
    });

    // 2. Cards (Playlists, Albums, Quick Picks, Library Grid)
    const cards = document.querySelectorAll('ytmusic-two-row-item-renderer');
    cards.forEach((card) => {
      if (collections.length >= 50) return;
      if (card.hasAttribute('hidden') || card.closest('[hidden]')) return;
      try {
        const d = card.data || (card.__data && card.__data.data) || null;
        const titleEl = card.querySelector('.title yt-formatted-string, .title a, .title');
        const title = titleEl ? titleEl.textContent.trim() : '';
        if (!title) return;

        const subEl = card.querySelector('.subtitle');
        const subtitle = subEl ? subEl.textContent.trim() : '';

        const img = card.querySelector('img');
        let artworkUrl = img ? upgradeArtwork(img.src, 400) : '';
        if (d?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails?.length) {
          const thumbs = d.thumbnailRenderer.musicThumbnailRenderer.thumbnail.thumbnails;
          artworkUrl = upgradeArtwork(thumbs[thumbs.length - 1].url, 400);
        }

        const browseId = d?.navigationEndpoint?.browseEndpoint?.browseId || '';
        const videoId = d?.navigationEndpoint?.watchEndpoint?.videoId || '';
        const playlistId =
          d?.navigationEndpoint?.watchEndpoint?.playlistId ||
          d?.thumbnailOverlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
          '';

        if (videoId && !browseId) {
          const key = `${videoId}::${title}`;
          if (!seenTracks.has(key)) {
            seenTracks.add(key);
            tracks.push({ title, artist: subtitle, album: '', durationText: '', artworkUrl, videoId, playlistId });
          }
        } else if (browseId || playlistId) {
          const colKey = browseId || playlistId;
          if (seenCols.has(colKey)) return;
          seenCols.add(colKey);
          collections.push({ title, subtitle, artworkUrl, browseId, playlistId });
        }
      } catch (_) {}
    });

    // Page title
    const headerTitle =
      document.querySelector('ytmusic-responsive-header-renderer h1, ytmusic-detail-header-renderer h2')?.textContent?.trim() ||
      headingFallback;

    postSwift({
      type: 'library_data',
      section,
      heading: headerTitle,
      signedIn: detectSignedIn(),
      tracks,
      collections
    });
  }

  function handleBrowseLibrary(section, query, browseId) {
    isBrowsingLibrary = true;
    // Close player page briefly so browse DOM mounts cleanly
    try {
      const layout = document.querySelector('ytmusic-app-layout');
      if (layout && layout.hasAttribute('player-page-open_')) {
        const toggleBtn = document.querySelector('ytmusic-player-bar .toggle-player-page-button');
        if (toggleBtn) toggleBtn.click();
      }
    } catch (_) {}

    let endpoint = null;
    let heading = 'Library';

    if (browseId) {
      endpoint = { browseEndpoint: { browseId } };
      heading = 'Playlist';
    } else {
      switch (section) {
        case 'liked':
          endpoint = { browseEndpoint: { browseId: 'VLLM' } };
          heading = 'Liked Songs';
          break;
        case 'playlists':
          endpoint = { browseEndpoint: { browseId: 'FEmusic_liked_playlists' } };
          heading = 'Your Playlists';
          break;
        case 'history':
          endpoint = { browseEndpoint: { browseId: 'FEmusic_history' } };
          heading = 'Recently Played';
          break;
        case 'home':
          endpoint = { browseEndpoint: { browseId: 'FEmusic_home' } };
          heading = 'Home & Quick Picks';
          break;
        case 'search':
          if (query && query.trim()) {
            endpoint = { searchEndpoint: { query: query.trim() } };
            heading = `Search: ${query.trim()}`;
          }
          break;
        default:
          endpoint = { browseEndpoint: { browseId: 'FEmusic_library_landing' } };
          heading = 'Library';
      }
    }

    if (endpoint) {
      navigateSPA(endpoint);
    }

    clearTimeout(pendingBrowseTimer);
    // Emit two passes (fast initial + settled after lazy images/DOM hydrate)
    pendingBrowseTimer = setTimeout(() => {
      scrapeCurrentPageItems(section, heading);
      setTimeout(() => {
        scrapeCurrentPageItems(section, heading);
        isBrowsingLibrary = false;
      }, 950);
    }, 650);
  }

  // ── Command Executor ───────────────────────────────────────────────────────

  window.__auraYTMCommand = function (msg) {
    if (!msg || !msg.command) return;
    const mp = getMoviePlayer();
    const video = document.querySelector('video.html5-main-video') || document.querySelector('video');

    try {
      switch (msg.command) {
        case 'getState':
          broadcastState(true);
          return;

        case 'setCinemaVideoMode':
          applyCinemaVideoMode(Boolean(msg.enabled));
          return;

        case 'setPreferMusicVideo':
          preferMusicVideo = Boolean(msg.prefer);
          lastAutoVideoSwitchKey = '';
          broadcastState(true);
          return;

        case 'fetchRecentHistory': {
          navigateSPA({ browseEndpoint: { browseId: 'FEmusic_history' } });
          setTimeout(() => {
            const rows = document.querySelectorAll('#contents ytmusic-responsive-list-item-renderer, ytmusic-shelf-renderer ytmusic-responsive-list-item-renderer');
            const tracks = [];
            const seen = new Set();
            rows.forEach((row) => {
              if (tracks.length >= 25) return;
              if (row.hasAttribute('hidden') || row.closest('[hidden]')) return;
              try {
                const d = row.data || row.__data?.data || null;
                let videoId =
                  d?.playlistItemData?.videoId ||
                  d?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
                  '';
                if (!videoId) {
                  const link = row.querySelector('a[href*="watch?v="]');
                  if (link) videoId = new URL(link.href, location.origin).searchParams.get('v') || '';
                }
                const titleEl = row.querySelector('.title-column yt-formatted-string, yt-formatted-string.title, a.yt-simple-endpoint');
                const title = titleEl ? titleEl.textContent.trim() : '';
                if (!title || !videoId) return;
                if (seen.has(videoId)) return;
                seen.add(videoId);
                const secCols = Array.from(row.querySelectorAll('.secondary-flex-columns yt-formatted-string')).map((el) => el.textContent.trim()).filter(Boolean);
                const durEl = row.querySelector('.fixed-columns yt-formatted-string');
                const img = row.querySelector('img');
                let artworkUrl = img ? upgradeArtwork(img.src, 600) : '';
                const thumbs = d?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
                if (Array.isArray(thumbs) && thumbs.length) artworkUrl = upgradeArtwork(thumbs[thumbs.length - 1].url, 600);
                tracks.push({
                  title,
                  artist: secCols[0] || '',
                  album: secCols[1] || '',
                  durationText: durEl ? durEl.textContent.trim() : '',
                  artworkUrl,
                  videoId
                });
              } catch (_) {}
            });
            if (tracks.length > 0) {
              postSwift({ type: 'recent_history', tracks });
            }
          }, 1100);
          return;
        }

        case 'browseLibrary':
          handleBrowseLibrary(msg.section || 'liked', msg.query || '', msg.browseId || '');
          return;

        case 'openPlaylist':
          if (msg.browseId) {
            handleBrowseLibrary('playlist', '', msg.browseId);
          } else if (msg.playlistId) {
            handleBrowseLibrary('playlist', '', msg.playlistId.startsWith('VL') ? msg.playlistId : `VL${msg.playlistId}`);
          }
          return;

        case 'playItem': {
          isBrowsingLibrary = false;
          const videoId = msg.videoId || '';
          const playlistId = msg.playlistId || '';
          if (videoId) {
            const watchEndpoint = { videoId };
            if (playlistId) watchEndpoint.playlistId = playlistId;
            navigateSPA({ watchEndpoint });
            setTimeout(() => broadcastState(true), 500);
            setTimeout(() => broadcastState(true), 1500);
          } else if (playlistId) {
            navigateSPA({ watchPlaylistEndpoint: { playlistId } });
            setTimeout(() => broadcastState(true), 600);
            setTimeout(() => broadcastState(true), 1600);
          }
          return;
        }

        case 'togglePlayPause': {
          const btn = document.querySelector('ytmusic-player-bar #play-pause-button, ytmusic-player-bar .play-pause-button');
          if (btn) btn.click();
          else if (mp && typeof mp.getPlayerState === 'function') {
            if (mp.getPlayerState() === 1) mp.pauseVideo();
            else mp.playVideo();
          } else if (video) {
            if (video.paused) video.play();
            else video.pause();
          }
          setTimeout(() => broadcastState(true), 150);
          return;
        }

        case 'next': {
          const btn = document.querySelector('ytmusic-player-bar .next-button');
          if (btn) btn.click();
          else if (mp && typeof mp.nextVideo === 'function') mp.nextVideo();
          setTimeout(() => broadcastState(true), 350);
          setTimeout(() => broadcastState(true), 1000);
          return;
        }

        case 'previous': {
          const btn = document.querySelector('ytmusic-player-bar .previous-button');
          if (btn) btn.click();
          else if (mp && typeof mp.previousVideo === 'function') mp.previousVideo();
          setTimeout(() => broadcastState(true), 350);
          setTimeout(() => broadcastState(true), 1000);
          return;
        }

        case 'seek': {
          const t = Number(msg.time);
          if (!Number.isFinite(t)) return;
          if (mp && typeof mp.seekTo === 'function') mp.seekTo(Math.max(0, t), true);
          else if (video) video.currentTime = Math.max(0, t);
          setTimeout(() => broadcastState(true), 150);
          return;
        }

        case 'setVolume': {
          const v = Math.max(0, Math.min(1, Number(msg.volume)));
          if (!Number.isFinite(v)) return;
          if (mp && typeof mp.setVolume === 'function') {
            mp.setVolume(Math.round(v * 100));
            if (v > 0 && typeof mp.unMute === 'function') mp.unMute();
          } else if (video) {
            video.volume = v;
            if (v > 0) video.muted = false;
          }
          setTimeout(() => broadcastState(true), 120);
          return;
        }

        case 'toggleMute': {
          if (mp && typeof mp.isMuted === 'function') {
            if (mp.isMuted()) mp.unMute();
            else mp.mute();
          } else if (video) video.muted = !video.muted;
          setTimeout(() => broadcastState(true), 120);
          return;
        }

        case 'toggleShuffle': {
          const btn = document.querySelector('ytmusic-player-bar .shuffle');
          if (btn) btn.click();
          setTimeout(() => broadcastState(true), 200);
          return;
        }

        case 'cycleRepeat': {
          const btn = document.querySelector('ytmusic-player-bar .repeat');
          if (btn) btn.click();
          setTimeout(() => broadcastState(true), 200);
          return;
        }

        case 'playQueueIndex': {
          const idx = Number(msg.index);
          let targetVideoId = msg.videoId || '';
          let targetPlaylistId = '';

          // Resolve exact videoId & playlistId from Polymer queue state
          try {
            const qEl = document.querySelector('ytmusic-player-queue');
            const qState = qEl?.queue?.getState?.();
            const rawItems = qState?.items;
            targetPlaylistId = qState?.playlistId || '';
            if (Array.isArray(rawItems)) {
              let entry = (idx >= 0 && rawItems[idx]) ? rawItems[idx] : null;
              if (!entry && targetVideoId) {
                entry = rawItems.find((e) => {
                  const r = e.playlistPanelVideoRenderer || e.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
                  return r && r.videoId === targetVideoId;
                });
              }
              if (entry) {
                const r = entry.playlistPanelVideoRenderer || entry.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
                if (r?.videoId) targetVideoId = r.videoId;
                if (!targetPlaylistId && r?.navigationEndpoint?.watchEndpoint?.playlistId) {
                  targetPlaylistId = r.navigationEndpoint.watchEndpoint.playlistId;
                }
              }
            }
          } catch (_) {}

          // 1. Try clicking the real DOM queue item play button first (preserves queue cleanly)
          const items = Array.from(document.querySelectorAll('ytmusic-player-queue-item'));
          let domTarget = null;
          if (targetVideoId) {
            domTarget = items.find((el) => {
              const d = el.data || el.__data?.data;
              return d && (d.videoId === targetVideoId || d.navigationEndpoint?.watchEndpoint?.videoId === targetVideoId);
            });
          }
          if (!domTarget && idx >= 0 && items[idx]) {
            domTarget = items[idx];
          }
          if (domTarget) {
            const playBtn =
              domTarget.querySelector('ytmusic-play-button-renderer button') ||
              domTarget.querySelector('ytmusic-play-button-renderer') ||
              domTarget.querySelector('.thumbnail-overlay') ||
              domTarget.querySelector('.song-title') ||
              domTarget;
            playBtn.click();
          }

          // 2. Verify after 220ms that YouTube Music ACTUALLY switched to targetVideoId;
          // if not, force switch via #movie_player API (and URL fallback if needed)!
          setTimeout(() => {
            try {
              const curVid = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData()?.video_id : '';
              if (targetVideoId && curVid !== targetVideoId) {
                if (mp && typeof mp.loadVideoById === 'function') {
                  if (targetPlaylistId) {
                    mp.loadVideoById({ videoId: targetVideoId, list: targetPlaylistId });
                  } else {
                    mp.loadVideoById(targetVideoId);
                  }
                } else if (mp && typeof mp.playVideoAt === 'function' && idx >= 0) {
                  mp.playVideoAt(idx);
                }
              }
            } catch (_) {}
            broadcastState(true);

            // 3. Final safety check at 650ms: if #movie_player still didn't switch, navigate watch URL
            setTimeout(() => {
              try {
                const curVid2 = mp && typeof mp.getVideoData === 'function' ? mp.getVideoData()?.video_id : '';
                if (targetVideoId && curVid2 !== targetVideoId) {
                  const listParam = targetPlaylistId ? `&list=${encodeURIComponent(targetPlaylistId)}` : '';
                  window.location.href = `https://music.youtube.com/watch?v=${encodeURIComponent(targetVideoId)}${listParam}`;
                }
              } catch (_) {}
              broadcastState(true);
            }, 430);
          }, 220);
          return;
        }
      }
    } catch (err) {
      console.warn('[AURA Embedded YTM] Command error:', msg.command, err);
    }
  };

  setInterval(() => broadcastState(false), 500);
  setTimeout(() => broadcastState(true), 800);
  setTimeout(() => broadcastState(true), 2500);
})();
