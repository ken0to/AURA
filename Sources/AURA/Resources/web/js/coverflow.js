// True Interactive 3D Cover Flow Engine
// Critically-damped spring physics, overlapping 3D perspective geometry, trackpad swipe,
// mouse wheel, pointer drag inertia, clickable side cards, keyboard navigation, and reflections.

export class CoverFlowEngine {
  constructor({ onSelectTrack, onTogglePlay }) {
    this.stageEl = document.getElementById('coverflow-stage');
    this.trackEl = document.getElementById('coverflow-track');
    this.dotsEl = document.getElementById('coverflow-dots');

    this.onSelectTrack = onSelectTrack;
    this.onTogglePlay = onTogglePlay;

    this.items = [];
    this.cardElements = [];
    this.itemsSignature = '';
    this.lastTrackKey = '';

    // Continuous spring state
    this.currentPos = 0;
    this.targetPos = 0;
    this.velocity = 0;
    this.activeQueueIndex = 0;

    // Interaction state
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartPos = 0;
    this.dragMoved = false;
    this.wheelAccumulator = 0;
    this.wheelSnapTimer = null;
    this.lastFrameTime = performance.now();
    this.isCoverFlowMode = false;
    this.reducedMotion = false;

    this._bindInteractions();
  }

  setMode(mode) {
    this.isCoverFlowMode = mode === 'coverflow';
    this._layoutCards(true);
  }

  setReducedMotion(reduced) {
    this.reducedMotion = Boolean(reduced);
  }

  updateData(queue, currentTrack) {
    // Build carousel items from queue when available, otherwise single current track
    let nextItems = [];
    if (Array.isArray(queue) && queue.length > 0) {
      nextItems = queue.map((q) => ({
        queueIndex: q.index,
        title: q.title,
        artist: q.artist,
        videoId: q.videoId || '',
        artworkUrl: q.artworkUrl || (q.isActive ? (currentTrack.cachedArtworkUrl || currentTrack.artworkUrl) : ''),
        isActive: Boolean(q.isActive)
      }));
    } else if (currentTrack && currentTrack.title) {
      nextItems = [{
        queueIndex: 0,
        title: currentTrack.title,
        artist: currentTrack.artist,
        videoId: currentTrack.videoId || '',
        artworkUrl: currentTrack.cachedArtworkUrl || currentTrack.artworkUrl || '',
        isActive: true
      }];
    }

    // Resolve the true active card matching currentTrack first (never stuck on a stale earlier queue entry)
    let activeIdx = -1;
    if (currentTrack && currentTrack.videoId) {
      activeIdx = nextItems.findIndex((i) => i.videoId && i.videoId === currentTrack.videoId);
    }
    if (activeIdx < 0 && currentTrack && currentTrack.title) {
      const targetTitle = currentTrack.title.trim().toLowerCase();
      // Prefer exact active + title match
      activeIdx = nextItems.findIndex((i) => i.isActive && i.title.trim().toLowerCase() === targetTitle);
      if (activeIdx < 0) {
        activeIdx = nextItems.findIndex((i) => i.title.trim().toLowerCase() === targetTitle);
      }
    }
    if (activeIdx < 0) {
      for (let i = nextItems.length - 1; i >= 0; i--) {
        if (nextItems[i].isActive) { activeIdx = i; break; }
      }
    }

    // Ironclad guarantee: if the currently playing track isn't in the queue list at all,
    // ensure it is ALWAYS the active center card instead of showing a stale song!
    if (activeIdx < 0 && currentTrack && currentTrack.title) {
      nextItems = [{
        queueIndex: -1,
        title: currentTrack.title,
        artist: currentTrack.artist,
        videoId: currentTrack.videoId || '',
        artworkUrl: currentTrack.cachedArtworkUrl || currentTrack.artworkUrl || '',
        isActive: true
      }];
      activeIdx = 0;
    }

    const trackKey = currentTrack ? `${currentTrack.videoId || ''}::${currentTrack.title || ''}` : '';
    const trackChanged = Boolean(trackKey && trackKey !== this.lastTrackKey);
    if (trackKey) this.lastTrackKey = trackKey;

    const sig = nextItems.map((i) => `${i.queueIndex}:${i.title}:${i.artworkUrl}`).join('|');

    if (sig !== this.itemsSignature) {
      const wasEmpty = this.items.length === 0;
      this.items = nextItems;
      this.itemsSignature = sig;
      this._rebuildDOM();
      if (activeIdx >= 0) {
        this.activeQueueIndex = activeIdx;
        this.targetPos = activeIdx;
        if (wasEmpty) {
          this.currentPos = activeIdx;
        }
      } else {
        this.targetPos = Math.max(0, Math.min(this.targetPos, Math.max(0, this.items.length - 1)));
      }
      this._syncDots();
      this._layoutCards(true);
    } else if (activeIdx >= 0 && (activeIdx !== this.activeQueueIndex || trackChanged)) {
      this.activeQueueIndex = activeIdx;
      if (!this.isDragging) {
        this.targetPos = activeIdx;
      }
      this._syncDots();
    }
  }

  step(delta) {
    if (this.items.length <= 1) return;
    const next = Math.max(0, Math.min(this.items.length - 1, Math.round(this.targetPos) + delta));
    if (next !== Math.round(this.targetPos)) {
      this.targetPos = next;
      this._syncDots();
      const item = this.items[next];
      if (item) this.onSelectTrack(item.queueIndex, item.videoId || '');
    }
  }

  focusIndex(idx, triggerPlayback = false) {
    if (!this.items.length) return;
    const clamped = Math.max(0, Math.min(this.items.length - 1, idx));
    this.targetPos = clamped;
    this._syncDots();
    if (triggerPlayback) {
      const item = this.items[clamped];
      if (item) this.onSelectTrack(item.queueIndex, item.videoId || '');
    }
  }

  _rebuildDOM() {
    this.trackEl.innerHTML = '';
    this.cardElements = [];

    this.items.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'cf-card';
      card.dataset.idx = String(idx);

      const artBox = document.createElement('div');
      artBox.className = 'cf-art-box';

      if (item.artworkUrl) {
        const img = document.createElement('img');
        img.className = 'cf-art';
        img.src = item.artworkUrl;
        img.alt = item.title;
        img.loading = 'eager';
        img.decoding = 'async';
        artBox.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'cf-art-placeholder';
        ph.textContent = '♪';
        artBox.appendChild(ph);
      }

      const meta = document.createElement('div');
      meta.className = 'cf-meta';

      const titleEl = document.createElement('div');
      titleEl.className = 'cf-title';
      titleEl.textContent = item.title;

      const artistEl = document.createElement('div');
      artistEl.className = 'cf-artist';
      artistEl.textContent = item.artist || 'YouTube Music';

      meta.appendChild(titleEl);
      meta.appendChild(artistEl);
      card.appendChild(artBox);
      card.appendChild(meta);

      // Glossy mirrored reflection beneath card
      if (item.artworkUrl) {
        const refl = document.createElement('div');
        refl.className = 'cf-reflection';
        const rImg = document.createElement('img');
        rImg.src = item.artworkUrl;
        rImg.alt = '';
        refl.appendChild(rImg);
        card.appendChild(refl);
      }

      card.addEventListener('click', (e) => {
        if (this.dragMoved) return;
        e.stopPropagation();
        const nearest = Math.round(this.targetPos);
        if (idx === nearest) {
          this.onTogglePlay();
        } else {
          this.focusIndex(idx, true);
        }
      });

      this.trackEl.appendChild(card);
      this.cardElements.push(card);
    });

    // Build pagination dots
    this.dotsEl.innerHTML = '';
    const dotCount = Math.min(this.items.length, 14);
    for (let i = 0; i < dotCount; i++) {
      const dot = document.createElement('div');
      dot.className = 'cf-dot';
      dot.addEventListener('click', () => this.focusIndex(i, true));
      this.dotsEl.appendChild(dot);
    }
    this._syncDots();
  }

  _syncDots() {
    const active = Math.round(this.targetPos);
    const dots = this.dotsEl.children;
    for (let i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('active', i === active);
    }
  }

  _bindInteractions() {
    // 1. Trackpad two-finger swipe & mouse wheel scrolling
    this.stageEl.addEventListener('wheel', (e) => {
      if (this.items.length <= 1) return;
      e.preventDefault();

      // Prefer horizontal trackpad swipe, fallback to vertical wheel
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.targetPos = Math.max(
        -0.35,
        Math.min(this.items.length - 0.65, this.targetPos + delta * 0.0042)
      );

      clearTimeout(this.wheelSnapTimer);
      this.wheelSnapTimer = setTimeout(() => {
        const snapped = Math.max(0, Math.min(this.items.length - 1, Math.round(this.targetPos)));
        this.targetPos = snapped;
        this._syncDots();
        const item = this.items[snapped];
        if (item && snapped !== this.activeQueueIndex) {
          this.activeQueueIndex = snapped;
          this.onSelectTrack(item.queueIndex, item.videoId || '');
        }
      }, 140);
    }, { passive: false });

    // 2. Pointer drag with smooth tactile tracking
    this.stageEl.addEventListener('pointerdown', (e) => {
      if (this.items.length <= 1) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartPos = this.currentPos;
      this.velocity = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.dragStartX;
      if (Math.abs(dx) > 6) this.dragMoved = true;
      const sensitivity = this.isCoverFlowMode ? 240 : 195;
      this.targetPos = Math.max(
        -0.35,
        Math.min(this.items.length - 0.65, this.dragStartPos - dx / sensitivity)
      );
    }, { passive: true });

    window.addEventListener('pointerup', () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      const snapped = Math.max(0, Math.min(this.items.length - 1, Math.round(this.targetPos)));
      this.targetPos = snapped;
      this._syncDots();
      if (this.dragMoved) {
        const item = this.items[snapped];
        if (item && snapped !== this.activeQueueIndex) {
          this.activeQueueIndex = snapped;
          this.onSelectTrack(item.queueIndex, item.videoId || '');
        }
        setTimeout(() => { this.dragMoved = false; }, 50);
      }
    });
  }

  tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    if (this.reducedMotion) {
      this.currentPos += (this.targetPos - this.currentPos) * 0.35;
      this.velocity = 0;
    } else {
      // Critically-damped spring physics
      const stiffness = this.isDragging ? 320 : 165;
      const damping = this.isDragging ? 34 : 23;
      const force = (this.targetPos - this.currentPos) * stiffness;
      this.velocity = (this.velocity + force * dt) * Math.exp(-damping * dt);
      this.currentPos += this.velocity * dt;

      if (Math.abs(this.targetPos - this.currentPos) < 0.0006 && Math.abs(this.velocity) < 0.001) {
        this.currentPos = this.targetPos;
        this.velocity = 0;
      }
    }

    this._layoutCards(false);
  }

  _layoutCards(forceAll) {
    const count = this.cardElements.length;
    if (count === 0) return;

    const vw = window.innerWidth;
    const scaleFactor = this.isCoverFlowMode
      ? Math.max(0.95, Math.min(1.28, vw / 1380))
      : Math.max(0.76, Math.min(1.12, vw / 1440));

    // Proportional Cover Flow spacing tuned for 5–7 rich overlapping glass cards
    const step1X = (this.isCoverFlowMode ? 236 : 182) * scaleFactor;
    const outerStepX = (this.isCoverFlowMode ? 138 : 112) * scaleFactor;
    const maxVisibleDist = 3.35;

    for (let i = 0; i < count; i++) {
      const card = this.cardElements[i];
      const d = i - this.currentPos;
      const absD = Math.abs(d);

      if (absD > maxVisibleDist) {
        if (forceAll || card.style.display !== 'none') {
          card.style.display = 'none';
        }
        continue;
      }

      card.style.display = 'block';
      const sign = d < 0 ? -1 : 1;

      // Smooth overlapping horizontal fan: center card stands proud, neighbors tuck naturally behind
      const firstSpan = Math.min(absD, 1.0);
      const outerSpan = Math.max(0, absD - 1.0);
      const tx = sign * (firstSpan * step1X + outerSpan * outerStepX);

      // Inward Cover Flow Y-rotation (smooth tanh easing so cards rotate organically through center)
      const maxAngle = this.isCoverFlowMode ? 52 : 48;
      const rotY = -Math.tanh(d * 0.96) * maxAngle;

      // Progressive depth scaling (replaces Z-buffer quirks with crisp, deterministic WebKit perspective)
      const scale = Math.max(0.56, 1.04 - Math.min(absD, 1.0) * 0.19 - outerSpan * 0.13);

      // Subtle vertical arc lift on center card
      const ty = -Math.max(0, 1.0 - absD) * 8 + outerSpan * 3;

      // Atmospheric depth dimming & opacity falloff
      const opacity = absD > 2.5 ? Math.max(0, 1 - (absD - 2.5) / 0.9) : Math.max(0.52, 1 - absD * 0.14);
      const brightness = Math.max(0.54, 1.0 - absD * 0.155);
      const zIndex = Math.round(100 - absD * 22);
      const persp = this.isCoverFlowMode ? 1280 : 1080;

      card.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0px) perspective(${persp}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      card.style.opacity = opacity.toFixed(3);
      card.style.filter = `brightness(${brightness.toFixed(3)})`;
      card.style.zIndex = String(zIndex);
      card.classList.toggle('is-center', absD < 0.35);
    }
  }
}
