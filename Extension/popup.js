'use strict';

function renderStatus(resp) {
  const dot = document.getElementById('dot');
  const statusText = document.getElementById('statusText');
  const tabStatus = document.getElementById('tabStatus');
  const trackCard = document.getElementById('trackCard');
  const trackArt = document.getElementById('trackArt');
  const trackTitle = document.getElementById('trackTitle');
  const trackArtist = document.getElementById('trackArtist');

  if (!resp) {
    dot.classList.remove('connected');
    statusText.textContent = 'Extension waking up…';
    return;
  }

  if (resp.connected) {
    dot.classList.add('connected');
    statusText.textContent = 'Connected to AURA app';
  } else {
    dot.classList.remove('connected');
    statusText.textContent = 'AURA app not detected (port 26542)';
  }

  tabStatus.textContent = resp.hasMusicTab
    ? 'YouTube Music tab active'
    : 'Open music.youtube.com to stream playback';

  const st = resp.latestState;
  if (st && st.title) {
    trackCard.style.display = 'block';
    trackTitle.textContent = st.title;
    trackArtist.textContent = st.artist || 'YouTube Music';
    if (st.artworkUrl) {
      trackArt.src = st.artworkUrl;
    }
  } else {
    trackCard.style.display = 'none';
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'popup_status' }, (resp) => {
    if (chrome.runtime.lastError) return;
    renderStatus(resp);
  });
}

document.getElementById('reconnectBtn').addEventListener('click', () => {
  const btn = document.getElementById('reconnectBtn');
  btn.textContent = 'Syncing…';
  chrome.runtime.sendMessage({ type: 'popup_reconnect' }, () => {
    setTimeout(() => {
      btn.textContent = 'Reconnect & Sync Now';
      refresh();
    }, 600);
  });
});

refresh();
setInterval(refresh, 1500);
