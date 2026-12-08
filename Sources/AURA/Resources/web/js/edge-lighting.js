// Real-Time WebGL Animated Ambient Edge Lighting Shader
// Renders organic, flowing diffused sapphire-blue & cyan light energy (blended smoothly with
// album artwork accent colors) along the top, bottom, and subtle side screen edges.

const EDGE_VERT = `
  attribute vec2 aPos;
  varying vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

const EDGE_FRAG = `
  precision mediump float;
  varying vec2 vUv;

  uniform float uTime;
  uniform float uIntensity;
  uniform float uAudioBass;
  uniform float uAudioMid;
  uniform vec3 uPrimaryCol;
  uniform vec3 uSecondaryCol;
  uniform vec3 uAccentCol;

  // Lightweight smooth procedural 2D value noise + 2-octave fBM (fast on Apple Silicon M4)
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    v += 0.62 * noise(p);
    v += 0.38 * noise(p * 2.13 + vec2(4.2, 1.9));
    return v;
  }

  void main() {
    vec2 uv = vUv;
    float t = uTime;

    // Flowing organic waves along upper & lower perimeter
    float topWave = fbm(vec2(uv.x * 2.6 + t * 0.22, t * 0.15));
    float botWave = fbm(vec2(uv.x * 2.4 - t * 0.19 + 3.1, t * 0.14 + 1.7));
    float sideWave = fbm(vec2(uv.y * 2.2 + t * 0.16, t * 0.12 + 6.4));

    float breathe = 0.92 + 0.08 * sin(t * 0.78) + uAudioBass * 0.36;

    // Sleek, thin perimeter band — hugs the screen border tightly so the video stays crisp
    float topReach = (0.042 + 0.024 * topWave + uAudioBass * 0.022) * breathe;
    float botReach = (0.046 + 0.026 * botWave + uAudioBass * 0.024) * breathe;
    float sideReach = (0.022 + 0.015 * sideWave + uAudioMid * 0.014) * breathe;

    float dTop = 1.0 - uv.y;
    float dBot = uv.y;
    float dLeft = uv.x;
    float dRight = 1.0 - uv.x;

    // Tight exponential falloff + bright luminous rim core along the very outer edge
    float gTop = exp(-dTop / max(0.005, topReach * 0.34)) * (0.75 + 0.55 * topWave);
    float gBot = exp(-dBot / max(0.005, botReach * 0.36)) * (0.78 + 0.58 * botWave);
    float gLeft = exp(-dLeft / max(0.004, sideReach * 0.34)) * (0.55 + 0.45 * sideWave);
    float gRight = exp(-dRight / max(0.004, sideReach * 0.34)) * (0.55 + 0.45 * (1.0 - sideWave));

    float minD = min(min(dTop, dBot), min(dLeft, dRight));
    float rimCore = exp(-minD / 0.0055) * 0.92;

    float totalGlow = clamp(gTop + gBot + (gLeft + gRight) * 0.75, 0.0, 1.45);

    // Organic spatial gradient across chosen edge color & bright highlight
    float colorMix1 = smoothstep(0.15, 0.85, fbm(vec2(uv.x * 2.0 - t * 0.16, uv.y * 1.5 + t * 0.12)));
    float colorMix2 = smoothstep(0.25, 0.80, sin(uv.x * 3.14159 + t * 0.36) * 0.5 + 0.5);

    vec3 col = mix(uPrimaryCol, uSecondaryCol, colorMix1);
    col = mix(col, uAccentCol, colorMix2 * 0.28);

    // Brighter, cleaner luminous edge glow
    float intensity = uIntensity * (0.95 + uAudioBass * 0.55);
    vec3 coreCol = mix(col, vec3(1.0), 0.38);
    vec3 finalRgb = (col * totalGlow + coreCol * rimCore) * intensity * 1.25;
    float alpha = clamp((totalGlow * 0.78 + rimCore * 0.92) * intensity, 0.0, 0.98);

    gl_FragColor = vec4(finalRgb, alpha);
  }
`;

export class AmbientEdgeLightingEngine {
  constructor() {
    this.canvas = document.getElementById('edge-lighting-canvas');
    this.gl = null;
    this.program = null;
    this.uniforms = {};

    this.enabled = true;
    this.intensity = 0.78;
    this.colorMode = 'auto'; // 'auto' (follows album palette) or '#rrggbb'
    this.reducedMotion = false;
    this.batterySaver = false;

    this.primaryCol = [0.22, 0.74, 0.97];
    this.secondaryCol = [0.45, 0.86, 1.0];
    this.targetPrimary = [0.22, 0.74, 0.97];
    this.targetSecondary = [0.45, 0.86, 1.0];
    this.targetAccent = [0.22, 0.74, 0.97];
    this.currentAccent = [0.22, 0.74, 0.97];

    this.audioBass = 0;
    this.audioMid = 0;
    this.time = 0;
    this.lastFrameAt = performance.now();

    this._initWebGL();
    window.addEventListener('resize', () => this._resize());
    this._resize();
  }

  _initWebGL() {
    if (!this.canvas) return;
    const gl = this.canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      powerPreference: 'low-power'
    });
    if (!gl) return;
    this.gl = gl;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('[AURA] Edge lighting shader error:', gl.getShaderInfoLog(sh));
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, EDGE_VERT);
    const fs = compile(gl.FRAGMENT_SHADER, EDGE_FRAG);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    this.program = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    ['uTime', 'uIntensity', 'uAudioBass', 'uAudioMid', 'uPrimaryCol', 'uSecondaryCol', 'uAccentCol']
      .forEach((n) => { this.uniforms[n] = gl.getUniformLocation(prog, n); });
  }

  _resize() {
    if (!this.canvas || !this.gl) return;
    // Half-resolution internal canvas is ultra-efficient on fanless M4 Air and looks naturally diffused!
    const scale = this.batterySaver ? 0.3 : 0.45;
    const w = Math.max(240, Math.round(window.innerWidth * scale));
    const h = Math.max(150, Math.round(window.innerHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
  }

  _parseHexColor(hex) {
    if (typeof hex !== 'string') return null;
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  _applyColorTargets() {
    if (this.colorMode === 'auto') {
      const a = this.targetAccent;
      this.targetPrimary = [
        Math.min(1, a[0] * 1.08 + 0.04),
        Math.min(1, a[1] * 1.08 + 0.04),
        Math.min(1, a[2] * 1.08 + 0.04)
      ];
      this.targetSecondary = [
        Math.min(1, a[0] * 0.85 + 0.25),
        Math.min(1, a[1] * 0.85 + 0.25),
        Math.min(1, a[2] * 0.85 + 0.25)
      ];
    } else {
      const rgb = this._parseHexColor(this.colorMode);
      if (rgb) {
        this.targetPrimary = rgb;
        this.targetSecondary = [
          Math.min(1, rgb[0] * 0.78 + 0.28),
          Math.min(1, rgb[1] * 0.78 + 0.28),
          Math.min(1, rgb[2] * 0.78 + 0.28)
        ];
      }
    }
  }

  setPreferences(prefs) {
    if (!prefs) return;
    this.enabled = Boolean(prefs.edgeLighting);
    this.intensity = typeof prefs.edgeLightingIntensity === 'number' ? prefs.edgeLightingIntensity : 0.78;
    this.colorMode = typeof prefs.edgeLightingColor === 'string' && prefs.edgeLightingColor ? prefs.edgeLightingColor : 'auto';
    this.reducedMotion = Boolean(prefs.reducedMotion);
    this.batterySaver = Boolean(prefs.batterySaver);
    this.canvas.style.opacity = this.enabled ? '1' : '0';
    this._applyColorTargets();
    this._resize();
  }

  setPalette(palette) {
    if (!palette || !palette.glowRgb) return;
    const parts = palette.glowRgb.split(',').map((s) => parseFloat(s.trim()) / 255);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      this.targetAccent = parts;
      if (this.colorMode === 'auto') this._applyColorTargets();
    }
  }

  setAudioEnergy(bass, mid) {
    this.audioBass += (bass - this.audioBass) * 0.25;
    this.audioMid += (mid - this.audioMid) * 0.25;
  }

  render(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    if (!this.enabled || !this.gl || !this.program) return;

    if (!this.reducedMotion) {
      this.time += dt;
    }

    // Smooth color transition between tracks and custom color picks
    const lerpRate = Math.min(1, dt * 3.5);
    for (let i = 0; i < 3; i++) {
      this.primaryCol[i] += (this.targetPrimary[i] - this.primaryCol[i]) * lerpRate;
      this.secondaryCol[i] += (this.targetSecondary[i] - this.secondaryCol[i]) * lerpRate;
      this.currentAccent[i] += (this.targetAccent[i] - this.currentAccent[i]) * Math.min(1, dt * 1.4);
    }

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.uniform1f(this.uniforms.uTime, this.time);
    gl.uniform1f(this.uniforms.uIntensity, this.intensity);
    gl.uniform1f(this.uniforms.uAudioBass, this.audioBass);
    gl.uniform1f(this.uniforms.uAudioMid, this.audioMid);
    gl.uniform3f(this.uniforms.uPrimaryCol, this.primaryCol[0], this.primaryCol[1], this.primaryCol[2]);
    gl.uniform3f(this.uniforms.uSecondaryCol, this.secondaryCol[0], this.secondaryCol[1], this.secondaryCol[2]);
    gl.uniform3f(this.uniforms.uAccentCol, this.currentAccent[0], this.currentAccent[1], this.currentAccent[2]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
