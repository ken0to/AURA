// Compact Floating Liquid-Glass Playback Dock Controller

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export class DockController {
  constructor({ onCommand, onSetMode, onToggleLibrary, onToggleQueue, onToggleFullscreen, onOpenCustomizer, onToggleRemaining }) {
    this.onCommand = onCommand;
    this.onSetMode = onSetMode;
    this.onToggleLibrary = onToggleLibrary;
    this.onToggleQueue = onToggleQueue;
    this.onToggleFullscreen = onToggleFullscreen;
    this.onOpenCustomizer = onOpenCustomizer;
    this.onToggleRemaining = onToggleRemaining;

    this.artEl = document.getElementById('dock-art');
    this.artFallbackEl = document.getElementById('dock-art-fallback');
    this.titleEl = document.getElementById('dock-title');
    this.artistEl = document.getElementById('dock-artist');

    this.btnShuffle = document.getElementById('btn-shuffle');
    this.btnPrev = document.getElementById('btn-prev');
    this.btnPlay = document.getElementById('btn-play');
    this.iconPlay = document.getElementById('icon-play');
    this.iconPause = document.getElementById('icon-pause');
    this.btnNext = document.getElementById('btn-next');
    this.btnRepeat = document.getElementById('btn-repeat');
    this.repeatOneBadge = document.getElementById('repeat-one-badge');

    this.timeElapsedEl = document.getElementById('time-elapsed');
    this.timeRemainingEl = document.getElementById('time-remaining');
    this.progressTrack = document.getElementById('progress-track');
    this.progressFill = document.getElementById('progress-fill');
    this.progressThumb = document.getElementById('progress-thumb');

    this.btnMute = document.getElementById('btn-mute');
    this.iconVolOn = document.getElementById('icon-vol-on');
    this.iconVolOff = document.getElementById('icon-vol-off');
    this.volumeTrack = document.getElementById('volume-track');
    this.volumeFill = document.getElementById('volume-fill');
    this.volumeThumb = document.getElementById('volume-thumb');

    this.btnLibraryToggle = document.getElementById('btn-library-toggle');
    this.btnQueueToggle = document.getElementById('btn-queue-toggle');
    this.btnCoverFlowToggle = document.getElementById('btn-coverflow-toggle');
    this.btnModeMenu = document.getElementById('btn-mode-menu');
    this.btnCustomize = document.getElementById('btn-customize');
    this.btnFullscreen = document.getElementById('btn-fullscreen');
    this.iconFsEnter = document.getElementById('icon-fs-enter');
    this.iconFsExit = document.getElementById('icon-fs-exit');
    this.modePopover = document.getElementById('mode-popover');

    this.duration = 0;
    this.showRemaining = false;
    this.isScrubbing = false;
    this.scrubFraction = 0;
    this.isDraggingVol = false;
    this.currentMode = 'artist';

    this._bindEvents();
  }

  _bindEvents() {
    this.btnPlay.addEventListener('click', () => this.onCommand('togglePlayPause'));
    this.btnPrev.addEventListener('click', () => this.onCommand('previous'));
    this.btnNext.addEventListener('click', () => this.onCommand('next'));
    this.btnShuffle.addEventListener('click', () => this.onCommand('toggleShuffle'));
    this.btnRepeat.addEventListener('click', () => this.onCommand('cycleRepeat'));
    this.btnMute.addEventListener('click', () => this.onCommand('toggleMute'));

    this.timeRemainingEl.addEventListener('click', () => this.onToggleRemaining());

    this.btnLibraryToggle.addEventListener('click', () => this.onToggleLibrary && this.onToggleLibrary());
    this.btnQueueToggle.addEventListener('click', () => this.onToggleQueue());
    this.btnCoverFlowToggle.addEventListener('click', () => {
      this.onSetMode(this.currentMode === 'coverflow' ? 'cinematic' : 'coverflow');
    });
    this.btnCustomize.addEventListener('click', () => this.onOpenCustomizer());
    this.btnFullscreen.addEventListener('click', () => this.onToggleFullscreen());

    // Mode popover toggle
    this.btnModeMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      this.modePopover.classList.toggle('hidden');
    });

    this.modePopover.querySelectorAll('.mode-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.mode;
        this.modePopover.classList.add('hidden');
        this.onSetMode(m);
      });
    });

    document.addEventListener('click', (e) => {
      if (!this.modePopover.classList.contains('hidden') && !this.modePopover.contains(e.target) && e.target !== this.btnModeMenu) {
        this.modePopover.classList.add('hidden');
      }
    });

    // Interactive Progress Scrubbing
    const updateScrub = (clientX) => {
      const rect = this.progressTrack.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      this.scrubFraction = frac;
      this._renderProgressBar(frac * this.duration, this.duration);
      return frac;
    };

    this.progressTrack.addEventListener('pointerdown', (e) => {
      if (this.duration <= 0) return;
      this.isScrubbing = true;
      this.progressTrack.classList.add('dragging');
      this.progressTrack.setPointerCapture(e.pointerId);
      updateScrub(e.clientX);
    });

    this.progressTrack.addEventListener('pointermove', (e) => {
      if (!this.isScrubbing) return;
      updateScrub(e.clientX);
    });

    this.progressTrack.addEventListener('pointerup', (e) => {
      if (!this.isScrubbing) return;
      this.isScrubbing = false;
      this.progressTrack.classList.remove('dragging');
      const frac = updateScrub(e.clientX);
      this.onCommand('seek', { time: frac * this.duration });
    });

    // Interactive Volume Slider
    const updateVolume = (clientX, commit) => {
      const rect = this.volumeTrack.getBoundingClientRect();
      const v = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      this._renderVolume(v, v <= 0.005);
      if (commit) {
        this.onCommand('setVolume', { volume: v });
      }
    };

    this.volumeTrack.addEventListener('pointerdown', (e) => {
      this.isDraggingVol = true;
      this.volumeTrack.classList.add('dragging');
      this.volumeTrack.setPointerCapture(e.pointerId);
      updateVolume(e.clientX, true);
    });

    this.volumeTrack.addEventListener('pointermove', (e) => {
      if (!this.isDraggingVol) return;
      updateVolume(e.clientX, true);
    });

    this.volumeTrack.addEventListener('pointerup', (e) => {
      if (!this.isDraggingVol) return;
      this.isDraggingVol = false;
      this.volumeTrack.classList.remove('dragging');
      updateVolume(e.clientX, true);
    });
  }

  updateSnapshot(snapshot) {
    const pb = snapshot.playback || {};
    const track = pb.track || {};
    const prefs = snapshot.preferences || {};

    this.duration = Number(track.duration) || 0;
    this.showRemaining = Boolean(prefs.showRemainingTime);
    this.currentMode = snapshot.displayMode || 'artist';

    // Track info
    const artUrl = track.cachedArtworkUrl || track.artworkUrl || '';
    if (artUrl) {
      if (this.artEl.src !== artUrl) this.artEl.src = artUrl;
      this.artEl.classList.remove('hidden');
      this.artFallbackEl.classList.add('hidden');
    } else {
      this.artEl.classList.add('hidden');
      this.artFallbackEl.classList.remove('hidden');
    }

    this.titleEl.textContent = track.title || (snapshot.connection?.isConnected ? 'YouTube Music Idle' : 'Not Connected');
    this.artistEl.textContent = track.artist || (snapshot.connection?.isConnected ? 'Play a song in Chrome' : 'YouTube Music');

    // Play/pause
    this.iconPlay.classList.toggle('hidden', Boolean(pb.isPlaying));
    this.iconPause.classList.toggle('hidden', !pb.isPlaying);

    // Shuffle & Repeat
    const caps = pb.capabilities || {};
    this.btnShuffle.classList.toggle('active', Boolean(pb.shuffle));
    this.btnShuffle.classList.toggle('disabled-cap', caps.shuffle === false);

    this.btnRepeat.classList.toggle('active', pb.repeatMode === 'all' || pb.repeatMode === 'one');
    this.btnRepeat.classList.toggle('disabled-cap', caps.repeatControl === false);
    this.repeatOneBadge.classList.toggle('hidden', pb.repeatMode !== 'one');

    // Volume
    if (!this.isDraggingVol) {
      this._renderVolume(pb.isMuted ? 0 : (pb.volume ?? 0.85), Boolean(pb.isMuted));
    }

    // Mode & Utility states
    this.btnQueueToggle.classList.toggle('active', Boolean(prefs.showQueue) && this.currentMode === 'cinematic');
    this.btnCoverFlowToggle.classList.toggle('active', this.currentMode === 'coverflow');
    this.iconFsEnter.classList.toggle('hidden', Boolean(snapshot.isFullscreen));
    this.iconFsExit.classList.toggle('hidden', !snapshot.isFullscreen);

    this.modePopover.querySelectorAll('.mode-opt').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === this.currentMode);
    });
  }

  updateTime(currentTime, duration) {
    this.duration = duration || this.duration;
    if (this.isScrubbing) return;
    this._renderProgressBar(currentTime, this.duration);
  }

  _renderProgressBar(currentTime, duration) {
    const pct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
    this.progressFill.style.width = `${pct.toFixed(2)}%`;
    this.progressThumb.style.left = `${pct.toFixed(2)}%`;
    this.timeElapsedEl.textContent = formatTime(currentTime);

    if (this.showRemaining && duration > 0) {
      this.timeRemainingEl.textContent = `-${formatTime(Math.max(0, duration - currentTime))}`;
    } else {
      this.timeRemainingEl.textContent = formatTime(duration);
    }
  }

  _renderVolume(vol, isMuted) {
    const pct = Math.max(0, Math.min(100, (isMuted ? 0 : vol) * 100));
    this.volumeFill.style.width = `${pct.toFixed(1)}%`;
    this.volumeThumb.style.left = `${pct.toFixed(1)}%`;
    this.iconVolOn.classList.toggle('hidden', isMuted || vol <= 0.005);
    this.iconVolOff.classList.toggle('hidden', !(isMuted || vol <= 0.005));
  }
}
