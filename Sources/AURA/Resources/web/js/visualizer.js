// Real Audio-Reactive Visualizer Engine
// Renders orbital spectrum ribbons and ambient particles driven strictly by live AVAudioEngine
// FFT spectrum data. When audio capture is inactive, stays calm and honest (no fake beat noise).

export class VisualizerEngine {
  constructor({ onEnableAudio }) {
    this.canvas = document.getElementById('visualizer-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.artEl = document.getElementById('viz-art');
    this.titleEl = document.getElementById('viz-title');
    this.artistEl = document.getElementById('viz-artist');
    this.dotEl = document.getElementById('viz-audio-dot');
    this.textEl = document.getElementById('viz-audio-text');
    this.enableBtn = document.getElementById('viz-enable-audio-btn');

    this.bands = new Float32Array(32);
    this.displayBands = new Float32Array(32);
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.audioActive = false;
    this.glowRgb = '175, 148, 250';
    this.particles = [];
    this.phase = 0;

    this._initParticles();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this.enableBtn.addEventListener('click', () => onEnableAudio());
  }

  _initParticles() {
    this.particles = [];
    for (let i = 0; i < 64; i++) {
      this.particles.push({
        angle: Math.random() * Math.PI * 2,
        radius: 130 + Math.random() * 280,
        speed: (0.002 + Math.random() * 0.006) * (Math.random() > 0.5 ? 1 : -1),
        size: 1.2 + Math.random() * 2.4,
        alpha: 0.2 + Math.random() * 0.5
      });
    }
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * dpr);
    this.canvas.height = Math.floor(window.innerHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  updateSnapshot(snapshot) {
    const track = snapshot.playback?.track || {};
    const art = track.cachedArtworkUrl || track.artworkUrl || '';
    if (art && this.artEl.src !== art) this.artEl.src = art;
    this.titleEl.textContent = track.title || 'AURA Visualizer';
    this.artistEl.textContent = track.artist || '';

    if (snapshot.palette?.glowRgb) {
      this.glowRgb = snapshot.palette.glowRgb;
    }

    const audio = snapshot.audio || { status: 'inactive', statusDetail: 'Audio capture inactive' };
    this.audioActive = audio.status === 'active';
    this.dotEl.classList.toggle('connected', this.audioActive);
    this.textEl.textContent = this.audioActive ? audio.statusDetail : audio.statusDetail;
    this.enableBtn.classList.toggle('hidden', this.audioActive);
  }

  pushSpectrum(payload) {
    if (!payload || !Array.isArray(payload.bands)) return;
    for (let i = 0; i < 32; i++) {
      this.bands[i] = Number(payload.bands[i]) || 0;
    }
    this.bass = Number(payload.bass) || 0;
    this.mid = Number(payload.mid) || 0;
    this.treble = Number(payload.treble) || 0;
  }

  render(isVisible) {
    if (!isVisible) return;

    const w = window.innerWidth;
    const h = window.innerHeight;
    let cx = w / 2;
    let cy = h / 2 - 80;
    const artRect = this.artEl.getBoundingClientRect();
    if (artRect.width > 0 && artRect.height > 0) {
      cx = artRect.left + artRect.width / 2;
      cy = artRect.top + artRect.height / 2;
    }
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);
    this.phase += 0.012;

    // Smoothly decay or approach live FFT bands (zero fake random spikes when inactive)
    for (let i = 0; i < 32; i++) {
      const target = this.audioActive ? this.bands[i] : 0;
      this.displayBands[i] += (target - this.displayBands[i]) * 0.25;
    }

    const baseRadius = 114 + (this.audioActive ? this.bass * 34 : Math.sin(this.phase) * 3);

    // 1. Soft atmospheric halo behind center artwork
    const grad = ctx.createRadialGradient(cx, cy, baseRadius * 0.6, cx, cy, baseRadius * 2.8);
    grad.addColorStop(0, `rgba(${this.glowRgb}, ${0.14 + (this.audioActive ? this.bass * 0.34 : 0.04)})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 2.8, 0, Math.PI * 2);
    ctx.fill();

    // 2. Radial mirrored live FFT spectrum ring (64 crisp luminous bars)
    const barCount = 64;
    ctx.save();
    ctx.translate(cx, cy);
    for (let i = 0; i < barCount; i++) {
      const bandIdx = i < 32 ? i : 63 - i;
      const val = this.displayBands[bandIdx];
      const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
      const barLen = this.audioActive ? (6 + val * 124) : 4;

      const x0 = Math.cos(angle) * (baseRadius + 10);
      const y0 = Math.sin(angle) * (baseRadius + 10);
      const x1 = Math.cos(angle) * (baseRadius + 10 + barLen);
      const y1 = Math.sin(angle) * (baseRadius + 10 + barLen);

      ctx.strokeStyle = `rgba(255, 255, 255, ${0.18 + val * 0.78})`;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.restore();

    // 3. Horizon liquid ribbon wave at bottom behind dock (strictly live spectrum when active)
    if (this.audioActive) {
      ctx.save();
      ctx.beginPath();
      const waveY = h - 148;
      ctx.moveTo(0, waveY);
      for (let x = 0; x <= w; x += 24) {
        const norm = x / w;
        const bIdx = Math.min(31, Math.floor(norm * 32));
        const amp = this.displayBands[bIdx] * 68;
        const y = waveY - Math.sin(norm * Math.PI) * amp;
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(${this.glowRgb}, 0.58)`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Orbital ambient light particles accelerated by real mid/treble energy
    const speedBoost = this.audioActive ? (1 + this.mid * 4.5) : 0.45;
    for (const p of this.particles) {
      p.angle += p.speed * speedBoost;
      const r = p.radius + (this.audioActive ? this.treble * 46 : 0);
      const px = cx + Math.cos(p.angle) * r;
      const py = cy + Math.sin(p.angle) * r * 0.62;
      ctx.fillStyle = `rgba(255, 255, 255, ${p.alpha * (this.audioActive ? 0.6 + this.bass * 0.4 : 0.35)})`;
      ctx.beginPath();
      ctx.arc(px, py, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
