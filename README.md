# AURA — Cinematic Music Experience for macOS

AURA transforms your MacBook into an interactive, artist-driven liquid-glass music environment synchronized in real time with **YouTube Music** running in Google Chrome.

Built natively for Apple Silicon (macOS 14+) using a hybrid **Swift / AppKit + Metal-accelerated WebKit** architecture with zero third-party Swift dependencies.

---

## Highlights

- **Artist Mode (Default)** — Fullscreen cinematic artist photography or custom video wallpapers, monumental condensed stretched top-center clock (`Antonio` OFL variable typeface), floating translucent left playback queue with edge fades, true interactive 3D Cover Flow carousel, and a floating liquid-glass pill dock.
- **Interactive 3D Cover Flow** — Spring-physics 3D album carousel supporting trackpad two-finger horizontal swipes, mouse wheel scrolling, pointer dragging with inertia, keyboard arrows, and click-to-play queue selection.
- **Cinematic Background Engine** — Dynamically adapts to any artist via public artist portrait APIs with local caching, smooth crossfades, Ken Burns motion, cursor-responsive parallax, film grain, studio vignette, and full support for user-assigned custom photos or looping `.mp4` / `.mov` video wallpapers per **Artist**, **Album**, **Track**, or **Global Default**.
- **Real Bidirectional YouTube Music Integration** — Rebuilt Manifest V3 Chrome Extension (`Extension/`) injecting a `MAIN`-world player bridge (`#movie_player` + `navigator.mediaSession` + queue extractor) over a dual **WebSocket (`127.0.0.1:26542`) + HTTP fallback (`127.0.0.1:26543`)** local bridge.
- **Five Cohesive Display Modes**:
  1. **Artist** (`1`) — Monumental clock, floating queue, 3D Cover Flow, cinematic artist backdrop, and pill dock.
  2. **Cover Flow** (`2`) — Expansive 3D carousel stage with larger artwork and pagination dots.
  3. **Lyrics** (`3`) — Synchronized lyrics powered by [LRCLIB](https://lrclib.net) with active-line glow, blur depth, auto-scroll, and click-to-seek.
  4. **Visualizer** (`4`) — Real-time `AVAudioEngine` + Accelerate `vDSP` FFT audio-reactive visualizer (strictly driven by real audio capture; never fabricates fake beat animation when inactive).
  5. **Ambient** (`5`) — Pure fullscreen wallpaper, monumental clock, minimal now-playing badge, and auto-fading controls.
- **Native macOS Integration** — Borderless immersive fullscreen (auto-hides Menu Bar & Dock), `Esc` to exit, menu bar status item, multi-monitor display selection, Launch at Login (`SMAppService`), configurable inactivity auto-activation, and persistent preferences.

---

## Architecture

```
YouTube Music (music.youtube.com in Chrome)
       │  MAIN-world bridge (#movie_player + MediaSession + queue DOM/state)
       ▼
AURA Chrome Extension v3 (Extension/)
       │  WebSocket ws://127.0.0.1:26542  (+ HTTP POST fallback :26543/api/state)
       ▼
AURA Native macOS App (Swift / AppKit)
       ├─ LocalBridgeServer     — Loopback WS + Range-capable HTTP UI/media server
       ├─ ArtistMediaService    — Dynamic artist portrait cache + custom photo/video rules
       ├─ ColorPaletteEngine    — Dominant/vibrant/ambient glass palette extraction
       ├─ LyricsService         — LRCLIB synced lyrics + disk cache
       ├─ AudioCaptureService   — Optional AVAudioEngine + vDSP FFT spectrum analyzer
       └─ ImmersiveWindow       — Borderless fullscreen NSWindow + Metal-backed WKWebView
```

---

## Setup & Installation

### 1. Build `AURA.app`

Requires macOS 14+ and Xcode Command Line Tools (`xcode-select --install`). No full Xcode.app installation or Node.js runtime is required.

```bash
./scripts/build_app.sh
open AURA.app
```

Useful launch flags:
- `AURA.app/Contents/MacOS/AURA` — Launch directly in immersive borderless fullscreen (production mode).
- `AURA.app/Contents/MacOS/AURA --windowed` — Launch in a 1440×900 resizable window.
- `AURA.app/Contents/MacOS/AURA --preview` — Launch with the clearly labeled Showcase Preview enabled to evaluate the visual experience without active playback.

### 2. Install / Reload the Chrome Extension

1. Open `chrome://extensions` in Google Chrome (or any Chromium browser).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the `Extension/` folder inside this repository (or click **Reload** if updating from an older version).
4. Open [music.youtube.com](https://music.youtube.com) and start playing any track. The extension automatically injects into already-open YouTube Music tabs and syncs track info, high-res artwork, progress, volume, shuffle/repeat, and queue state to AURA.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `1` – `5` | Switch display modes (Artist, Cover Flow, Lyrics, Visualizer, Ambient) |
| `Space` | Play / Pause |
| `←` / `→` | Navigate 3D Cover Flow & switch tracks |
| `Q` | Toggle floating playback queue |
| `L` | Toggle Lyrics mode |
| `F` | Toggle immersive borderless fullscreen |
| `Esc` | Close drawer / Exit fullscreen |
| `⌘,` | Open AURA Studio (Backgrounds, Setup & Preferences) |

---

## Customizing Backgrounds

Click the **Settings / Gear** button on the dock (or press `⌘,`, or click the top-right background source pill) to open **AURA Studio**:

- Assign any local image (`.jpg`, `.png`, `.webp`, `.heic`, `.gif`) or looping video (`.mp4`, `.mov`, `.m4v`, `.webm`) to the current **Artist**, **Album**, **Track**, or **Global Default**.
- Toggle cursor parallax, subtle film grain, ambient edge illumination, 24-hour clock, reduced motion, Launch at Login, and inactivity auto-activation.
- Toggle **Live Audio Capture (FFT)** to drive Visualizer Mode and edge lighting with real system/microphone audio (macOS will request audio input permission; for direct desktop loopback audio, route via an audio device such as BlackHole).

---

## Verification

Run the end-to-end local bridge verification script (tests HTTP health, HTTP 206 Range streaming, RFC 6455 WebSocket handshake, live state ingestion, HTTP fallback, dynamic artist photo caching, and lyrics caching):

```bash
python3 scripts/test_bridge.py
```

---

## Privacy & Licensing

- All local communication is strictly bound to `127.0.0.1` (ports `26542` and `26543`).
- AURA never asks for your Google password and never reads authentication cookies.
- Bundled clock typeface: **Antonio** (`Sources/AURA/Resources/web/fonts/Antonio-Variable.ttf`), licensed under the SIL Open Font License 1.1 (`OFL.txt`).
- Project license: MIT — see [LICENSE](LICENSE).
