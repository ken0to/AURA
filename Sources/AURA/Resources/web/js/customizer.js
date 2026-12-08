// Slide-over AURA Studio & Preferences Drawer Controller

export class CustomizerController {
  constructor({ onPickBackground, onRemoveBackground, onUpdatePref, onRevealExtension, onTogglePreview, onOpenYTMAccount }) {
    this.onPickBackground = onPickBackground;
    this.onRemoveBackground = onRemoveBackground;
    this.onUpdatePref = onUpdatePref;
    this.onRevealExtension = onRevealExtension;
    this.onTogglePreview = onTogglePreview;
    this.onOpenYTMAccount = onOpenYTMAccount;

    this.backdrop = document.getElementById('drawer-backdrop');
    this.drawer = document.getElementById('customizer-drawer');
    this.closeBtn = document.getElementById('drawer-close-btn');

    this.connDot = document.getElementById('drawer-conn-dot');
    this.connText = document.getElementById('drawer-conn-text');
    this.ytmAccountBtn = document.getElementById('drawer-ytm-account');
    this.revealBtn = document.getElementById('drawer-reveal-ext');
    this.previewBtn = document.getElementById('drawer-toggle-preview');

    this.assignArtistBtn = document.getElementById('assign-artist-btn');
    this.assignAlbumBtn = document.getElementById('assign-album-btn');
    this.assignTrackBtn = document.getElementById('assign-track-btn');
    this.assignGlobalBtn = document.getElementById('assign-global-btn');

    this.artistLabel = document.getElementById('assign-artist-label');
    this.albumLabel = document.getElementById('assign-album-label');
    this.trackLabel = document.getElementById('assign-track-label');
    this.mappingsList = document.getElementById('custom-mappings-list');

    this.prefVideoBg = document.getElementById('pref-video-bg');
    this.prefChromeSync = document.getElementById('pref-chrome-sync');
    this.prefParallax = document.getElementById('pref-parallax');
    this.prefGrain = document.getElementById('pref-grain');
    this.prefEdge = document.getElementById('pref-edge');
    this.prefEdgeIntensity = document.getElementById('pref-edge-intensity');
    this.prefEdgeVal = document.getElementById('pref-edge-val');
    this.prefEdgeColorLabel = document.getElementById('pref-edge-color-label');
    this.prefEdgeSwatches = document.getElementById('pref-edge-swatches');
    this.prefEdgeColorPicker = document.getElementById('pref-edge-color-picker');
    this.prefSphereCurv = document.getElementById('pref-sphere-curv');
    this.prefSphereCurvVal = document.getElementById('pref-sphere-curv-val');
    this.prefSphereBulge = document.getElementById('pref-sphere-bulge');
    this.prefSphereBulgeVal = document.getElementById('pref-sphere-bulge-val');
    this.prefLyricsOffset = document.getElementById('pref-lyrics-offset');
    this.prefLyricsOffsetVal = document.getElementById('pref-lyrics-offset-val');
    this.prefAudio = document.getElementById('pref-audio');
    this.prefAudioDetail = document.getElementById('pref-audio-detail');
    this.pref24h = document.getElementById('pref-24h');
    this.prefBattery = document.getElementById('pref-battery');
    this.prefReduced = document.getElementById('pref-reduced');
    this.prefDim = document.getElementById('pref-dim');
    this.prefDimVal = document.getElementById('pref-dim-val');
    this.prefLogin = document.getElementById('pref-login');
    this.prefIdle = document.getElementById('pref-idle');
    this.prefIdleMin = document.getElementById('pref-idle-min');
    this.prefIdleVal = document.getElementById('pref-idle-val');

    this.latestSnapshot = null;
    this._bindEvents();
  }

  open() {
    this.backdrop.classList.remove('hidden');
    this.drawer.classList.remove('hidden');
  }

  close() {
    this.backdrop.classList.add('hidden');
    this.drawer.classList.add('hidden');
  }

  toggle() {
    if (this.drawer.classList.contains('hidden')) this.open();
    else this.close();
  }

  isOpen() {
    return !this.drawer.classList.contains('hidden');
  }

  _bindEvents() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', () => this.close());

    this.ytmAccountBtn.addEventListener('click', () => this.onOpenYTMAccount());
    this.revealBtn.addEventListener('click', () => this.onRevealExtension());
    this.previewBtn.addEventListener('click', () => {
      const next = !(this.latestSnapshot && this.latestSnapshot.isPreviewMode);
      this.onTogglePreview(next);
    });

    this.assignArtistBtn.addEventListener('click', () => {
      const artist = this._primaryArtist();
      if (artist) this.onPickBackground('artist', artist);
    });
    this.assignAlbumBtn.addEventListener('click', () => {
      const album = this.latestSnapshot?.playback?.track?.album || '';
      if (album) this.onPickBackground('album', album);
    });
    this.assignTrackBtn.addEventListener('click', () => {
      const t = this.latestSnapshot?.playback?.track;
      if (!t || !t.title) return;
      const key = this._primaryArtist() ? `${t.title} — ${this._primaryArtist()}` : t.title;
      this.onPickBackground('track', key);
    });
    this.assignGlobalBtn.addEventListener('click', () => this.onPickBackground('global', 'global'));

    this.prefVideoBg.addEventListener('change', () => this.onUpdatePref({ preferMusicVideo: this.prefVideoBg.checked }));
    this.prefChromeSync.addEventListener('change', () => this.onUpdatePref({ chromeExtensionSync: this.prefChromeSync.checked }));
    this.prefParallax.addEventListener('change', () => this.onUpdatePref({ parallaxEnabled: this.prefParallax.checked }));
    this.prefGrain.addEventListener('change', () => this.onUpdatePref({ filmGrain: this.prefGrain.checked }));
    this.prefEdge.addEventListener('change', () => this.onUpdatePref({ edgeLighting: this.prefEdge.checked }));
    this.prefAudio.addEventListener('change', () => this.onUpdatePref({ audioReactive: this.prefAudio.checked }));
    this.pref24h.addEventListener('change', () => this.onUpdatePref({ clockFormat24h: this.pref24h.checked }));
    this.prefBattery.addEventListener('change', () => this.onUpdatePref({ batterySaver: this.prefBattery.checked }));
    this.prefReduced.addEventListener('change', () => this.onUpdatePref({ reducedMotion: this.prefReduced.checked }));
    this.prefLogin.addEventListener('change', () => this.onUpdatePref({ launchAtLogin: this.prefLogin.checked }));
    this.prefIdle.addEventListener('change', () => this.onUpdatePref({ autoActivateOnIdle: this.prefIdle.checked }));

    this.prefEdgeIntensity.addEventListener('input', () => {
      const v = Number(this.prefEdgeIntensity.value);
      this.prefEdgeVal.textContent = `${v}%`;
      this.onUpdatePref({ edgeLightingIntensity: v / 100 });
    });

    if (this.prefEdgeSwatches) {
      this.prefEdgeSwatches.querySelectorAll('.edge-swatch').forEach((btn) => {
        btn.addEventListener('click', () => {
          const color = btn.dataset.color || 'auto';
          this._highlightEdgeColor(color);
          this.onUpdatePref({ edgeLightingColor: color });
        });
      });
    }
    if (this.prefEdgeColorPicker) {
      this.prefEdgeColorPicker.addEventListener('input', () => {
        const hex = this.prefEdgeColorPicker.value;
        this._highlightEdgeColor(hex);
        this.onUpdatePref({ edgeLightingColor: hex });
      });
    }

    this.prefSphereCurv.addEventListener('input', () => {
      const v = Number(this.prefSphereCurv.value);
      this.prefSphereCurvVal.textContent = `${v}%`;
      this.onUpdatePref({ sphereCurvature: v / 100 });
    });

    this.prefSphereBulge.addEventListener('input', () => {
      const v = Number(this.prefSphereBulge.value);
      this.prefSphereBulgeVal.textContent = `${v}%`;
      this.onUpdatePref({ sphereBulge: v / 100 });
    });

    this.prefLyricsOffset.addEventListener('input', () => {
      const sec = Number(this.prefLyricsOffset.value) / 10;
      const sign = sec > 0 ? '+' : '';
      this.prefLyricsOffsetVal.textContent = `${sign}${sec.toFixed(1)}s`;
      this.onUpdatePref({ lyricsTimingOffset: sec });
    });

    this.prefDim.addEventListener('input', () => {
      const v = Number(this.prefDim.value);
      this.prefDimVal.textContent = `${v}%`;
      this.onUpdatePref({ backgroundDim: v / 100 });
    });

    this.prefIdleMin.addEventListener('input', () => {
      const m = Number(this.prefIdleMin.value);
      this.prefIdleVal.textContent = `${m} min`;
      this.onUpdatePref({ idleMinutes: m });
    });
  }

  _highlightEdgeColor(color) {
    const c = (color || 'auto').toLowerCase();
    if (this.prefEdgeColorLabel) {
      this.prefEdgeColorLabel.textContent = c === 'auto' ? 'Auto' : c.toUpperCase();
    }
    if (this.prefEdgeSwatches) {
      this.prefEdgeSwatches.querySelectorAll('.edge-swatch').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.color || '').toLowerCase() === c);
      });
    }
    if (this.prefEdgeColorPicker && /^#[0-9a-f]{6}$/i.test(c)) {
      this.prefEdgeColorPicker.value = c;
    }
  }

  _primaryArtist() {
    const raw = this.latestSnapshot?.playback?.track?.artist || '';
    return raw.split(/(?:\s+и\s+|[•·,&])/)[0].replace(/ - Topic$/i, '').trim();
  }

  updateSnapshot(snapshot) {
    this.latestSnapshot = snapshot;
    const conn = snapshot.connection || {};
    const prefs = snapshot.preferences || {};
    const track = snapshot.playback?.track || {};

    this.connDot.className = 'conn-dot';
    if (conn.isConnected) this.connDot.classList.add('connected');
    else if (snapshot.isPreviewMode) this.connDot.classList.add('preview');
    this.connText.textContent = conn.statusText || 'YouTube Music';
    this.previewBtn.textContent = snapshot.isPreviewMode ? 'Exit Preview' : 'Showcase Preview';

    const artist = this._primaryArtist();
    this.artistLabel.textContent = artist || 'Play a track first';
    this.albumLabel.textContent = track.album || 'No album metadata';
    this.trackLabel.textContent = track.title || 'Play a track first';
    this.assignArtistBtn.disabled = !artist;
    this.assignAlbumBtn.disabled = !track.album;
    this.assignTrackBtn.disabled = !track.title;

    this.prefVideoBg.checked = prefs.preferMusicVideo !== false;
    this.prefChromeSync.checked = Boolean(prefs.chromeExtensionSync);
    this.prefParallax.checked = Boolean(prefs.parallaxEnabled);
    this.prefGrain.checked = Boolean(prefs.filmGrain);
    this.prefEdge.checked = Boolean(prefs.edgeLighting);
    this.prefAudio.checked = Boolean(prefs.audioReactive);
    this.pref24h.checked = Boolean(prefs.clockFormat24h);
    this.prefBattery.checked = Boolean(prefs.batterySaver);
    this.prefReduced.checked = Boolean(prefs.reducedMotion);
    this.prefLogin.checked = Boolean(prefs.launchAtLogin);
    this.prefIdle.checked = Boolean(prefs.autoActivateOnIdle);

    const edgePct = Math.round((prefs.edgeLightingIntensity ?? 0.78) * 100);
    this.prefEdgeIntensity.value = String(edgePct);
    this.prefEdgeVal.textContent = `${edgePct}%`;
    this._highlightEdgeColor(prefs.edgeLightingColor || 'auto');

    const curvPct = Math.round((prefs.sphereCurvature ?? 0.76) * 100);
    this.prefSphereCurv.value = String(curvPct);
    this.prefSphereCurvVal.textContent = `${curvPct}%`;

    const bulgePct = Math.round((prefs.sphereBulge ?? 0.58) * 100);
    this.prefSphereBulge.value = String(bulgePct);
    this.prefSphereBulgeVal.textContent = `${bulgePct}%`;

    const offsetSec = Number(prefs.lyricsTimingOffset ?? 0);
    this.prefLyricsOffset.value = String(Math.round(offsetSec * 10));
    const sign = offsetSec > 0 ? '+' : '';
    this.prefLyricsOffsetVal.textContent = `${sign}${offsetSec.toFixed(1)}s`;

    const dimPct = Math.round((prefs.backgroundDim ?? 0.24) * 100);
    this.prefDim.value = String(dimPct);
    this.prefDimVal.textContent = `${dimPct}%`;

    const idleMin = Math.round(prefs.idleMinutes ?? 3);
    this.prefIdleMin.value = String(idleMin);
    this.prefIdleVal.textContent = `${idleMin} min`;

    if (snapshot.audio) {
      this.prefAudioDetail.textContent = snapshot.audio.statusDetail || '';
    }

    const mappings = snapshot.customMappings || [];
    this.mappingsList.innerHTML = '';
    mappings.forEach((m) => {
      const id = `${m.scope}::${m.key.toLowerCase()}`;
      const row = document.createElement('div');
      row.className = 'mapping-item';
      row.innerHTML = `
        <div class="mapping-item-info">
          <strong>${escapeHtml(m.scope.toUpperCase())}: ${escapeHtml(m.key)}</strong>
          <small>${m.mediaType === 'video' ? 'Video' : 'Photo'} · ${escapeHtml(m.originalName)}</small>
        </div>
        <button class="mapping-del-btn" title="Remove">✕</button>
      `;
      row.querySelector('.mapping-del-btn').addEventListener('click', () => this.onRemoveBackground(id));
      this.mappingsList.appendChild(row);
    });
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
