// AURA v4 Main Orchestrator
// Coordinates Fullscreen Music Video layer, WebGL Spherical Lyrics, WebGL Ambient Edge Lighting,
// Spatial 3D Perspective Playlist, Luminous Artwork Loading State, Cover Flow Mode,
// Compact Floating Dock, Library/Search, and Apple Silicon power-saving lifecycle.

import { BackgroundEngine } from '/ui/js/background.js';
import { AmbientEdgeLightingEngine } from '/ui/js/edge-lighting.js';
import { SphericalLyricsEngine } from '/ui/js/spherical-lyrics.js';
import { CoverFlowEngine } from '/ui/js/coverflow.js';
import { QueueRenderer } from '/ui/js/queue.js';
import { DockController } from '/ui/js/dock.js';
import { VisualizerEngine } from '/ui/js/visualizer.js';
import { CustomizerController } from '/ui/js/customizer.js';
import { LibraryController } from '/ui/js/library.js';

function postNative(payload) {
  try {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.aura) {
      window.webkit.messageHandlers.aura.postMessage(payload);
    }
  } catch (err) {
    console.warn('[AURA] Native bridge unavailable:', err);
  }
}

class AuraApp {
  constructor() {
    this.snapshot = null;
    this.clock24h = true;

    this.baseTime = 0;
    this.baseTimestamp = performance.now();
    this.isPlaying = false;
    this.duration = 0;

    this.isRenderActive = true;
    this.batterySaver = false;
    this.lastRenderAt = 0;
    this.idleTimer = null;

    // Luminous artwork loading / instrumental card refs
    this.auraCardEl = document.getElementById('artwork-aura-card');
    this.auraArtEl = document.getElementById('aura-card-art');
    this.auraPhEl = document.getElementById('aura-card-ph');
    this.auraTitleEl = document.getElementById('aura-card-title');
    this.auraArtistEl = document.getElementById('aura-card-artist');
    this.auraStatusEl = document.getElementById('aura-card-status');
    this.auraRetryBtn = document.getElementById('aura-retry-btn');

    // Engines
    this.bg = new BackgroundEngine();
    this.edgeLight = new AmbientEdgeLightingEngine();
    this.sphereLyrics = new SphericalLyricsEngine();

    this.coverflow = new CoverFlowEngine({
      onSelectTrack: (queueIndex, videoId = '') => postNative({ action: 'playback', command: 'playQueueIndex', params: { index: queueIndex, videoId } }),
      onTogglePlay: () => postNative({ action: 'playback', command: 'togglePlayPause' })
    });

    this.queue = new QueueRenderer({
      onSelectIndex: (queueIndex, videoId = '') => {
        postNative({ action: 'playback', command: 'playQueueIndex', params: { index: queueIndex, videoId } });
      }
    });

    this.dock = new DockController({
      onCommand: (command, params = {}) => postNative({ action: 'playback', command, params }),
      onSetMode: (mode) => postNative({ action: 'setMode', mode }),
      onToggleLibrary: () => this.library.toggle(false),
      onToggleQueue: () => {
        const current = Boolean(this.snapshot?.preferences?.showQueue ?? true);
        postNative({ action: 'updatePref', patch: { showQueue: !current } });
      },
      onToggleFullscreen: () => postNative({ action: 'toggleFullscreen' }),
      onOpenCustomizer: () => this.customizer.toggle(),
      onToggleRemaining: () => {
        const current = Boolean(this.snapshot?.preferences?.showRemainingTime ?? false);
        postNative({ action: 'updatePref', patch: { showRemainingTime: !current } });
      }
    });

    this.visualizer = new VisualizerEngine({
      onEnableAudio: () => postNative({ action: 'updatePref', patch: { audioReactive: true } })
    });

    this.customizer = new CustomizerController({
      onPickBackground: (scope, key) => postNative({ action: 'pickBackground', scope, key }),
      onRemoveBackground: (id) => postNative({ action: 'removeBackground', id }),
      onUpdatePref: (patch) => postNative({ action: 'updatePref', patch }),
      onRevealExtension: () => postNative({ action: 'revealExtensionFolder' }),
      onTogglePreview: (enable) => postNative({ action: 'togglePreviewMode', enable }),
      onOpenYTMAccount: () => postNative({ action: 'openYTMSignIn' })
    });

    this.library = new LibraryController({
      onBrowse: (section, query, browseId) => postNative({ action: 'browseLibrary', section, query, browseId }),
      onPlayItem: (videoId, playlistId, title = '', artist = '', artworkUrl = '') =>
        postNative({ action: 'playLibraryItem', videoId, playlistId, title, artist, artworkUrl }),
      onOpenPlaylist: (browseId, playlistId) => postNative({ action: 'openLibraryPlaylist', browseId, playlistId }),
      onOpenSignIn: () => postNative({ action: 'openYTMSignIn' })
    });

    this._bindTopAndEmptyUI();
    this._bindKeyboard();
    this._bindIdleAndVisibility();
    this._startClock();
    this._startFrameLoop();

    // Native Swift -> JS entrypoints
    window.AURA_RECEIVE = (snap) => this.applySnapshot(snap);
    window.AURA_SPECTRUM = (spec) => this.applySpectrum(spec);
    window.AURA_LIBRARY = (data) => this.library.receiveLibraryData(data);
    window.AURA_OPEN_CUSTOMIZER = () => this.customizer.open();
    window.AURA_OPEN_LIBRARY = () => this.library.open(true);
    window.AURA_SET_ACTIVE = (active) => { this.isRenderActive = Boolean(active); };

    postNative({ action: 'ready' });
  }

  _bindTopAndEmptyUI() {
    document.getElementById('connection-pill').addEventListener('click', () => this.customizer.open());
    document.getElementById('bg-source-pill').addEventListener('click', () => this.customizer.open());
    document.getElementById('empty-library-btn').addEventListener('click', () => this.library.open(false));
    document.getElementById('empty-setup-btn').addEventListener('click', () => this.customizer.open());
    document.getElementById('preview-badge-btn').addEventListener('click', () => {
      postNative({ action: 'togglePreviewMode', enable: false });
    });
    this.auraRetryBtn.addEventListener('click', () => postNative({ action: 'retryLoad' }));
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.library.isOpen()) { this.library.close(); return; }
        if (this.customizer.isOpen()) { this.customizer.close(); return; }
        postNative({ action: 'exitFullscreen' });
        return;
      }

      if (e.metaKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.library.toggle(true);
        return;
      }

      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;

      if (e.key === '/') {
        e.preventDefault();
        this.library.open(true);
        return;
      }

      if (e.metaKey && e.key === ',') {
        e.preventDefault();
        this.customizer.toggle();
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        postNative({ action: 'playback', command: 'togglePlayPause' });
        return;
      }

      const mode = this.snapshot?.displayMode || 'cinematic';

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (mode === 'coverflow' && (this.snapshot?.queue?.length || 0) > 1) {
          this.coverflow.step(1);
        } else {
          postNative({ action: 'playback', command: 'next' });
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (mode === 'coverflow' && (this.snapshot?.queue?.length || 0) > 1) {
          this.coverflow.step(-1);
        } else {
          postNative({ action: 'playback', command: 'previous' });
        }
        return;
      }

      const modeMap = { '1': 'cinematic', '2': 'coverflow', '3': 'minimal', '4': 'visualizer', '5': 'ambient' };
      if (modeMap[e.key]) {
        postNative({ action: 'setMode', mode: modeMap[e.key] });
        return;
      }

      if (e.key.toLowerCase() === 'f') {
        postNative({ action: 'toggleFullscreen' });
      } else if (e.key.toLowerCase() === 'q') {
        const show = Boolean(this.snapshot?.preferences?.showQueue ?? true);
        postNative({ action: 'updatePref', patch: { showQueue: !show } });
      }
    });
  }

  _bindIdleAndVisibility() {
    const wake = () => {
      document.body.classList.remove('controls-idle');
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        if (!this.customizer.isOpen() && !this.library.isOpen()) {
          document.body.classList.add('controls-idle');
        }
      }, 3800);
    };
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake, { passive: true });
    document.addEventListener('visibilitychange', () => {
      this.isRenderActive = !document.hidden;
    });
    wake();
  }

  _startClock() {
    const timeEl = document.getElementById('clock-time');
    const dateEl = document.getElementById('clock-date');

    const updateClock = () => {
      const now = new Date();
      let h = now.getHours();
      if (!this.clock24h) h = h % 12 || 12;
      const hh = this.clock24h ? String(h).padStart(2, '0') : String(h);
      const mm = String(now.getMinutes()).padStart(2, '0');
      timeEl.textContent = `${hh}:${mm}`;
      dateEl.textContent = now.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric'
      }).toUpperCase();
    };

    updateClock();
    setInterval(updateClock, 1000);
  }

  applySnapshot(snapshot) {
    if (!snapshot) return;
    this.snapshot = snapshot;

    const mode = snapshot.displayMode || 'cinematic';
    document.body.dataset.mode = mode;

    const prefs = snapshot.preferences || {};
    this.clock24h = prefs.clockFormat24h !== false;
    this.batterySaver = Boolean(prefs.batterySaver);

    const conn = snapshot.connection || {};
    const pb = snapshot.playback || {};
    const track = pb.track || {};
    const loading = snapshot.loading || {};
    const hasTrack = Boolean(track.title);
    const hasQueue = Array.isArray(snapshot.queue) && snapshot.queue.length > 0;

    document.body.classList.toggle('is-connected', Boolean(conn.isConnected));
    document.body.classList.toggle('queue-hidden', !prefs.showQueue || (!hasQueue && !hasTrack));

    // Connection pill
    const connPill = document.getElementById('connection-pill');
    connPill.classList.toggle('hidden', Boolean(snapshot.isPreviewMode));
    const connDot = document.getElementById('conn-dot');
    const connLabel = document.getElementById('conn-label');
    connDot.className = 'conn-dot';
    if (conn.isConnected) connDot.classList.add('connected');
    else if (snapshot.isPreviewMode) connDot.classList.add('preview');
    connLabel.textContent = conn.statusText || 'YouTube Music';

    document.getElementById('preview-badge-btn').classList.toggle('hidden', !snapshot.isPreviewMode);

    // Clean empty / initializing state (never shows fake/unrelated tracks!)
    const emptyState = document.getElementById('empty-state');
    const showEmpty = !hasTrack && !loading.isLoading;
    emptyState.classList.toggle('hidden', !showEmpty);
    if (showEmpty) {
      document.getElementById('empty-title').textContent = conn.isInitializing
        ? 'Restoring YouTube Music…'
        : (conn.embeddedSignedIn ? 'YouTube Music Ready' : 'Sign In to YouTube Music');
      document.getElementById('empty-desc').textContent = conn.isInitializing
        ? 'Syncing your authenticated account and recently played tracks.'
        : (conn.embeddedSignedIn
            ? 'Open your Library (⌘K) to play Liked Songs, Playlists, or Search directly inside AURA.'
            : 'Sign in once inside AURA to play Liked Songs, Playlists, and fullscreen music videos.');
    }

    // Ambient mode mini badge
    const ambArt = document.getElementById('ambient-art');
    const artUrl = track.cachedArtworkUrl || track.artworkUrl || '';
    if (artUrl && ambArt.src !== artUrl) ambArt.src = artUrl;
    document.getElementById('ambient-title').textContent = track.title || 'AURA';
    document.getElementById('ambient-artist').textContent = track.artist || '';

    // Smooth playback time anchor (avoids micro-jumps on 1Hz snapshots while snapping immediately on seek/track change)
    const incomingTime = Number(pb.currentTime) || 0;
    const nowPerf = performance.now();
    const sameTrack = track.id && track.id === this.lastClockTrackId;
    this.lastClockTrackId = track.id || '';

    if (sameTrack && this.isPlaying && Boolean(pb.isPlaying) && !Boolean(pb.isBuffering)) {
      const predicted = this.baseTime + Math.max(0, Math.min(4.0, (nowPerf - this.baseTimestamp) / 1000));
      const drift = incomingTime - predicted;
      if (Math.abs(drift) > 0.45) {
        this.baseTime = incomingTime;
      } else {
        this.baseTime = predicted + drift * 0.25;
      }
    } else {
      this.baseTime = incomingTime;
    }
    this.baseTimestamp = nowPerf;
    this.isPlaying = Boolean(pb.isPlaying);
    this.isBuffering = Boolean(pb.isBuffering);
    this.duration = Number(track.duration) || 0;

    // Fan out to all visual engines
    this.bg.applyPalette(snapshot.palette);
    this.bg.applyPreferences(prefs);
    this.bg.setVideoBackgroundActive(Boolean(snapshot.videoBackgroundActive));
    this.bg.setBackground(snapshot.background);

    this.edgeLight.setPalette(snapshot.palette);
    this.edgeLight.setPreferences(prefs);

    this.sphereLyrics.setPalette(snapshot.palette);
    this.sphereLyrics.setPreferences(prefs);
    this.sphereLyrics.updateLyrics(snapshot.lyrics, this.duration);

    this.coverflow.setMode(mode);
    this.coverflow.setReducedMotion(prefs.reducedMotion);
    this.coverflow.updateData(snapshot.queue, track);

    this.queue.setPreferences(prefs);
    this.queue.render(snapshot.queue, track, this.isPlaying);

    this.dock.updateSnapshot(snapshot);
    this.visualizer.updateSnapshot(snapshot);
    this.customizer.updateSnapshot(snapshot);
    this.library.updateAuth(Boolean(conn.embeddedSignedIn));
  }

  // Controls smooth transition between Luminous Album Loading Card and Spherical Lyrics
  _syncCenterAuraCard(hasRenderedLyrics) {
    const snap = this.snapshot;
    if (!snap) return;

    const mode = snap.displayMode || 'cinematic';
    const inLyricStage = (mode === 'cinematic' || mode === 'minimal');
    const loading = snap.loading || {};
    const pb = snap.playback || {};
    const track = pb.track || {};

    const isActivelyLoading = Boolean(loading.isLoading || (pb.isBuffering && track.title));
    const showInstrumentalCard = !isActivelyLoading && Boolean(track.title) && !hasRenderedLyrics && !snap.videoBackgroundActive;
    const shouldShowCard = inLyricStage && (isActivelyLoading || showInstrumentalCard);

    this.auraCardEl.classList.toggle('hidden', !shouldShowCard);
    this.auraCardEl.classList.toggle('is-loading', isActivelyLoading);

    if (shouldShowCard) {
      const title = isActivelyLoading && loading.title ? loading.title : track.title;
      const artist = isActivelyLoading && loading.artist ? loading.artist : track.artist;
      const art = (isActivelyLoading && loading.artworkUrl) ? loading.artworkUrl : (track.cachedArtworkUrl || track.artworkUrl || '');

      if (art) {
        if (this.auraArtEl.src !== art) this.auraArtEl.src = art;
        this.auraArtEl.classList.remove('hidden');
        this.auraPhEl.classList.add('hidden');
      } else {
        this.auraArtEl.classList.add('hidden');
        this.auraPhEl.classList.remove('hidden');
      }

      this.auraTitleEl.textContent = title || '';
      this.auraArtistEl.textContent = artist || '';

      if (loading.errorMessage) {
        this.auraStatusEl.textContent = loading.errorMessage;
        this.auraRetryBtn.classList.remove('hidden');
      } else if (isActivelyLoading) {
        this.auraStatusEl.textContent = 'LOADING TRACK…';
        this.auraRetryBtn.classList.add('hidden');
      } else {
        const lyrStatus = snap.lyrics?.status;
        this.auraStatusEl.textContent = lyrStatus === 'loading' ? 'SYNCING LYRICS…' : '';
        this.auraRetryBtn.classList.add('hidden');
      }
    }
  }

  applySpectrum(spec) {
    const bass = spec.bass || 0;
    const mid = spec.mid || 0;
    this.visualizer.pushSpectrum(spec);
    this.edgeLight.setAudioEnergy(bass, mid);
    this.sphereLyrics.setAudioEnergy(bass, mid);
  }

  _startFrameLoop() {
    const loop = (now) => {
      requestAnimationFrame(loop);

      if (!this.isRenderActive) return;

      // Optional Battery Saver mode caps GPU shaders to 30 FPS on fanless MacBook Air
      if (this.batterySaver && (now - this.lastRenderAt) < 32) return;
      this.lastRenderAt = now;

      const mode = this.snapshot?.displayMode || 'cinematic';

      // 1. Background parallax & subtle fallback light motes
      this.bg.tick(now);

      // 2. Animated WebGL Ambient Edge Lighting
      this.edgeLight.render(now);

      // 3. Spatial 3D Perspective Playlist micro-parallax
      if (mode === 'cinematic') {
        this.queue.tick();
      }

      // 4. Smooth interpolated playback position (never advances while buffering or stale!)
      let displayTime = this.baseTime;
      if (this.isPlaying && !this.isBuffering && this.duration > 0) {
        const elapsed = Math.max(0, Math.min(4.0, (now - this.baseTimestamp) / 1000));
        displayTime = Math.min(this.duration, this.baseTime + elapsed);
      }
      this.dock.updateTime(displayTime, this.duration);

      // 5. Real-time WebGL Spherical Typography (Cinematic & Minimal modes)
      const showSphere = (mode === 'cinematic' || mode === 'minimal') && !this.snapshot?.loading?.isLoading;
      const renderedLyrics = this.sphereLyrics.render(displayTime, showSphere, this.isPlaying, now);
      this._syncCenterAuraCard(renderedLyrics);

      // 6. Dedicated 3D Cover Flow Mode (never overlaps spherical lyrics!)
      if (mode === 'coverflow') {
        this.coverflow.tick(now);
      }

      // 7. Real FFT Audio Visualizer Mode
      this.visualizer.render(mode === 'visualizer');
    };
    requestAnimationFrame(loop);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new AuraApp();
});
