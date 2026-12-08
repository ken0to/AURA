// AURA Page Bridge (MAIN World on music.youtube.com)
// Reads live state directly from YouTube Music's #movie_player API, navigator.mediaSession,
// ytmusic-player-bar, and ytmusic-player-queue, and executes exact bidirectional controls.

(function () {
  'use strict';

  if (window.__auraPageBridgeV3) return;
  window.__auraPageBridgeV3 = true;

  const MSG_SOURCE_PAGE = 'AURA_PAGE_BRIDGE';
  const MSG_SOURCE_EXT = 'AURA_EXT_CONTENT';

  let lastSignature = '';
  let lastBroadcastAt = 0;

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

  function parseTimeStr(str) {
    if (!str) return 0;
    const parts = str.trim().split(':').map(Number);
    if (parts.some(isNaN)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function getMoviePlayer() {
    return document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  }

  function extractTrackMetadata() {
    let title = '';
    let artist = '';
    let album = '';
    let artworkUrl = '';
    let videoId = '';

    // 1. MediaSession metadata (authoritative when playing)
    try {
      const ms = navigator.mediaSession && navigator.mediaSession.metadata;
      if (ms) {
        if (ms.title) title = ms.title.trim();
        if (ms.artist) artist = ms.artist.trim();
        if (ms.album) album = ms.album.trim();
        if (Array.isArray(ms.artwork) && ms.artwork.length > 0) {
          // Pick largest artwork
          const sorted = [...ms.artwork].sort((a, b) => {
            const sa = parseInt((a.sizes || '0').split('x')[0], 10) || 0;
            const sb = parseInt((b.sizes || '0').split('x')[0], 10) || 0;
            return sb - sa;
          });
          artworkUrl = upgradeArtwork(sorted[0].src, 1000);
        }
      }
    } catch (_) {}

    // 2. Player Bar DOM (fills any gaps & album)
    const bar = document.querySelector('ytmusic-player-bar');
    if (bar) {
      if (!title) {
        const titleEl = bar.querySelector('yt-formatted-string.title, .title.ytmusic-player-bar, .content-info-wrapper .title');
        if (titleEl && titleEl.textContent) title = titleEl.textContent.trim();
      }

      const byline = bar.querySelector('yt-formatted-string.byline, .byline.ytmusic-player-bar, .subtitle');
      if (byline) {
        const links = Array.from(byline.querySelectorAll('a'))
          .map((a) => (a.textContent || '').trim())
          .filter(Boolean);
        if (!artist && links.length > 0) {
          artist = links[0];
        } else if (!artist && byline.textContent) {
          artist = byline.textContent.split('•')[0].trim();
        }
        if (!album && links.length > 1) {
          // Filter out year-only strings
          const albumCand = links.find((t, idx) => idx > 0 && !/^\d{4}$/.test(t) && !/views|plays/i.test(t));
          if (albumCand) album = albumCand;
        }
      }

      if (!artworkUrl) {
        const img = bar.querySelector('img.image, #song-image img, .thumbnail img, img');
        if (img && img.src) artworkUrl = upgradeArtwork(img.src, 1000);
      }
    }

    // 3. Movie player videoData (videoId + last-resort title/artist)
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

    // 4. Fallback artwork from videoId if thumbnail missing
    if (!artworkUrl && videoId) {
      artworkUrl = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
    }

    // 5. Like status
    let isLiked = false;
    try {
      const likeBtn = document.querySelector('ytmusic-player-bar #button-shape-like button, ytmusic-player-bar ytmusic-like-button-renderer .like button');
      if (likeBtn) {
        isLiked = likeBtn.getAttribute('aria-pressed') === 'true';
      }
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

    // Time & duration: prefer #movie_player API -> <video> -> progress slider -> .time-info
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
        if (typeof mp.getPlayerState === 'function') {
          const ps = mp.getPlayerState();
          // 1 = PLAYING
          if (ps === 1) isPlaying = true;
        }
        if (typeof mp.getVolume === 'function') {
          const vol = Number(mp.getVolume());
          if (Number.isFinite(vol)) volume = Math.max(0, Math.min(1, vol / 100));
        }
        if (typeof mp.isMuted === 'function') {
          isMuted = Boolean(mp.isMuted());
        }
      } catch (_) {}
    }

    if (video) {
      if (currentTime === 0 && Number.isFinite(video.currentTime) && video.currentTime > 0) {
        currentTime = video.currentTime;
      }
      if (duration === 0 && Number.isFinite(video.duration) && video.duration > 0) {
        duration = video.duration;
      }
      if (!isPlaying && !video.paused && !video.ended && video.readyState >= 2) {
        isPlaying = true;
      }
    }

    // Fallback: progress slider & time-info text
    if (duration === 0) {
      const slider = document.querySelector('ytmusic-player-bar #progress-bar, tp-yt-paper-slider#progress-bar');
      if (slider) {
        const v = parseFloat(slider.getAttribute('value'));
        const m = parseFloat(slider.getAttribute('max'));
        if (Number.isFinite(v) && currentTime === 0) currentTime = v;
        if (Number.isFinite(m) && m > 0) duration = m;
      }
    }

    if (duration === 0) {
      const timeEl = document.querySelector('ytmusic-player-bar .time-info, .time-info');
      if (timeEl && timeEl.textContent) {
        const match = timeEl.textContent.match(/(\d+:\d+(?::\d+)?)\s*\/\s*(\d+:\d+(?::\d+)?)/);
        if (match) {
          if (currentTime === 0) currentTime = parseTimeStr(match[1]);
          duration = parseTimeStr(match[2]);
        }
      }
    }

    // Double-check play/pause button aria-label
    const playBtn = document.querySelector('ytmusic-player-bar #play-pause-button, ytmusic-player-bar .play-pause-button');
    if (playBtn) {
      const lbl = (playBtn.getAttribute('aria-label') || playBtn.getAttribute('title') || '').toLowerCase();
      if (lbl.includes('pause')) isPlaying = true;
      else if (lbl.includes('play') && !video) isPlaying = false;
    }

    // Shuffle state
    let shuffle = false;
    const shuffleBtn = document.querySelector('ytmusic-player-bar .shuffle, ytmusic-player-bar tp-yt-paper-icon-button.shuffle');
    if (shuffleBtn) {
      const pressed = shuffleBtn.getAttribute('aria-pressed');
      const lbl = (shuffleBtn.getAttribute('aria-label') || '').toLowerCase();
      shuffle = pressed === 'true' || lbl.includes('shuffle on');
    }

    // Repeat mode
    let repeatMode = 'off';
    const bar = document.querySelector('ytmusic-player-bar');
    if (bar && typeof bar.repeatMode === 'string') {
      const rm = bar.repeatMode.toUpperCase();
      if (rm === 'ONE') repeatMode = 'one';
      else if (rm === 'ALL') repeatMode = 'all';
    } else {
      const repeatBtn = document.querySelector('ytmusic-player-bar .repeat, ytmusic-player-bar tp-yt-paper-icon-button.repeat');
      if (repeatBtn) {
        const lbl = (repeatBtn.getAttribute('aria-label') || repeatBtn.getAttribute('title') || '').toLowerCase();
        if (lbl.includes('repeat one')) repeatMode = 'one';
        else if (lbl.includes('repeat all')) repeatMode = 'all';
      }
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

    // Strategy 1: Live visible DOM queue items (skips YTM's hidden song/video duplicate counterparts)
    const domItems = document.querySelectorAll('ytmusic-player-queue-item');
    if (domItems && domItems.length > 0) {
      domItems.forEach((el, domIdx) => {
        // Skip hidden duplicate song/video wrapper counterparts
        if (el.hasAttribute('hidden') || el.offsetParent === null) return;
        try {
          const cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return;
        } catch (_) {}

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
        let album = '';
        try {
          const d = el.data || (el.__data && el.__data.data);
          if (d) {
            videoId = d.videoId || (d.navigationEndpoint && d.navigationEndpoint.watchEndpoint && d.navigationEndpoint.watchEndpoint.videoId) || '';
            const thumbs = d.thumbnail && d.thumbnail.thumbnails;
            if (Array.isArray(thumbs) && thumbs.length > 0) {
              artworkUrl = upgradeArtwork(thumbs[thumbs.length - 1].url, 600);
            }
          }
        } catch (_) {}

        const isSelected = el.hasAttribute('selected') || el.classList.contains('iron-selected');

        queue.push({
          index: domIdx,
          title,
          artist,
          album,
          durationText,
          artworkUrl,
          isActive: isSelected,
          videoId
        });
      });
    }

    // Strategy 2: If DOM queue hasn't rendered yet, inspect ytmusic-player-queue Polymer state
    if (queue.length === 0) {
      try {
        const qEl = document.querySelector('ytmusic-player-queue');
        const rawItems = qEl && qEl.queue && typeof qEl.queue.getState === 'function'
          ? qEl.queue.getState().items
          : null;
        if (Array.isArray(rawItems)) {
          rawItems.slice(0, 25).forEach((entry, idx) => {
            const r = entry.playlistPanelVideoRenderer || entry.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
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
    }

    // Guarantee AT MOST ONE canonical active item matching the currently playing track
    if (queue.length > 0) {
      let chosen = -1;
      if (currentVideoId) {
        chosen = queue.findIndex((q) => q.videoId && q.videoId === currentVideoId);
      }
      if (chosen < 0) {
        // Prefer the item that is BOTH selected and matches currentTitle
        if (currentTitle) {
          chosen = queue.findIndex((q) => q.isActive && q.title.toLowerCase() === currentTitle.toLowerCase());
        }
      }
      if (chosen < 0 && currentTitle) {
        chosen = queue.findIndex((q) => q.title.toLowerCase() === currentTitle.toLowerCase());
      }
      if (chosen < 0) {
        // Fallback to last selected item
        for (let i = queue.length - 1; i >= 0; i--) {
          if (queue[i].isActive) { chosen = i; break; }
        }
      }
      queue.forEach((q, i) => {
        q.isActive = (i === chosen);
      });

      // Keep a 25-track window centered around the active track so large playlists always include it
      if (queue.length > 25) {
        const anchor = chosen >= 0 ? chosen : 0;
        const start = Math.max(0, Math.min(queue.length - 25, anchor - 12));
        return queue.slice(start, start + 25);
      }
    }

    return queue;
  }

  function buildFullState() {
    const meta = extractTrackMetadata();
    const metrics = extractPlaybackMetrics();
    const queue = extractQueue(meta.title, meta.videoId);

    return {
      type: 'state',
      version: '3.0.0',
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
      capabilities: metrics.capabilities,
      queue,
      timestamp: Date.now()
    };
  }

  function broadcastState(force = false) {
    const state = buildFullState();
    const now = Date.now();
    const sig = JSON.stringify([
      state.title,
      state.artist,
      state.isPlaying,
      Math.floor(state.currentTime),
      Math.floor(state.duration),
      Math.round(state.volume * 100),
      state.isMuted,
      state.shuffle,
      state.repeatMode,
      state.queue.length,
      state.queue.findIndex((q) => q.isActive)
    ]);

    // Always broadcast at least once every 4 seconds as a live heartbeat, or immediately on any change/force
    if (force || sig !== lastSignature || (now - lastBroadcastAt) > 4000) {
      lastSignature = sig;
      lastBroadcastAt = now;
      window.postMessage({ source: MSG_SOURCE_PAGE, payload: state }, '*');
    }
  }

  // ── Bidirectional Control Execution ────────────────────────────────────────

  function executeCommand(msg) {
    const cmd = msg.command;
    const mp = getMoviePlayer();
    const video = document.querySelector('video.html5-main-video') || document.querySelector('video');

    try {
      switch (cmd) {
        case 'getState':
          broadcastState(true);
          return;

        case 'togglePlayPause': {
          const btn = document.querySelector('ytmusic-player-bar #play-pause-button, ytmusic-player-bar .play-pause-button');
          if (btn) {
            btn.click();
          } else if (mp && typeof mp.getPlayerState === 'function') {
            if (mp.getPlayerState() === 1) mp.pauseVideo();
            else mp.playVideo();
          } else if (video) {
            if (video.paused) video.play();
            else video.pause();
          }
          setTimeout(() => broadcastState(true), 120);
          setTimeout(() => broadcastState(true), 400);
          return;
        }

        case 'next': {
          const btn = document.querySelector('ytmusic-player-bar .next-button, ytmusic-player-bar tp-yt-paper-icon-button.next-button');
          if (btn) btn.click();
          else if (mp && typeof mp.nextVideo === 'function') mp.nextVideo();
          setTimeout(() => broadcastState(true), 300);
          setTimeout(() => broadcastState(true), 900);
          return;
        }

        case 'previous': {
          const btn = document.querySelector('ytmusic-player-bar .previous-button, ytmusic-player-bar tp-yt-paper-icon-button.previous-button');
          if (btn) btn.click();
          else if (mp && typeof mp.previousVideo === 'function') mp.previousVideo();
          setTimeout(() => broadcastState(true), 300);
          setTimeout(() => broadcastState(true), 900);
          return;
        }

        case 'seek': {
          const target = Number(msg.time);
          if (!Number.isFinite(target)) return;
          if (mp && typeof mp.seekTo === 'function') {
            mp.seekTo(Math.max(0, target), true);
          } else if (video) {
            video.currentTime = Math.max(0, target);
          }
          setTimeout(() => broadcastState(true), 120);
          return;
        }

        case 'setVolume': {
          const v = Math.max(0, Math.min(1, Number(msg.volume)));
          if (!Number.isFinite(v)) return;
          const pct = Math.round(v * 100);
          if (mp && typeof mp.setVolume === 'function') {
            mp.setVolume(pct);
            if (pct > 0 && typeof mp.unMute === 'function') mp.unMute();
          } else if (video) {
            video.volume = v;
            if (v > 0) video.muted = false;
          }
          const slider = document.querySelector('ytmusic-player-bar #volume-slider, tp-yt-paper-slider#volume-slider');
          if (slider) {
            slider.value = pct;
            slider.dispatchEvent(new CustomEvent('immediate-value-changed', { detail: { value: pct }, bubbles: true }));
            slider.dispatchEvent(new CustomEvent('value-changed', { detail: { value: pct }, bubbles: true }));
          }
          setTimeout(() => broadcastState(true), 120);
          return;
        }

        case 'toggleMute': {
          if (mp && typeof mp.isMuted === 'function') {
            if (mp.isMuted()) mp.unMute();
            else mp.mute();
          } else if (video) {
            video.muted = !video.muted;
          }
          setTimeout(() => broadcastState(true), 120);
          return;
        }

        case 'toggleShuffle': {
          const btn = document.querySelector('ytmusic-player-bar .shuffle, ytmusic-player-bar tp-yt-paper-icon-button.shuffle');
          if (btn) btn.click();
          setTimeout(() => broadcastState(true), 200);
          return;
        }

        case 'cycleRepeat': {
          const btn = document.querySelector('ytmusic-player-bar .repeat, ytmusic-player-bar tp-yt-paper-icon-button.repeat');
          if (btn) btn.click();
          setTimeout(() => broadcastState(true), 200);
          return;
        }

        case 'playQueueIndex': {
          const idx = Number(msg.index);
          const items = document.querySelectorAll('ytmusic-player-queue-item');
          if (items && items[idx]) {
            const item = items[idx];
            const playTarget =
              item.querySelector('ytmusic-play-button-renderer') ||
              item.querySelector('.thumbnail-overlay') ||
              item.querySelector('.song-title') ||
              item;
            playTarget.click();
            setTimeout(() => broadcastState(true), 350);
            setTimeout(() => broadcastState(true), 1000);
          }
          return;
        }

        default:
          break;
      }
    } catch (err) {
      console.warn('[AURA PageBridge] Command failed:', cmd, err);
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_EXT) return;
    executeCommand(event.data.payload || {});
  });

  // Poll cleanly every 450ms + observe media events
  setInterval(() => broadcastState(false), 450);

  function bindVideoListeners() {
    const v = document.querySelector('video');
    if (v && !v.__auraBound) {
      v.__auraBound = true;
      ['play', 'pause', 'loadedmetadata', 'durationchange', 'seeked', 'volumechange', 'ended'].forEach((ev) => {
        v.addEventListener(ev, () => broadcastState(true));
      });
    }
  }

  bindVideoListeners();
  setInterval(bindVideoListeners, 2500);

  // Initial immediate pushes
  setTimeout(() => broadcastState(true), 250);
  setTimeout(() => broadcastState(true), 1200);
  console.log('[AURA] Page bridge v3 ready on YouTube Music');
})();
