// AURA Content Script (Isolated World on music.youtube.com)
// Bridges page-bridge.js (MAIN world) <-> background.js (Extension Service Worker).

(function () {
  'use strict';

  if (window.__auraContentV3) return;
  window.__auraContentV3 = true;

  const MSG_SOURCE_PAGE = 'AURA_PAGE_BRIDGE';
  const MSG_SOURCE_EXT = 'AURA_EXT_CONTENT';

  let lastState = null;

  function forwardToBackground(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => {
        // Silence MV3 lastError when service worker is cycling
        void chrome.runtime.lastError;
      });
    } catch (_) {
      // Extension reloaded — harmless
    }
  }

  // Receive live state from MAIN-world page-bridge.js
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_PAGE) return;
    const payload = event.data.payload;
    if (!payload) return;
    lastState = payload;
    forwardToBackground(payload);
  });

  // Receive commands from background.js -> relay to MAIN-world page-bridge.js
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.command === 'ping') {
      sendResponse({ ok: true, hasState: Boolean(lastState) });
      return;
    }
    window.postMessage({ source: MSG_SOURCE_EXT, payload: msg }, '*');
    sendResponse({ ok: true });
  });

  // Ask page-bridge for immediate state once mounted
  setTimeout(() => {
    window.postMessage({ source: MSG_SOURCE_EXT, payload: { command: 'getState' } }, '*');
  }, 400);
})();
