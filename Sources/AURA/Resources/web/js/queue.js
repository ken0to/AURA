// Spatial 3D Perspective Playlist Renderer
// Tilted 3D floating playlist with cursor micro-parallax, inertial scrolling,
// depth-based row opacity falloff, and dynamic artwork-tinted luminous active selection.

export class QueueRenderer {
  constructor({ onSelectIndex }) {
    this.panelEl = document.getElementById('queue-panel');
    this.listEl = document.getElementById('queue-list');
    this.scrollEl = document.getElementById('queue-scroll');
    this.countEl = document.getElementById('queue-count');
    this.onSelectIndex = onSelectIndex;
    this.lastSignature = '';

    this.parallaxEnabled = true;
    this.reducedMotion = false;
    this.targetRotY = 22;
    this.targetRotX = 1.5;
    this.curRotY = 22;
    this.curRotX = 1.5;

    this._bindSpatialInteractions();
  }

  setPreferences(prefs) {
    if (!prefs) return;
    this.parallaxEnabled = Boolean(prefs.parallaxEnabled);
    this.reducedMotion = Boolean(prefs.reducedMotion);
  }

  _bindSpatialInteractions() {
    window.addEventListener('pointermove', (e) => {
      if (!this.parallaxEnabled || this.reducedMotion) {
        this.targetRotY = 16;
        this.targetRotX = 1.2;
        return;
      }
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      // Subtle spatial perspective response (never aggressive)
      this.targetRotY = 22 - nx * 3.6;
      this.targetRotX = 1.5 - ny * 2.2;
    }, { passive: true });

    this.scrollEl.addEventListener('scroll', () => this._updateRowDepth(), { passive: true });
  }

  tick() {
    if (!this.panelEl || this.reducedMotion) return;
    this.curRotY += (this.targetRotY - this.curRotY) * 0.07;
    this.curRotX += (this.targetRotX - this.curRotX) * 0.07;
    this.panelEl.style.transform = `rotateY(${this.curRotY.toFixed(2)}deg) rotateX(${this.curRotX.toFixed(2)}deg)`;
  }

  _updateRowDepth() {
    const sc = this.scrollEl;
    if (!sc) return;
    const center = sc.scrollTop + sc.clientHeight / 2;
    const half = Math.max(1, sc.clientHeight / 2);
    const rows = this.listEl.children;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.classList.contains('active')) {
        row.style.opacity = '1';
        continue;
      }
      const rowCenter = row.offsetTop + row.offsetHeight / 2;
      const dist = Math.min(1, Math.abs(rowCenter - center) / half);
      const opacity = Math.max(0.42, 0.94 - dist * 0.44);
      row.style.opacity = opacity.toFixed(2);
    }
  }

  render(queue, currentTrack, isPlaying) {
    const items = Array.isArray(queue) && queue.length > 0
      ? queue
      : (currentTrack && currentTrack.title
          ? [{
              index: 0,
              title: currentTrack.title,
              artist: currentTrack.artist,
              videoId: currentTrack.videoId || '',
              artworkUrl: currentTrack.cachedArtworkUrl || currentTrack.artworkUrl || '',
              isActive: true
            }]
          : []);

    this.countEl.textContent = items.length > 0 ? `${items.length} tracks` : '';

    const sig = items.map((q) => `${q.index}:${q.title}:${q.isActive}:${q.artworkUrl}`).join('|') + `::${isPlaying}`;
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    this.listEl.innerHTML = '';
    let activeRowEl = null;

    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = `queue-row${item.isActive ? ' active' : ''}`;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'queue-thumb-wrap';
      if (item.artworkUrl) {
        const img = document.createElement('img');
        img.className = 'queue-thumb';
        img.src = item.artworkUrl;
        img.alt = '';
        img.loading = 'lazy';
        thumbWrap.appendChild(img);
      }

      const meta = document.createElement('div');
      meta.className = 'queue-row-meta';

      const title = document.createElement('div');
      title.className = 'queue-row-title';
      title.textContent = item.title;

      const artist = document.createElement('div');
      artist.className = 'queue-row-artist';
      artist.textContent = item.artist || 'YouTube Music';

      meta.appendChild(title);
      meta.appendChild(artist);

      row.appendChild(thumbWrap);
      row.appendChild(meta);

      if (item.isActive) {
        const eq = document.createElement('div');
        eq.className = `eq-bars${isPlaying ? ' playing' : ''}`;
        eq.innerHTML = '<span></span><span></span><span></span>';
        row.appendChild(eq);
        activeRowEl = row;
      }

      row.addEventListener('click', () => {
        this.onSelectIndex(item.index, item.videoId || '');
      });

      this.listEl.appendChild(row);
    });

    if (activeRowEl) {
      requestAnimationFrame(() => {
        activeRowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        this._updateRowDepth();
      });
    } else {
      requestAnimationFrame(() => this._updateRowDepth());
    }
  }
}
