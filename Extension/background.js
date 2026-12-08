// AURA MV3 Background Service Worker v3.0
// Maintains persistent WebSocket + HTTP fallback bridge to the native macOS AURA app.
// Auto-injects bridge scripts into already-open music.youtube.com tabs on install/startup/connect.

'use strict';

const WS_URL = 'ws://127.0.0.1:26542';
const HTTP_STATE_URL = 'http://127.0.0.1:26543/api/state';
const EXT_VERSION = '3.0.0';

let ws = null;
let isConnected = false;
let ytMusicTabId = null;
let latestState = null;
let reconnectTimer = null;
let reconnectAttempt = 0;

// ── Badge & Status ───────────────────────────────────────────────────────────

function updateBadge(connected) {
  chrome.action.setBadgeText({ text: connected ? '' : '!' });
  chrome.action.setBadgeBackgroundColor({ color: connected ? '#22c55e' : '#f59e0b' });
}

// ── Tab Discovery & Auto-Injection ───────────────────────────────────────────

async function findMusicTabs() {
  try {
    return await chrome.tabs.query({ url: 'https://music.youtube.com/*' });
  } catch (_) {
    return [];
  }
}

async function ensureInjectedIntoExistingTabs() {
  const tabs = await findMusicTabs();
  if (tabs.length > 0 && ytMusicTabId === null) {
    ytMusicTabId = tabs[0].id;
  }

  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      // Check if content script is already responsive
      const alive = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { command: 'ping' }, (resp) => {
          if (chrome.runtime.lastError || !resp) resolve(false);
          else resolve(true);
        });
      });

      if (!alive) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['page-bridge.js'],
          world: 'MAIN'
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        });
      }

      // Immediately request fresh track & queue state
      chrome.tabs.sendMessage(tab.id, { command: 'getState' }, () => {
        void chrome.runtime.lastError;
      });
    } catch (err) {
      console.warn('[AURA] Tab injection skipped:', err);
    }
  }

  return tabs.length > 0;
}

async function forwardCommandToTab(msg) {
  let targetId = ytMusicTabId;
  if (targetId === null) {
    const tabs = await findMusicTabs();
    if (tabs.length > 0) {
      targetId = tabs[0].id;
      ytMusicTabId = targetId;
    }
  }
  if (targetId === null) return;

  chrome.tabs.sendMessage(targetId, msg, () => {
    if (chrome.runtime.lastError) {
      // Tab may have reloaded — re-inject and retry once
      ensureInjectedIntoExistingTabs().then(() => {
        if (ytMusicTabId !== null) {
          chrome.tabs.sendMessage(ytMusicTabId, msg, () => {
            void chrome.runtime.lastError;
          });
        }
      });
    }
  });
}

// ── WebSocket Bridge ─────────────────────────────────────────────────────────

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws = new WebSocket(WS_URL);
  } catch (_) {
    scheduleReconnect();
    return;
  }

  ws.onopen = async () => {
    isConnected = true;
    reconnectAttempt = 0;
    clearTimeout(reconnectTimer);
    updateBadge(true);

    const hasTab = await ensureInjectedIntoExistingTabs();
    sendWS({
      type: 'connected',
      version: EXT_VERSION,
      hasMusicTab: hasTab,
      client: 'chrome-extension'
    });

    if (latestState) {
      sendWS(latestState);
    }
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.command) {
        forwardCommandToTab(msg);
      }
    } catch (_) {}
  };

  ws.onclose = () => {
    isConnected = false;
    ws = null;
    updateBadge(false);
    scheduleReconnect();
  };

  ws.onerror = () => {
    isConnected = false;
    updateBadge(false);
  };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const delay = Math.min(8000, 1500 + reconnectAttempt * 1000);
  reconnectAttempt++;
  reconnectTimer = setTimeout(connectWebSocket, delay);
}

function sendWS(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (_) {
      return false;
    }
  }
  return false;
}

// HTTP fallback ensures ZERO dropped track updates during SW cold-starts or WS reconnects
async function sendViaHTTPFallback(state) {
  try {
    const res = await fetch(HTTP_STATE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, transport: 'http-fallback' })
    });
    if (res.ok) {
      isConnected = true;
      updateBadge(true);
      const data = await res.json();
      if (Array.isArray(data.commands)) {
        for (const cmd of data.commands) {
          forwardCommandToTab(cmd);
        }
      }
      connectWebSocket();
    }
  } catch (_) {
    isConnected = false;
    updateBadge(false);
  }
}

// ── Incoming Messages (from content.js & popup.js) ───────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'popup_status') {
    findMusicTabs().then((tabs) => {
      sendResponse({
        connected: isConnected,
        hasMusicTab: tabs.length > 0,
        version: EXT_VERSION,
        latestState
      });
    });
    return true; // async response
  }

  if (msg.type === 'popup_reconnect') {
    if (ws) {
      try { ws.close(); } catch (_) {}
      ws = null;
    }
    connectWebSocket();
    ensureInjectedIntoExistingTabs().then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'state') {
    if (sender.tab && sender.tab.id) {
      ytMusicTabId = sender.tab.id;
    }
    latestState = msg;

    if (!sendWS(msg)) {
      connectWebSocket();
      sendViaHTTPFallback(msg);
    }
    sendResponse({ ok: true });
    return;
  }
});

// ── Tab Lifecycle ────────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId === ytMusicTabId) {
    ytMusicTabId = null;
    const remaining = await findMusicTabs();
    if (remaining.length > 0) {
      ytMusicTabId = remaining[0].id;
      ensureInjectedIntoExistingTabs();
    } else {
      latestState = null;
      sendWS({ type: 'no_tab', version: EXT_VERSION });
    }
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url && tab.url.startsWith('https://music.youtube.com/')) {
    ytMusicTabId = tabId;
    ensureInjectedIntoExistingTabs();
  }
});

// ── Keepalive Alarm & Boot ───────────────────────────────────────────────────

chrome.alarms.create('aura-keepalive', { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'aura-keepalive') {
    connectWebSocket();
    const tabs = await findMusicTabs();
    if (isConnected) {
      sendWS({ type: 'heartbeat', version: EXT_VERSION, hasMusicTab: tabs.length > 0 });
    }
  }
});

chrome.runtime.onInstalled.addListener(() => {
  connectWebSocket();
  ensureInjectedIntoExistingTabs();
});

chrome.runtime.onStartup.addListener(() => {
  connectWebSocket();
  ensureInjectedIntoExistingTabs();
});

connectWebSocket();
ensureInjectedIntoExistingTabs();
