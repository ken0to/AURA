// Cinematic Background Engine
// Supports: (1) Transparent passthrough for sharp fullscreen YouTube Music video,
// (2) High-res artist portrait / custom photo & looping video crossfades,
// (3) Animated album artwork fallback with cursor parallax and gentle floating light motes.

export class BackgroundEngine {
  constructor() {
    this.parallaxEl = document.getElementById('bg-parallax');
    this.imgA = document.getElementById('bg-img-a');
    this.imgB = document.getElementById('bg-img-b');
    this.videoEl = document.getElementById('bg-video');
    this.sourceText = document.getElementById('bg-source-text');
    this.particleCanvas = document.getElementById('bg-particles');
    this.particleCtx = this.particleCanvas ? this.particleCanvas.getContext('2d') : null;

    this.activeSlot = 'a';
    this.currentKey = '';
    this.targetParallaxX = 0;
    this.targetParallaxY = 0;
    this.currentParallaxX = 0;
    this.currentParallaxY = 0;
    this.parallaxEnabled = true;
    this.reducedMotion = false;
    this.batterySaver = false;
    this.videoBgActive = false;
    this.glowRgb = '56, 189, 248';

    this.motes = [];
    this._initParticles();
    this._resizeParticles();
    this._bindParallax();
    window.addEventListener('resize', () => this._resizeParticles());
  }

  _initParticles() {
    this.motes = [];
    for (let i = 0; i < 36; i++) {
      this.motes.push({
        x: Math.random(),
        y: Math.random(),
        vx: (Math.random() - 0.5) * 0.00018,
        vy: -0.00012 - Math.random() * 0.00024,
        r: 1.0 + Math.random() * 2.2,
        a: 0.14 + Math.random() * 0.34,
        phase: Math.random() * Math.PI * 2
      });
    }
  }

  _resizeParticles() {
    if (!this.particleCanvas) return;
    const w = Math.max(320, Math.round(window.innerWidth * 0.65));
    const h = Math.max(200, Math.round(window.innerHeight * 0.65));
    this.particleCanvas.width = w;
    this.particleCanvas.height = h;
  }

  _bindParallax() {
    window.addEventListener('pointermove', (e) => {
      if (!this.parallaxEnabled || this.reducedMotion) {
        this.targetParallaxX = 0;
        this.targetParallaxY = 0;
        return;
      }
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = (e.clientY / window.innerHeight) * 2 - 1;
      this.targetParallaxX = -nx * 16;
      this.targetParallaxY = -ny * 10;
    }, { passive: true });
  }

  applyPalette(palette) {
    if (!palette) return;
    const root = document.documentElement.style;
    root.setProperty('--palette-primary', palette.primary);
    root.setProperty('--palette-secondary', palette.secondary);
    root.setProperty('--palette-accent', palette.accent);
    root.setProperty('--palette-highlight', palette.highlight);
    root.setProperty('--palette-bg', palette.background);
    root.setProperty('--palette-glass-tint', palette.glassTint);
    root.setProperty('--palette-glow-rgb', palette.glowRgb);
    if (palette.glowRgb) this.glowRgb = palette.glowRgb;
  }

  applyPreferences(prefs) {
    if (!prefs) return;
    this.parallaxEnabled = Boolean(prefs.parallaxEnabled);
    this.reducedMotion = Boolean(prefs.reducedMotion);
    this.batterySaver = Boolean(prefs.batterySaver);
    document.documentElement.style.setProperty('--bg-dim', String(prefs.backgroundDim ?? 0.24));
    document.body.classList.toggle('reduced-motion', this.reducedMotion);
    document.body.classList.toggle('no-grain', !prefs.filmGrain || this.batterySaver);
  }

  setVideoBackgroundActive(active) {
    this.videoBgActive = Boolean(active);
    document.body.classList.toggle('video-bg-active', this.videoBgActive);
  }

  setBackground(asset) {
    if (!asset) return;
    const key = `${asset.kind}::${asset.url}`;
    if (this.sourceText) {
      this.sourceText.textContent = asset.sourceLabel || 'Ambient Atmosphere';
    }
    if (asset.kind === 'musicVideo') {
      this.currentKey = key;
      return;
    }
    if (key === this.currentKey) return;
    this.currentKey = key;

    if (asset.kind === 'customVideo' && asset.url) {
      this._showVideo(asset.url);
    } else if (asset.url) {
      this._showImage(asset.url, asset.kind);
    } else {
      this._clearMedia();
    }
  }

  _showVideo(url) {
    this.imgA.classList.remove('visible');
    this.imgB.classList.remove('visible');
    this.videoEl.className = 'bg-media bg-video is-custom-media';
    if (this.videoEl.src !== url) {
      this.videoEl.src = url;
      this.videoEl.load();
    }
    const p = this.videoEl.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
    requestAnimationFrame(() => this.videoEl.classList.add('visible'));
  }

  _showImage(url, kind) {
    this.videoEl.classList.remove('visible');
    setTimeout(() => {
      if (!this.videoEl.classList.contains('visible')) this.videoEl.pause();
    }, 1000);

    const incoming = this.activeSlot === 'a' ? this.imgB : this.imgA;
    const outgoing = this.activeSlot === 'a' ? this.imgA : this.imgB;
    const kindClass =
      kind === 'artistPhoto'
        ? 'is-artist-photo'
        : kind === 'customImage'
          ? 'is-custom-media'
          : 'is-artwork-fallback';

    const preload = new Image();
    preload.onload = () => {
      incoming.className = `bg-media bg-image ${kindClass}`;
      incoming.src = url;
      requestAnimationFrame(() => {
        incoming.classList.add('visible');
        outgoing.classList.remove('visible');
        this.activeSlot = this.activeSlot === 'a' ? 'b' : 'a';
      });
    };
    preload.src = url;
  }

  _clearMedia() {
    this.imgA.classList.remove('visible');
    this.imgB.classList.remove('visible');
    this.videoEl.classList.remove('visible');
    this.videoEl.pause();
  }

  tick(now) {
    if (this.videoBgActive) return;

    // Cursor parallax
    const ease = this.reducedMotion ? 0.14 : 0.06;
    this.currentParallaxX += (this.targetParallaxX - this.currentParallaxX) * ease;
    this.currentParallaxY += (this.targetParallaxY - this.currentParallaxY) * ease;
    if (Math.abs(this.currentParallaxX) > 0.02 || Math.abs(this.currentParallaxY) > 0.02) {
      this.parallaxEl.style.transform = `translate3d(${this.currentParallaxX.toFixed(2)}px, ${this.currentParallaxY.toFixed(2)}px, 0)`;
    }

    // Subtle floating light motes on non-video fallback
    if (!this.reducedMotion && !this.batterySaver && this.particleCtx) {
      const ctx = this.particleCtx;
      const w = this.particleCanvas.width;
      const h = this.particleCanvas.height;
      ctx.clearRect(0, 0, w, h);
      const t = now * 0.001;

      for (const m of this.motes) {
        m.x = (m.x + m.vx + 1) % 1;
        m.y = (m.y + m.vy + 1) % 1;
        const pulse = 0.65 + 0.35 * Math.sin(t * 1.1 + m.phase);
        ctx.fillStyle = `rgba(${this.glowRgb}, ${(m.a * pulse).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x * w, m.y * h, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
