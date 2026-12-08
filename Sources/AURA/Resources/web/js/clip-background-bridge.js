// AURA Companion Clip Bridge (runs inside ClipBackgroundEngine's muted WKWebView on youtube.com)
// Forces crisp 1080p/1440p/4K HD quality from chunk #1 (pre-seeding yt-player-quality, Theater
// viewport metrics, setPlaybackQualityRange, and low-res MSE buffer flush), stays strictly muted,
// guards against ads/static images, and loops smoothly before YouTube endscreens.

(function () {
  'use strict';

  if (!location.hostname.includes('youtube.com') || location.hostname.includes('music.youtube.com')) return;

  // CRITICAL: Seed YouTube's quality & theater preference at documentStart BEFORE base.js boots
  try {
    const now = Date.now();
    const exp = now + 2592000000;
    localStorage.setItem('yt-player-quality', JSON.stringify({
      data: JSON.stringify({ quality: 2160, previousQuality: 1080 }),
      expiration: exp,
      creation: now
    }));
    document.cookie = 'wide=1; path=/; domain=.youtube.com; max-age=31536000';
  } catch (_) {}

  if (window.__auraClipBridgeV1) return;
  window.__auraClipBridgeV1 = true;

  let desiredPlaying = true;
  let desiredVideoId = new URLSearchParams(location.search).get('v') || '';
  let loopStartSec = 14;
  let initialStartSec = 0;
  let didInitialSeek = false;
  let didReportReady = false;
  let didReportFail = false;
  let lastAdState = false;
  let motionChecked = false;
  let firstFrameSample = null;
  let didFlushLowResBuffer = false;
  let didKickPlayerSize = false;
  let hdWaitStartMs = 0;

  function postSwift(obj) {
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.auraClip) {
        window.webkit.messageHandlers.auraClip.postMessage(obj);
      }
    } catch (_) {}
  }

  function injectCinemaCSS() {
    if (document.getElementById('aura-clip-cinema-css')) return;
    const style = document.createElement('style');
    style.id = 'aura-clip-cinema-css';
    style.textContent = `
      html, body {
        overflow: hidden !important;
        background: #000 !important;
        margin: 0 !important;
        padding: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
      }
      ytd-masthead, #masthead-container, #secondary, #below, #related, #comments,
      ytd-mini-guide-renderer, tp-yt-app-drawer, ytd-popup-container, tp-yt-iron-overlay-backdrop,
      .ytp-chrome-top, .ytp-chrome-bottom, .ytp-gradient-top, .ytp-gradient-bottom,
      .ytp-watermark, .ytp-pause-overlay, .ytp-spinner, .ytp-bezel, .ytp-bezel-text-hide,
      .ytp-ce-element, .ytp-endscreen-content, .ytp-cards-teaser, .ytp-paid-content-overlay,
      .ytp-suggested-action, .ytp-caption-window-container, .iv-branding, .annotation,
      .ytp-ad-overlay-container, .ytp-ad-module, .ytp-player-content {
        display: none !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      #full-bleed-container, #player-full-bleed-container, #player-container-outer,
      #player-container-inner, #player-container, #ytd-player,
      #movie_player, .html5-video-player, .html5-video-container {
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        max-width: none !important;
        max-height: none !important;
        margin: 0 !important;
        padding: 0 !important;
        z-index: 999990 !important;
        background: transparent !important;
        transform: none !important;
      }
      video.html5-main-video {
        position: fixed !important;
        inset: 0 !important;
        left: 0 !important;
        top: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        object-fit: contain !important;
        background: transparent !important;
        z-index: 999995 !important;
        transform: none !important;
        visibility: visible !important;
        opacity: 1 !important;
      }
      #aura-clip-ambient-blur {
        position: fixed !important;
        inset: -10% !important;
        width: 120vw !important;
        height: 120vh !important;
        object-fit: cover !important;
        filter: blur(52px) saturate(1.45) brightness(0.78) !important;
        transform: scale(1.08) !important;
        z-index: 999980 !important;
        pointer-events: none !important;
        opacity: 1 !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function getPlayer() {
    return document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  }

  function getVideo() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function enforceStrictMuteAndHD() {
    // Ensure YouTube's layout container reports full Theater width so ABR picks 1080p/4K
    const flexy = document.querySelector('ytd-watch-flexy');
    if (flexy && !flexy.hasAttribute('theater')) {
      try { flexy.setAttribute('theater', ''); } catch (_) {}
    }

    const mp = getPlayer();
    const v = getVideo();
    if (mp) {
      try {
        if (typeof mp.mute === 'function') mp.mute();
        if (typeof mp.setVolume === 'function') mp.setVolume(0);
        if (typeof mp.setAutonav === 'function') mp.setAutonav(false);

        if (!didKickPlayerSize) {
          didKickPlayerSize = true;
          if (typeof mp.setSize === 'function') mp.setSize();
          window.dispatchEvent(new Event('resize'));
        }

        if (typeof mp.getAvailableQualityLevels === 'function') {
          const levels = mp.getAvailableQualityLevels();
          if (Array.isArray(levels) && levels.length > 0) {
            const preferred = ['hd2160', 'hd1440', 'hd1080', 'hd720', 'highres'];
            const best = preferred.find((q) => levels.includes(q)) || levels[0];
            if (best && best !== 'auto') {
              const current = typeof mp.getPlaybackQuality === 'function' ? mp.getPlaybackQuality() : '';
              if (current !== best) {
                if (typeof mp.setPlaybackQualityRange === 'function') {
                  mp.setPlaybackQualityRange(best, best);
                }
                if (typeof mp.setPlaybackQuality === 'function') {
                  mp.setPlaybackQuality(best);
                }
                // Flush already-buffered 360p/480p chunks immediately once HD is selected
                const isLowRes = (current === 'tiny' || current === 'small' || current === 'medium' || current === 'large') ||
                  (v && v.videoHeight > 0 && v.videoHeight < 600);
                if (isLowRes && !didFlushLowResBuffer && v && v.readyState >= 2 && !isAdActive()) {
                  didFlushLowResBuffer = true;
                  const targetT = Math.max(0.2, v.currentTime + 0.05);
                  if (typeof mp.seekTo === 'function') mp.seekTo(targetT, true);
                  else v.currentTime = targetT;
                }
              }
            }
          }
        }
      } catch (_) {}
    }

    if (v) {
      v.defaultMuted = true;
      if (!v.muted) v.muted = true;
      if (v.volume !== 0) v.volume = 0;
    }
  }

  function hasHDAvailable() {
    const mp = getPlayer();
    if (!mp || typeof mp.getAvailableQualityLevels !== 'function') return false;
    try {
      const levels = mp.getAvailableQualityLevels();
      return Array.isArray(levels) && levels.some((q) => q === 'hd2160' || q === 'hd1440' || q === 'hd1080' || q === 'hd720');
    } catch (_) {
      return false;
    }
  }

  function isAdActive() {
    const mp = getPlayer();
    if (!mp) return false;
    return mp.classList.contains('ad-showing') || mp.classList.contains('ad-interrupting');
  }

  function isUnavailableError() {
    if (document.querySelector('.ytp-error')) return true;
    const errEl = document.querySelector('yt-playability-error-supported-renderers');
    if (errEl && errEl.offsetHeight > 0 && (errEl.textContent || '').trim().length > 0) return true;
    return false;
  }

  function sampleTinyFrame(v) {
    try {
      const c = document.createElement('canvas');
      c.width = 24;
      c.height = 14;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, 24, 14);
      return ctx.getImageData(0, 0, 24, 14).data;
    } catch (_) {
      return null;
    }
  }

  function checkMotion(v) {
    if (motionChecked || !v || v.readyState < 3 || v.paused || isAdActive()) return;
    const sample = sampleTinyFrame(v);
    if (!sample) {
      motionChecked = true;
      return;
    }
    if (!firstFrameSample) {
      firstFrameSample = { data: sample, t: v.currentTime };
      return;
    }
    if (Math.abs(v.currentTime - firstFrameSample.t) < 1.8) return;

    motionChecked = true;
    let diffSum = 0;
    const len = sample.length;
    for (let i = 0; i < len; i += 4) {
      diffSum += Math.abs(sample[i] - firstFrameSample.data[i]);
      diffSum += Math.abs(sample[i + 1] - firstFrameSample.data[i + 1]);
      diffSum += Math.abs(sample[i + 2] - firstFrameSample.data[i + 2]);
    }
    const meanDiff = diffSum / ((len / 4) * 3);
    if (meanDiff < 1.15 && !didReportFail) {
      didReportFail = true;
      postSwift({ type: 'clip_failed', videoId: desiredVideoId, reason: 'static_image' });
    }
  }

  function tick() {
    injectCinemaCSS();
    enforceStrictMuteAndHD();

    const vid = new URLSearchParams(location.search).get('v') || desiredVideoId;
    if (vid) desiredVideoId = vid;

    if (isUnavailableError() && !didReportFail) {
      didReportFail = true;
      postSwift({ type: 'clip_failed', videoId: desiredVideoId, reason: 'unavailable' });
      return;
    }

    const ad = isAdActive();
    if (ad !== lastAdState) {
      lastAdState = ad;
      postSwift({ type: 'clip_ad', videoId: desiredVideoId, isAd: ad });
    }
    if (ad) return;

    const v = getVideo();
    if (!v) return;

    if (!v.__auraMutedBound) {
      v.__auraMutedBound = true;
      const keepMuted = () => {
        v.muted = true;
        v.volume = 0;
      };
      v.addEventListener('volumechange', keepMuted);
      v.addEventListener('play', keepMuted);
      v.addEventListener('loadedmetadata', keepMuted);
      v.addEventListener('ended', () => {
        if (desiredPlaying && v.duration > 20) {
          v.currentTime = Math.min(loopStartSec, v.duration * 0.25);
          v.play().catch(() => {});
        }
      });
    }

    if (desiredPlaying && v.paused && v.readyState >= 2) {
      v.play().catch(() => {
        const mp = getPlayer();
        if (mp && typeof mp.playVideo === 'function') {
          try { mp.playVideo(); } catch (_) {}
        }
      });
    } else if (!desiredPlaying && !v.paused) {
      v.pause();
    }

    if (!didInitialSeek && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 25) {
      didInitialSeek = true;
      if (initialStartSec > 1.5 && initialStartSec < v.duration - 8) {
        try { v.currentTime = initialStartSec; } catch (_) {}
      }
    }

    // Loop cleanly before YouTube endscreens / credits / autonav
    if (desiredPlaying && Number.isFinite(v.duration) && v.duration > 30 && v.currentTime >= v.duration - 3.5) {
      try {
        v.currentTime = Math.min(loopStartSec, v.duration * 0.22);
        v.play().catch(() => {});
      } catch (_) {}
    }

    // Wait briefly (up to 2.6s) for HD upgrade (>= 720p) before fading the clip in,
    // so the user never sees a blurry 360p startup frame!
    if (!didReportReady && !didReportFail && v.readyState >= 3 && v.videoWidth > 0 && v.videoHeight > 0) {
      const aspect = v.videoWidth / v.videoHeight;
      if (aspect <= 1.12) {
        didReportFail = true;
        postSwift({ type: 'clip_failed', videoId: desiredVideoId, reason: 'square_art_track' });
        return;
      }

      if (v.videoHeight < 640 && hasHDAvailable()) {
        if (hdWaitStartMs === 0) hdWaitStartMs = Date.now();
        if (Date.now() - hdWaitStartMs < 2600) {
          return;
        }
      }

      if (!desiredPlaying || v.currentTime > 0.15) {
        didReportReady = true;
        postSwift({
          type: 'clip_ready',
          videoId: desiredVideoId,
          width: v.videoWidth,
          height: v.videoHeight,
          duration: Number.isFinite(v.duration) ? v.duration : 0
        });
      }
    }

    if (didReportReady && !motionChecked && desiredPlaying) {
      checkMotion(v);
    }
  }

  window.__auraClipCommand = function (cmd, params) {
    params = params || {};
    if (cmd === 'configure') {
      if (typeof params.initialStartSec === 'number') initialStartSec = params.initialStartSec;
      if (typeof params.loopStartSec === 'number') loopStartSec = params.loopStartSec;
      if (typeof params.isPlaying === 'boolean') desiredPlaying = params.isPlaying;
      didInitialSeek = false;
      didFlushLowResBuffer = false;
      didKickPlayerSize = false;
      hdWaitStartMs = 0;
      tick();
    } else if (cmd === 'setPlaying') {
      desiredPlaying = Boolean(params.isPlaying);
      const v = getVideo();
      if (v) {
        enforceStrictMuteAndHD();
        if (desiredPlaying) v.play().catch(() => {});
        else v.pause();
      }
    } else if (cmd === 'syncTime') {
      const target = Number(params.currentTime) || 0;
      const force = Boolean(params.force);
      const v = getVideo();
      if (v && !isAdActive() && Number.isFinite(v.duration) && v.duration > 20 && target < v.duration - 4) {
        const drift = Math.abs(v.currentTime - target);
        if (drift > (force ? 1.2 : 4.0)) {
          try { v.currentTime = target; } catch (_) {}
        }
      }
    }
  };

  injectCinemaCSS();

  let ambientCanvas = null;
  let ambientCtx = null;
  function updateAmbientBlur() {
    if (!document.body) return;
    if (!ambientCanvas || !ambientCanvas.isConnected) {
      ambientCanvas = document.getElementById('aura-clip-ambient-blur');
      if (!ambientCanvas) {
        ambientCanvas = document.createElement('canvas');
        ambientCanvas.id = 'aura-clip-ambient-blur';
        ambientCanvas.width = 64;
        ambientCanvas.height = 36;
        document.body.appendChild(ambientCanvas);
      }
      ambientCtx = ambientCanvas.getContext('2d', { alpha: false });
    }
    const v = getVideo();
    if (ambientCtx && v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && !isAdActive()) {
      try {
        ambientCtx.drawImage(v, 0, 0, 64, 36);
      } catch (_) {}
    }
  }

  setInterval(updateAmbientBlur, 80);
  setInterval(tick, 350);
  document.addEventListener('DOMContentLoaded', tick);
  window.addEventListener('load', tick);
})();
