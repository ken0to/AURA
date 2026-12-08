// Real-Time WebGL Spherical Typography Engine
// Maps bold rounded synchronized lyrics onto an invisible floating convex 3D sphere using
// continuous inverse spherical projection, elastic word-level animation, phrase morphing,
// volumetric white bloom, and adaptive contrast depth shadow.

const VERT_SRC = `
  attribute vec2 aPos;
  varying vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

const FRAG_SRC = `
  precision highp float;
  varying vec2 vUv;

  uniform sampler2D uTexCurr;
  uniform sampler2D uTexPrev;
  uniform float uMorph;            // 0 -> 1 transition from Prev to Curr
  uniform float uHorizCurvature;   // horizontal latitude wrap intensity
  uniform float uVertCurvature;    // vertical longitude wrap intensity
  uniform float uSphereRadius;     // invisible sphere radius
  uniform float uCenterBulge;      // outward bulge intensity at front pole
  uniform float uEdgeCompression;  // spherical asin rim compression
  uniform float uPerspectiveDepth; // perspective foreshortening depth
  uniform float uGlowIntensity;    // volumetric white bloom strength
  uniform float uBreath;           // subtle spherical breathing + beat energy
  uniform vec3 uAccentRgb;         // subtle artwork-derived bloom tint

  const float HALF_PI = 1.57079632679;

  // Continuous convex-sphere UV projection (zero visible sphere — perceived solely via typography)
  bool projectSphere(vec2 p, float depthOffset, out vec2 sampleUv, out float zNorm, out float rimFade) {
    float R = uSphereRadius * (1.0 + uBreath * 0.032 + depthOffset * 0.06);
    float r = length(p);
    if (r >= R * 0.998) {
      sampleUv = vec2(-1.0);
      zNorm = 0.0;
      rimFade = 0.0;
      return false;
    }

    float rNorm = clamp(r / R, 0.0, 0.997);
    float z = sqrt(max(0.0001, 1.0 - rNorm * rNorm));
    zNorm = z;

    // Geodesic arc-length spherical wrap (curves baselines & foreshortens outer glyphs)
    float sphArc = asin(rNorm) / HALF_PI;
    float radial = mix(rNorm, sphArc, clamp(uEdgeCompression + 0.38, 0.0, 1.0));

    // Outward convex bulge makes center letters larger and closer to the viewer
    float bulge = 1.0 - uCenterBulge * 0.36 * (1.0 - rNorm * rNorm);
    vec2 dir = r > 0.0001 ? (p / r) : vec2(0.0);
    vec2 warped = dir * radial * bulge;

    // True curved horizontal baselines & narrower top/bottom rows
    float yCurve = 1.0 + uVertCurvature * 0.44 * (p.x * p.x);
    float xCurve = 1.0 + uHorizCurvature * 0.48 * (p.y * p.y);
    vec2 curved = vec2(warped.x * xCurve, warped.y * yCurve);

    // Perspective foreshortening based on surface z-depth
    float persp = mix(1.0, 1.0 / (0.64 + 0.36 * z), uPerspectiveDepth * 0.52);
    // Flip Y for canvas top-down texture coordinates
    vec2 uv = vec2(curved.x * persp, -curved.y * persp) * 0.5 + 0.5;
    sampleUv = uv;

    // Soft curvature fade right near the invisible horizon of the sphere
    rimFade = smoothstep(0.03, 0.34, z);
    return (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0);
  }

  vec4 sampleSphericalLayer(sampler2D tex, vec2 p, float depthOffset) {
    vec2 uv;
    float zNorm;
    float rimFade;
    if (!projectSphere(p, depthOffset, uv, zNorm, rimFade)) {
      return vec4(0.0);
    }

    // Crisp core glyph sample
    vec4 core = texture2D(tex, uv);

    // Subtle adaptive dark depth shadow scaled by glyph solidity so entering words stay pure white
    vec2 shUv;
    float shZ;
    float shRim;
    float shadowA = 0.0;
    if (projectSphere(p + vec2(0.0, 0.022), depthOffset - 0.12, shUv, shZ, shRim)) {
      float rawSh = texture2D(tex, shUv).a;
      shadowA = smoothstep(0.35, 0.90, rawSh) * shRim * 0.42;
    }

    // Multi-ring volumetric bloom (keeps core typography razor sharp!)
    float bloom = 0.0;
    float rad1 = 0.011;
    float rad2 = 0.026;
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 0.78539816;
      vec2 off = vec2(cos(ang), sin(ang));
      bloom += texture2D(tex, clamp(uv + off * rad1, 0.001, 0.999)).a * 0.085;
      bloom += texture2D(tex, clamp(uv + off * rad2, 0.001, 0.999)).a * 0.042;
    }

    // Subtle spherical front-pole lighting (brighter at convex center, gently shaded as it wraps back)
    float sphereShade = 0.80 + 0.22 * pow(zNorm, 0.65);
    vec3 warmWhite = vec3(1.0, 0.992, 0.978) * sphereShade;
    vec3 bloomCol = mix(vec3(0.95, 0.98, 1.0), uAccentRgb, 0.22);

    float coreA = core.a * rimFade;
    float glowA = bloom * rimFade * uGlowIntensity * (0.72 + 0.28 * zNorm);

    // Composite: shadow behind -> volumetric glow -> razor-sharp white letterforms
    vec3 finalRgb = vec3(0.0);
    float finalA = 0.0;

    // 1. Depth shadow
    finalRgb = vec3(0.01, 0.02, 0.04) * shadowA;
    finalA = shadowA;

    // 2. Soft volumetric bloom
    finalRgb = finalRgb * (1.0 - glowA * 0.6) + bloomCol * glowA;
    finalA = max(finalA, glowA * 0.88);

    // 3. Crisp letterform core
    finalRgb = mix(finalRgb, warmWhite, coreA);
    finalA = max(finalA, coreA);

    return vec4(finalRgb, clamp(finalA, 0.0, 1.0));
  }

  void main() {
    // Centered normalized sphere coordinates [-1, 1]
    vec2 p = vUv * 2.0 - 1.0;

    // Smooth depth morph between outgoing and incoming phrases
    float m = smoothstep(0.0, 1.0, uMorph);

    vec4 currCol = sampleSphericalLayer(uTexCurr, p * mix(1.10, 1.0, m), mix(-0.35, 0.0, m));
    currCol *= m;

    vec4 prevCol = vec4(0.0);
    if (m < 0.995) {
      float invM = 1.0 - m;
      prevCol = sampleSphericalLayer(uTexPrev, p * mix(1.0, 0.90, m), mix(0.0, 0.32, m));
      prevCol *= invM * invM;
    }

    vec3 rgb = currCol.rgb + prevCol.rgb * (1.0 - currCol.a);
    float a = clamp(currCol.a + prevCol.a * (1.0 - currCol.a), 0.0, 1.0);
    gl_FragColor = vec4(rgb, a);
  }
`;

// Smooth elastic overshoot curve for word entrances
function easeOutBack(t) {
  const c1 = 1.55;
  const c3 = c1 + 1.0;
  const x = Math.max(0, Math.min(1, t));
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

export class SphericalLyricsEngine {
  constructor() {
    this.stageEl = document.getElementById('spherical-lyrics-stage');
    this.canvas = document.getElementById('spherical-lyrics-canvas');
    this.fallbackBox = document.getElementById('spherical-fallback-card');

    // Configurable geometric & visual parameters (tuned to iBaila reference)
    this.params = {
      horizCurvature: 0.78,
      vertCurvature: 0.74,
      sphereRadius: 0.95,
      centerBulge: 0.58,
      edgeCompression: 0.44,
      perspectiveDepth: 0.62,
      textSpacing: 1.0,
      glowIntensity: 0.56
    };

    this.gl = null;
    this.program = null;
    this.uniforms = {};
    this.texCurr = null;
    this.texPrev = null;

    // Offscreen 1024x1024 high-res phrase renderer (reused every frame — zero GC pressure)
    this.textCanvas = document.createElement('canvas');
    this.textCanvas.width = 1024;
    this.textCanvas.height = 1024;
    this.textCtx = this.textCanvas.getContext('2d');

    this.lyricsData = null;
    this.chunks = [];
    this.lastTrackId = '';
    this.activeChunkIdx = -1;
    this.morphProgress = 1.0;
    this.lastFrameAt = performance.now();
    this.phase = 0;
    this.audioEnergy = 0;
    this.accentRgb = [0.22, 0.74, 0.97];
    this.reducedMotion = false;
    this.batterySaver = false;
    this.lyricsTimingOffset = 0.0;
    this.hasActiveLyrics = false;
    this.lastTextDrawAt = 0;
    this.fontReady = false;

    this._initWebGL();
    this._waitForFonts();
    window.addEventListener('resize', () => this._resize());
    this._resize();
  }

  _waitForFonts() {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        this.fontReady = true;
        this.lastTextDrawAt = 0;
      });
    } else {
      this.fontReady = true;
    }
  }

  _initWebGL() {
    const gl = this.canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      powerPreference: 'high-performance'
    });
    if (!gl) {
      console.warn('[AURA] WebGL unavailable for spherical lyrics');
      return;
    }
    this.gl = gl;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('[AURA] Spherical shader compile error:', gl.getShaderInfoLog(sh));
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('[AURA] Spherical shader link error:', gl.getProgramInfoLog(prog));
      return;
    }
    this.program = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const names = [
      'uTexCurr', 'uTexPrev', 'uMorph',
      'uHorizCurvature', 'uVertCurvature', 'uSphereRadius',
      'uCenterBulge', 'uEdgeCompression', 'uPerspectiveDepth',
      'uGlowIntensity', 'uBreath', 'uAccentRgb'
    ];
    names.forEach((n) => { this.uniforms[n] = gl.getUniformLocation(prog, n); });

    this.texCurr = this._createTexture(gl);
    this.texPrev = this._createTexture(gl);
    gl.uniform1i(this.uniforms.uTexCurr, 0);
    gl.uniform1i(this.uniforms.uTexPrev, 1);
  }

  _createTexture(gl) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Initialize 1024x1024 empty texture so texSubImage2D is fast and zero-alloc
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return tex;
  }

  _resize() {
    if (!this.canvas || !this.gl) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const maxDpr = this.batterySaver ? 1.25 : 2.0;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
  }

  setPreferences(prefs) {
    if (!prefs) return;
    this.reducedMotion = Boolean(prefs.reducedMotion);
    this.batterySaver = Boolean(prefs.batterySaver);
    if (typeof prefs.sphereCurvature === 'number') {
      this.params.horizCurvature = prefs.sphereCurvature;
      this.params.vertCurvature = prefs.sphereCurvature * 0.95;
    }
    if (typeof prefs.sphereBulge === 'number') {
      this.params.centerBulge = prefs.sphereBulge;
    }
    if (typeof prefs.lyricsTimingOffset === 'number') {
      this.lyricsTimingOffset = prefs.lyricsTimingOffset;
    }
    this._resize();
  }

  setPalette(palette) {
    if (!palette || !palette.glowRgb) return;
    const parts = palette.glowRgb.split(',').map((s) => parseFloat(s.trim()) / 255);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      this.accentRgb = parts;
    }
  }

  setAudioEnergy(bass, mid) {
    const target = Math.min(1, bass * 0.7 + mid * 0.3);
    this.audioEnergy += (target - this.audioEnergy) * 0.25;
  }

  // Build dynamic 2–6 word rhythmic spherical chunks from real LRCLIB lines
  updateLyrics(lyrics, trackDuration) {
    if (!lyrics) return;
    const incomingLineCount = Array.isArray(lyrics.lines) ? lyrics.lines.length : 0;
    const prevLineCount = Array.isArray(this.lyricsData?.lines) ? this.lyricsData.lines.length : 0;
    const incomingFirstTs = incomingLineCount > 0 ? Number(lyrics.lines[0].timestamp) : -1;
    const prevFirstTs = prevLineCount > 0 ? Number(this.lyricsData.lines[0].timestamp) : -1;
    if (
      lyrics.trackId === this.lastTrackId &&
      lyrics.status === this.lyricsData?.status &&
      incomingLineCount === prevLineCount &&
      Math.abs(incomingFirstTs - prevFirstTs) < 0.05 &&
      this.chunks.length > 0
    ) {
      return;
    }

    this.lyricsData = lyrics;
    this.lastTrackId = lyrics.trackId;
    this.activeChunkIdx = -1;
    this.chunks = [];
    this.morphProgress = 1.0;

    if (!lyrics.isSynced || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) {
      this.hasActiveLyrics = false;
      this._clearTextures();
      return;
    }

    const lines = lyrics.lines;
    const totalDur = trackDuration > 20 ? trackDuration : Math.max(180, lines.length * 3.8);
    const built = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const text = (line.text || '').trim();
      if (!text) continue;

      const start = line.timestamp;
      const nextStart = i + 1 < lines.length ? lines[i + 1].timestamp : Math.max(start + 4.5, totalDur);
      const dur = Math.max(0.9, Math.min(8.5, nextStart - start));

      const words = text.split(/\s+/).filter(Boolean);
      // Keep each LRC line anchored to its REAL timestamp (only split extraordinarily long >11-word lines)
      // so lyrics never drift early or late during beat pauses!
      if (words.length <= 11 && text.length <= 64) {
        built.push({ start, end: start + dur, words, rows: this._composeSphericalRows(words) });
      } else {
        const subChunks = this._splitWordsIntoPhrases(words);
        const totalChars = subChunks.reduce((acc, arr) => acc + arr.join(' ').length, 0) || 1;
        // Cap split span to realistic vocal duration (~0.32s per word) so beat pauses don't delay the second half
        const vocalSpan = Math.min(dur, Math.max(1.8, words.length * 0.32));
        let cursor = start;
        subChunks.forEach((arr) => {
          const share = Math.max(0.75, vocalSpan * (arr.join(' ').length / totalChars));
          built.push({
            start: cursor,
            end: cursor + share,
            words: arr,
            rows: this._composeSphericalRows(arr)
          });
          cursor += share;
        });
      }
    }

    this.chunks = built;
    this.hasActiveLyrics = built.length > 0;
    this._clearTextures();
  }

  _splitWordsIntoPhrases(words) {
    const phrases = [];
    let current = [];
    let charLen = 0;

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (current.length >= 5 || (current.length >= 2 && charLen + w.length > 26)) {
        phrases.push(current);
        current = [w];
        charLen = w.length;
      } else {
        current.push(w);
        charLen += w.length + 1;
      }
    }
    if (current.length > 0) {
      // Avoid lonely 1-word orphan when previous phrase has room
      if (current.length === 1 && phrases.length > 0 && phrases[phrases.length - 1].length <= 4) {
        phrases[phrases.length - 1].push(current[0]);
      } else {
        phrases.push(current);
      }
    }
    return phrases;
  }

  // Arrange 2–6 words across 2–4 rows forming a balanced circular/spherical silhouette
  // (narrower top & bottom rows, fuller middle row)
  _composeSphericalRows(words) {
    const n = words.length;
    if (n <= 1) return [words];
    if (n === 2) {
      return words.join(' ').length > 12 ? [[words[0]], [words[1]]] : [words];
    }
    if (n === 3) {
      // e.g. ["WE"] / ["COME ALIVE"] or ["HOLD ON"] / ["TONIGHT"]
      const total = words.join(' ').length;
      if (total <= 14) return [[words[0]], [words[1], words[2]]];
      return [[words[0]], [words[1]], [words[2]]];
    }
    if (n === 4) {
      // Diamond silhouette: 1 - 2 - 1 (classic spherical balance!)
      return [[words[0]], [words[1], words[2]], [words[3]]];
    }
    if (n === 5) {
      // 1 - 2 - 2 or 1 - 3 - 1 depending on middle word length
      const midLen = (words[1] + words[2] + words[3]).length;
      if (midLen <= 14) return [[words[0]], [words[1], words[2], words[3]], [words[4]]];
      return [[words[0]], [words[1], words[2]], [words[3], words[4]]];
    }
    // 6+ words: 1 - 2 - 2 - 1
    return [[words[0]], [words[1], words[2]], [words[3], words[4]], words.slice(5)];
  }

  _clearTextures() {
    if (!this.gl) return;
    const ctx = this.textCtx;
    ctx.clearRect(0, 0, 1024, 1024);
    this._uploadCanvasToTexture(this.texCurr);
    this._uploadCanvasToTexture(this.texPrev);
  }

  _uploadCanvasToTexture(tex) {
    const gl = this.gl;
    if (!gl || !tex) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.textCanvas);
  }

  // Render the active spherical phrase with per-word elastic entrance into the 1024x1024 texture
  _drawPhraseTexture(chunk, chunkProgress) {
    const ctx = this.textCtx;
    const S = 1024;
    ctx.clearRect(0, 0, S, S);
    if (!chunk || !chunk.rows || chunk.rows.length === 0) return;

    const rows = chunk.rows;
    const rowCount = rows.length;

    // Auto-fit font size so the widest row fills ~74% of the sphere cleanly
    let fontSize = rowCount <= 2 ? 156 : (rowCount === 3 ? 138 : 118);
    const fontFamily = "'Fredoka', 'Lilita One', -apple-system, BlinkMacSystemFont, sans-serif";

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Measure and shrink if any row is wider than 780px
    while (fontSize > 66) {
      ctx.font = `700 ${fontSize}px ${fontFamily}`;
      let maxW = 0;
      for (const r of rows) {
        const w = ctx.measureText(r.join(' ').toUpperCase()).width;
        if (w > maxW) maxW = w;
      }
      if (maxW <= 790) break;
      fontSize -= 6;
    }

    const lineHeight = fontSize * 1.06 * this.params.textSpacing;
    const totalH = lineHeight * (rowCount - 1);
    const startY = S / 2 - totalH / 2;

    const totalWords = chunk.words.length;
    let wordCounter = 0;

    ctx.font = `700 ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = '#fffdf9';

    for (let rIdx = 0; rIdx < rowCount; rIdx++) {
      const rowWords = rows[rIdx];
      const y = startY + rIdx * lineHeight;

      // Subtle spherical row-size emphasis: center row(s) slightly fuller, poles slightly tighter
      const rowCenterDist = rowCount > 1 ? Math.abs(rIdx - (rowCount - 1) / 2) / ((rowCount - 1) / 2) : 0;
      const rowScale = 1.04 - rowCenterDist * 0.11;

      const upperWords = rowWords.map((w) => w.toUpperCase());
      const spaceW = ctx.measureText(' ').width * 0.92;
      const widths = upperWords.map((w) => ctx.measureText(w).width);
      const rowTotalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, upperWords.length - 1);

      let cursorX = S / 2 - (rowTotalW * rowScale) / 2;

      for (let wIdx = 0; wIdx < upperWords.length; wIdx++) {
        const wText = upperWords[wIdx];
        const wWidth = widths[wIdx] * rowScale;
        const wordCenterX = cursorX + wWidth / 2;

        // Crisp, consistent phrase entrance (0.22s total) anchored to the real LRC line timestamp
        // instead of guessing per-word timing across unknown vocal pauses
        const wordStartFrac = totalWords > 1 ? (wordCounter / totalWords) * 0.14 : 0.0;
        const rawT = this.reducedMotion ? 1.0 : Math.max(0, Math.min(1, (chunkProgress - wordStartFrac) / 0.14));
        const animScale = this.reducedMotion ? 1.0 : (0.72 + 0.28 * easeOutBack(rawT));
        const alpha = this.reducedMotion ? 1.0 : Math.min(1, rawT * 1.15);
        const yLift = this.reducedMotion ? 0 : (1 - Math.min(1, rawT)) * 20;

        ctx.save();
        ctx.translate(wordCenterX, y + yLift);
        ctx.scale(rowScale * animScale, rowScale * animScale);
        ctx.globalAlpha = alpha;
        ctx.fillText(wText, 0, 0);
        ctx.restore();

        cursorX += wWidth + spaceW * rowScale;
        wordCounter++;
      }
    }
  }

  render(currentTime, isVisible, isPlaying, now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    if (!isVisible || !this.gl || !this.program) return false;

    if (!this.hasActiveLyrics || this.chunks.length === 0) {
      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      return false;
    }

    // Compensate lightly for macOS audio output latency (-0.15s default + user Lyrics Sync Offset slider)
    const syncTime = currentTime - 0.15 + (this.lyricsTimingOffset || 0);

    // Find active lyric phrase chunk — NEVER show lyrics before the real first vocal timestamp!
    let idx = -1;
    for (let i = 0; i < this.chunks.length; i++) {
      if (this.chunks[i].start <= syncTime) {
        idx = i;
      } else {
        break;
      }
    }

    // Also clear during long instrumental breaks after a phrase has ended
    if (idx >= 0 && syncTime > this.chunks[idx].end + 1.2) {
      idx = -1;
    }

    if (idx < 0) {
      if (this.activeChunkIdx !== -1) {
        this.activeChunkIdx = -1;
        this.morphProgress = 1.0;
        this._clearTextures();
      }
      this.gl.clearColor(0, 0, 0, 0);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      return false;
    }

    const chunk = this.chunks[idx];
    const chunkDur = Math.max(0.5, chunk.end - chunk.start);
    const chunkProgress = Math.max(0, Math.min(1, (syncTime - chunk.start) / chunkDur));

    // Swap textures on phrase change for smooth 3D morph transition
    if (idx !== this.activeChunkIdx) {
      const tmp = this.texPrev;
      this.texPrev = this.texCurr;
      this.texCurr = tmp;
      this.activeChunkIdx = idx;
      this.morphProgress = this.reducedMotion ? 1.0 : 0.0;
      this.lastTextDrawAt = 0;
    }

    // Advance phrase morph briskly so fast verses never ghost together
    if (this.morphProgress < 1.0) {
      this.morphProgress = Math.min(1.0, this.morphProgress + dt * 4.2);
    }

    // Re-rasterize word-entrance animation into texture while words are still animating in (<= 35Hz cap)
    const needsTextUpdate = this.lastTextDrawAt === 0 || (chunkProgress < 0.92 && (now - this.lastTextDrawAt) > 28);
    if (needsTextUpdate) {
      this._drawPhraseTexture(chunk, chunkProgress);
      this._uploadCanvasToTexture(this.texCurr);
      this.lastTextDrawAt = now;
    }

    // Subtle spherical breathing + beat-reactive radius modulation
    if (!this.reducedMotion) {
      this.phase += dt * (isPlaying ? 1.35 : 0.45);
    }
    const breath = (this.reducedMotion ? 0 : Math.sin(this.phase) * 0.45) + this.audioEnergy * 0.95;

    const gl = this.gl;
    this._resize();
    gl.useProgram(this.program);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texCurr);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texPrev);

    gl.uniform1f(this.uniforms.uMorph, this.morphProgress);
    gl.uniform1f(this.uniforms.uHorizCurvature, this.params.horizCurvature);
    gl.uniform1f(this.uniforms.uVertCurvature, this.params.vertCurvature);
    gl.uniform1f(this.uniforms.uSphereRadius, this.params.sphereRadius);
    gl.uniform1f(this.uniforms.uCenterBulge, this.params.centerBulge);
    gl.uniform1f(this.uniforms.uEdgeCompression, this.params.edgeCompression);
    gl.uniform1f(this.uniforms.uPerspectiveDepth, this.params.perspectiveDepth);
    gl.uniform1f(this.uniforms.uGlowIntensity, this.params.glowIntensity);
    gl.uniform1f(this.uniforms.uBreath, breath);
    gl.uniform3f(this.uniforms.uAccentRgb, this.accentRgb[0], this.accentRgb[1], this.accentRgb[2]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }
}
