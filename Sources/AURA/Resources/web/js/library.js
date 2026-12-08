// Liquid-Glass YouTube Music Library & Search Controller
// Browse Liked Songs, Playlists, Home, Recently Played, and Search directly inside AURA
// without opening Chrome.

export class LibraryController {
  constructor({ onBrowse, onPlayItem, onOpenPlaylist, onOpenSignIn }) {
    this.onBrowse = onBrowse;
    this.onPlayItem = onPlayItem;
    this.onOpenPlaylist = onOpenPlaylist;
    this.onOpenSignIn = onOpenSignIn;

    this.backdrop = document.getElementById('library-backdrop');
    this.modal = document.getElementById('library-modal');
    this.closeBtn = document.getElementById('library-close-btn');
    this.searchInput = document.getElementById('library-search-input');
    this.searchForm = document.getElementById('library-search-form');
    this.tabsEl = document.getElementById('library-tabs');
    this.signInBanner = document.getElementById('library-signin-banner');
    this.signInBtn = document.getElementById('library-signin-btn');
    this.accountBtn = document.getElementById('library-account-btn');
    this.headingEl = document.getElementById('library-heading');
    this.backBtn = document.getElementById('library-back-btn');
    this.loadingEl = document.getElementById('library-loading');
    this.collectionsEl = document.getElementById('library-collections');
    this.tracksEl = document.getElementById('library-tracks');
    this.emptyEl = document.getElementById('library-empty');

    this.activeSection = 'liked';
    this.previousSection = 'liked';
    this.signedIn = false;
    this.hasLoadedOnce = false;

    this._bindEvents();
  }

  isOpen() {
    return !this.modal.classList.contains('hidden');
  }

  open(focusSearch = false) {
    this.backdrop.classList.remove('hidden');
    this.modal.classList.remove('hidden');
    if (focusSearch) {
      setTimeout(() => this.searchInput.focus(), 80);
    }
    if (!this.hasLoadedOnce) {
      this.hasLoadedOnce = true;
      this.loadSection(this.activeSection);
    }
  }

  close() {
    this.backdrop.classList.add('hidden');
    this.modal.classList.add('hidden');
  }

  toggle(focusSearch = false) {
    if (this.isOpen()) this.close();
    else this.open(focusSearch);
  }

  updateAuth(signedIn) {
    this.signedIn = Boolean(signedIn);
    this.signInBanner.classList.toggle('hidden', this.signedIn);
    this.accountBtn.textContent = this.signedIn ? 'YouTube Music Account' : 'Sign In';
  }

  loadSection(section) {
    this.activeSection = section;
    this.previousSection = section;
    this.backBtn.classList.add('hidden');
    this._syncTabs();
    this._setLoading(true);
    this.onBrowse(section, '', '');
  }

  _syncTabs() {
    this.tabsEl.querySelectorAll('.lib-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.section === this.activeSection);
    });
  }

  _setLoading(loading) {
    this.loadingEl.classList.toggle('hidden', !loading);
    if (loading) {
      this.emptyEl.classList.add('hidden');
    }
  }

  _bindEvents() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', () => this.close());

    this.signInBtn.addEventListener('click', () => this.onOpenSignIn());
    this.accountBtn.addEventListener('click', () => this.onOpenSignIn());

    this.backBtn.addEventListener('click', () => {
      this.loadSection(this.previousSection || 'playlists');
    });

    this.tabsEl.querySelectorAll('.lib-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = btn.dataset.section;
        if (sec) this.loadSection(sec);
      });
    });

    this.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = this.searchInput.value.trim();
      if (!q) return;
      this.activeSection = 'search';
      this._syncTabs();
      this.backBtn.classList.add('hidden');
      this._setLoading(true);
      this.onBrowse('search', q, '');
    });
  }

  receiveLibraryData(data) {
    if (!data) return;
    this._setLoading(false);

    if (typeof data.signedIn === 'boolean') {
      this.updateAuth(data.signedIn);
    }

    this.headingEl.textContent = data.heading || 'Library';
    this.backBtn.classList.toggle('hidden', data.section !== 'playlist');

    const collections = Array.isArray(data.collections) ? data.collections : [];
    const tracks = Array.isArray(data.tracks) ? data.tracks : [];

    // Render playlists / albums grid
    this.collectionsEl.innerHTML = '';
    this.collectionsEl.classList.toggle('hidden', collections.length === 0);
    collections.forEach((col) => {
      const card = document.createElement('div');
      card.className = 'lib-col-card';
      card.innerHTML = `
        <div class="lib-col-art-wrap">
          ${col.artworkUrl ? `<img class="lib-col-art" src="${escapeAttr(col.artworkUrl)}" alt="" loading="lazy" />` : '<div class="lib-col-art-ph">♪</div>'}
          <div class="lib-col-play-badge">▶</div>
        </div>
        <div class="lib-col-title">${escapeHtml(col.title)}</div>
        <div class="lib-col-sub">${escapeHtml(col.subtitle || '')}</div>
      `;
      card.addEventListener('click', () => {
        if (col.browseId) {
          this.previousSection = this.activeSection;
          this._setLoading(true);
          this.onOpenPlaylist(col.browseId, col.playlistId || '');
        } else if (col.playlistId) {
          this.onPlayItem('', col.playlistId);
          this.close();
        }
      });
      this.collectionsEl.appendChild(card);
    });

    // Render song rows
    this.tracksEl.innerHTML = '';
    this.tracksEl.classList.toggle('hidden', tracks.length === 0);
    tracks.forEach((tr) => {
      const row = document.createElement('div');
      row.className = 'lib-track-row';
      row.innerHTML = `
        <div class="lib-track-art-wrap">
          ${tr.artworkUrl ? `<img class="lib-track-art" src="${escapeAttr(tr.artworkUrl)}" alt="" loading="lazy" />` : '<div class="lib-track-art-ph">♪</div>'}
        </div>
        <div class="lib-track-meta">
          <div class="lib-track-title">${escapeHtml(tr.title)}</div>
          <div class="lib-track-artist">${escapeHtml(tr.artist || '')}${tr.album ? ` · ${escapeHtml(tr.album)}` : ''}</div>
        </div>
        <div class="lib-track-dur">${escapeHtml(tr.durationText || '')}</div>
      `;
      row.addEventListener('click', () => {
        this.onPlayItem(tr.videoId || '', tr.playlistId || '', tr.title || '', tr.artist || '', tr.artworkUrl || '');
        this.close();
      });
      this.tracksEl.appendChild(row);
    });

    const isEmpty = collections.length === 0 && tracks.length === 0;
    this.emptyEl.classList.toggle('hidden', !isEmpty);
    if (isEmpty) {
      this.emptyEl.textContent = !this.signedIn && (data.section === 'liked' || data.section === 'playlists' || data.section === 'history')
        ? 'Sign in to your YouTube Music account above to view your Liked Songs, Playlists, and History.'
        : 'No items found here yet. Try searching for a song, artist, or playlist.';
    }
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}
