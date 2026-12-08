import AppKit
import Foundation
import WebKit

// MARK: - YouTubeMusicEngine
// Runs a persistent, hardware-accelerated WKWebView hosting https://music.youtube.com directly
// inside AURA (preserving Google auth via WKWebsiteDataStore.default()).
// Also powers the real fullscreen synchronized music video layer underneath AURA's transparent UI
// without duplicating video decoding or audio streams.

@MainActor
final class YouTubeMusicEngine: NSObject, WKNavigationDelegate, WKScriptMessageHandler, WKUIDelegate, NSWindowDelegate {
    static let shared = YouTubeMusicEngine()

    private(set) var webView: WKWebView!
    private var hostWindow: NSWindow?
    private weak var backgroundContainerView: NSView?
    private var isStarted = false
    private var isSignedIn = false
    private var videoBackdropVisible = false

    var onStatePayload: ((Data) -> Void)?
    var onLibraryPayload: (([String: Any]) -> Void)?
    var onAuthStateChanged: ((Bool) -> Void)?
    var onHistoryRestored: (([String: Any]) -> Void)?
    var onVideoCaptions: ((String, [[String: Any]]) -> Void)?

    private override init() {
        super.init()
    }

    func start(webRootURL: URL) {
        guard !isStarted else { return }
        isStarted = true

        let config = WKWebViewConfiguration()
        // CRITICAL: Always use persistent .default() data store so Google auth stays preserved across restarts.
        config.websiteDataStore = .default()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let controller = WKUserContentController()
        controller.add(self, name: "auraYTM")

        // Pre-seed YouTube's player quality preference at documentStart so ABR requests 1080p/4K from chunk #1
        let hdSeedJS = """
        (function(){
          try {
            var now = Date.now();
            var exp = now + 2592000000;
            localStorage.setItem('yt-player-quality', JSON.stringify({
              data: JSON.stringify({ quality: 2160, previousQuality: 1080 }),
              expiration: exp,
              creation: now
            }));
            document.cookie = 'wide=1; path=/; domain=.youtube.com; max-age=31536000';
          } catch (_) {}
        })();
        """
        controller.addUserScript(WKUserScript(source: hdSeedJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let bridgeURL = webRootURL.appendingPathComponent("js/ytm-embedded-bridge.js")
        if let bridgeJS = try? String(contentsOf: bridgeURL, encoding: .utf8) {
            let script = WKUserScript(source: bridgeJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            controller.addUserScript(script)
        } else {
            print("AURA: Warning — ytm-embedded-bridge.js not found at \(bridgeURL.path)")
        }

        config.userContentController = controller

        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        self.webView = wv

        // Reusable Sign-In window (shown ONLY when user clicks Sign In / YouTube Music Account).
        // While closed, webView lives fullscreen directly underneath AURA's transparent UI WKWebView:
        // - Keeps WebKit un-throttled so saved Google auth restores automatically on cold launch.
        // - Enables sharp, 60 FPS hardware-decoded fullscreen music video backgrounds with 1 audio source.
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1120, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "YouTube Music — Sign In to AURA"
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.center()
        self.hostWindow = win

        attachToBackgroundContainerIfPossible()

        if let url = URL(string: "https://music.youtube.com/") {
            wv.load(URLRequest(url: url))
        }
        print("AURA: Embedded YouTube Music engine initialized (persistent auth preserved)")
    }

    func attachBackgroundHost(_ containerView: NSView) {
        self.backgroundContainerView = containerView
        if hostWindow?.isVisible != true {
            attachToBackgroundContainerIfPossible()
        }
    }

    private func attachToBackgroundContainerIfPossible() {
        guard isStarted, let wv = webView, let container = backgroundContainerView else { return }
        if wv.superview !== container {
            wv.removeFromSuperview()
            wv.frame = container.bounds
            wv.autoresizingMask = [.width, .height]
            wv.alphaValue = videoBackdropVisible ? 1.0 : 0.001
            container.addSubview(wv, positioned: .below, relativeTo: nil)
        } else {
            wv.frame = container.bounds
            wv.alphaValue = videoBackdropVisible ? 1.0 : 0.001
        }
        sendCommand("setCinemaVideoMode", params: ["enabled": videoBackdropVisible])
    }

    // Smoothly show or hide the sharp fullscreen YouTube Music video layer behind AURA's transparent UI
    func setVideoBackdropVisible(_ visible: Bool) {
        videoBackdropVisible = visible
        guard isStarted, hostWindow?.isVisible != true, let wv = webView else { return }
        if wv.superview === backgroundContainerView {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.55
                wv.animator().alphaValue = visible ? 1.0 : 0.001
            }
        }
        sendCommand("setCinemaVideoMode", params: ["enabled": visible])
    }

    func setPreferMusicVideo(_ prefer: Bool) {
        sendCommand("setPreferMusicVideo", params: ["prefer": prefer])
    }

    // MARK: - Sign-In / Interactive Window

    func showSignInWindow() {
        guard let win = hostWindow, let wv = webView else { return }
        NSApp.presentationOptions = []
        sendCommand("setCinemaVideoMode", params: ["enabled": false])
        wv.removeFromSuperview()
        wv.alphaValue = 1.0
        wv.frame = win.contentView?.bounds ?? NSRect(x: 0, y: 0, width: 1120, height: 760)
        wv.autoresizingMask = [.width, .height]
        win.contentView = wv
        win.level = .floating
        win.center()
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func hideSignInWindow() {
        hostWindow?.orderOut(nil)
        attachToBackgroundContainerIfPossible()
    }

    func windowWillClose(_ notification: Notification) {
        DispatchQueue.main.async { [weak self] in
            self?.attachToBackgroundContainerIfPossible()
        }
    }

    // MARK: - Commands -> Embedded YouTube Music

    func sendCommand(_ command: String, params: [String: Any] = [:]) {
        guard isStarted else { return }
        var payload: [String: Any] = ["command": command]
        for (k, v) in params { payload[k] = v }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__auraYTMCommand && window.__auraYTMCommand(\(json));", completionHandler: nil)
    }

    func requestFreshStartupHistory() {
        sendCommand("fetchRecentHistory")
    }

    func browseLibrary(section: String, query: String = "", browseId: String = "") {
        sendCommand("browseLibrary", params: [
            "section": section,
            "query": query,
            "browseId": browseId
        ])
    }

    func playItem(videoId: String, playlistId: String = "") {
        sendCommand("playItem", params: [
            "videoId": videoId,
            "playlistId": playlistId
        ])
    }

    func openPlaylist(browseId: String, playlistId: String = "") {
        sendCommand("openPlaylist", params: [
            "browseId": browseId,
            "playlistId": playlistId
        ])
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }

        if type == "auth" {
            let signedIn = body["signedIn"] as? Bool ?? false
            let changed = (signedIn != isSignedIn)
            isSignedIn = signedIn
            if changed {
                onAuthStateChanged?(signedIn)
            }
            return
        }

        if type == "recent_history" {
            onHistoryRestored?(body)
            return
        }

        if type == "library_data" {
            onLibraryPayload?(body)
            return
        }

        if type == "video_captions" {
            let vid = body["videoId"] as? String ?? ""
            let cues = body["cues"] as? [[String: Any]] ?? []
            if !vid.isEmpty {
                onVideoCaptions?(vid, cues)
            }
            return
        }

        if type == "state" || type == "connected" {
            var enriched = body
            enriched["transport"] = "embedded"
            if let data = try? JSONSerialization.data(withJSONObject: enriched) {
                onStatePayload?(data)
            }
        }
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let host = webView.url?.host, host.contains("music.youtube.com") {
            sendCommand("setCinemaVideoMode", params: ["enabled": videoBackdropVisible && hostWindow?.isVisible != true])
            sendCommand("getState")
        }
    }
}
