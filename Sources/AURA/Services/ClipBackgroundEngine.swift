import AppKit
import Foundation
import WebKit

// MARK: - ClipBackgroundEngine
// Dedicated, strictly-muted companion YouTube clip player layered directly behind AURA's
// transparent UI WKWebView. Activates automatically whenever the playing track on YouTube Music
// has no native Music Video stream, giving virtually every song a sharp 1080p/4K fullscreen clip
// (official MV, official visualizer, live performance, or artist music video) with zero audio leak,
// zero black flashes, and automatic fallback to the next candidate on ads/static images/errors.

@MainActor
final class ClipBackgroundEngine: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    static let shared = ClipBackgroundEngine()

    private(set) var webView: WKWebView?
    private weak var containerView: NSView?
    private weak var topUIView: NSView?

    private var isStarted = false
    private var isClipVisible = false
    private var isAdBlocked = false
    private var currentTrackId = ""
    private var currentTrackDuration: Double = 0
    private var isPlaying = true
    private var latestTrackTime: Double = 0

    private var candidates: [ClipCandidate] = []
    private var candidateIndex = 0
    private var activeCandidate: ClipCandidate?
    private var candidateTimeoutTimer: Timer?
    private var lastSyncedAt: TimeInterval = 0

    var onClipVisibilityChanged: ((Bool, ClipCandidate?) -> Void)?

    private override init() {
        super.init()
    }

    func start(webRootURL: URL) {
        guard !isStarted else { return }
        isStarted = true

        let config = WKWebViewConfiguration()
        // Share default data store so authenticated YouTube / YouTube Premium sessions work
        // seamlessly without Error 150 embed blocks or extra sign-in prompts.
        config.websiteDataStore = .default()
        config.mediaTypesRequiringUserActionForPlayback = []

        let controller = WKUserContentController()
        controller.add(self, name: "auraClip")

        let bridgeURL = webRootURL.appendingPathComponent("js/clip-background-bridge.js")
        if let js = try? String(contentsOf: bridgeURL, encoding: .utf8) {
            let startScript = WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            let endScript = WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            controller.addUserScript(startScript)
            controller.addUserScript(endScript)
        }
        config.userContentController = controller

        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"
        wv.navigationDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        wv.alphaValue = 0.001
        self.webView = wv

        attachToHostIfReady()
    }

    func attachBackgroundHost(_ container: NSView, below topView: NSView) {
        self.containerView = container
        self.topUIView = topView
        attachToHostIfReady()
    }

    private func attachToHostIfReady() {
        guard isStarted, let wv = webView, let container = containerView else { return }
        if wv.superview !== container {
            wv.removeFromSuperview()
            wv.frame = container.bounds
            wv.autoresizingMask = [.width, .height]
            wv.alphaValue = isClipVisible ? 1.0 : 0.001
            if let top = topUIView, top.superview === container {
                container.addSubview(wv, positioned: .below, relativeTo: top)
            } else {
                container.addSubview(wv, positioned: .below, relativeTo: nil)
            }
        }
    }

    // MARK: - Playback & Candidate Lifecycle

    func loadCandidates(
        _ list: [ClipCandidate],
        forTrackId trackId: String,
        trackDuration: Double,
        currentTime: Double,
        isPlaying: Bool
    ) {
        guard isStarted else { return }
        self.currentTrackId = trackId
        self.currentTrackDuration = trackDuration
        self.latestTrackTime = currentTime
        self.isPlaying = isPlaying
        self.candidates = list
        self.candidateIndex = 0
        self.isAdBlocked = false

        guard !list.isEmpty else {
            stopAndHide()
            return
        }

        // If already playing this exact candidate cleanly, just sync playback without reloading!
        if let active = activeCandidate, active.videoId == list[0].videoId, isClipVisible {
            syncPlayback(isPlaying: isPlaying, currentTime: currentTime, forceSeek: false)
            return
        }

        setLayerVisible(false, notify: true)
        loadCurrentCandidate()
    }

    func stopAndHide() {
        candidateTimeoutTimer?.invalidate()
        candidateTimeoutTimer = nil
        candidates = []
        candidateIndex = 0
        activeCandidate = nil
        isAdBlocked = false
        setLayerVisible(false, notify: true)

        if let wv = webView {
            sendCommand("setPlaying", params: ["isPlaying": false])
            if wv.url?.absoluteString != "about:blank" {
                wv.loadHTMLString("<html><body style='background:transparent'></body></html>", baseURL: nil)
            }
        }
    }

    func syncPlayback(isPlaying: Bool, currentTime: Double, forceSeek: Bool = false) {
        self.isPlaying = isPlaying
        self.latestTrackTime = currentTime
        guard activeCandidate != nil, webView != nil else { return }

        sendCommand("setPlaying", params: ["isPlaying": isPlaying])

        // Sync timeline only when playing the exact track's official MV/visualizer with close duration
        if let cand = activeCandidate, cand.kind.shouldSyncTimestamp {
            let durClose = currentTrackDuration > 20 && cand.durationSeconds > 20 &&
                abs(cand.durationSeconds - currentTrackDuration) <= 18
            if durClose {
                let now = Date().timeIntervalSince1970
                if forceSeek || (now - lastSyncedAt) >= 4.0 {
                    lastSyncedAt = now
                    sendCommand("syncTime", params: ["currentTime": currentTime, "force": forceSeek])
                }
            }
        }
    }

    private func loadCurrentCandidate() {
        candidateTimeoutTimer?.invalidate()
        guard let wv = webView, candidates.indices.contains(candidateIndex) else {
            activeCandidate = nil
            setLayerVisible(false, notify: true)
            return
        }

        let cand = candidates[candidateIndex]
        activeCandidate = cand
        isAdBlocked = false

        // Keep WebView at full opacity while loading behind uiWebView's opaque blurred album stage
        // so WebKit never occlusion-throttles YouTube's ABR down to 360p!
        wv.alphaValue = 1.0

        let startSec = computeInitialStart(for: cand)
        let urlStr = "https://www.youtube.com/watch?v=\(cand.videoId)&t=\(Int(startSec))s"
        if let url = URL(string: urlStr) {
            wv.load(URLRequest(url: url))
        }

        // If candidate fails to become ready (e.g., stuck ad, geo-block, network stall) within 10s, try next!
        let expectedId = cand.videoId
        let expectedTrack = currentTrackId
        candidateTimeoutTimer = Timer.scheduledTimer(withTimeInterval: 10.5, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self,
                      self.currentTrackId == expectedTrack,
                      self.activeCandidate?.videoId == expectedId,
                      !self.isClipVisible else { return }
                self.advanceToNextCandidate()
            }
        }
    }

    private func computeInitialStart(for cand: ClipCandidate) -> Double {
        if cand.kind.shouldSyncTimestamp {
            let durClose = currentTrackDuration > 20 && cand.durationSeconds > 20 &&
                abs(cand.durationSeconds - currentTrackDuration) <= 18
            if durClose {
                return max(0, latestTrackTime)
            }
        }
        // For artist clips or mismatched durations, skip black intro logos/title cards
        if cand.durationSeconds > 60 {
            return min(24.0, cand.durationSeconds * 0.14)
        }
        return 8.0
    }

    private func advanceToNextCandidate() {
        candidateTimeoutTimer?.invalidate()
        candidateIndex += 1
        if candidates.indices.contains(candidateIndex) {
            setLayerVisible(false, notify: true)
            loadCurrentCandidate()
        } else {
            activeCandidate = nil
            setLayerVisible(false, notify: true)
        }
    }

    private func setLayerVisible(_ visible: Bool, notify: Bool) {
        let changed = (visible != isClipVisible)
        isClipVisible = visible

        if let wv = webView {
            // Keep alpha at 1.0 while actively loading/playing a companion clip (masked cleanly by uiWebView's
            // opaque .bg-stage until clip_ready) so WebKit never occlusion-throttles ABR down to 360p!
            let targetAlpha: CGFloat = (visible || activeCandidate != nil) ? 1.0 : 0.001
            wv.alphaValue = targetAlpha
        }

        if notify && (changed || visible) {
            onClipVisibilityChanged?(visible, visible ? activeCandidate : nil)
        }
    }

    private func sendCommand(_ command: String, params: [String: Any] = [:]) {
        guard let wv = webView,
              let data = try? JSONSerialization.data(withJSONObject: params),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__auraClipCommand && window.__auraClipCommand(\"\(command)\", \(json));"
        wv.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let cand = activeCandidate else { return }
        let startSec = computeInitialStart(for: cand)
        let loopStart = cand.durationSeconds > 50 ? 14.0 : 4.0
        sendCommand("configure", params: [
            "initialStartSec": startSec,
            "loopStartSec": loopStart,
            "isPlaying": isPlaying
        ])
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }
        let vid = body["videoId"] as? String ?? ""
        guard let active = activeCandidate, vid.isEmpty || vid == active.videoId else { return }

        switch type {
        case "clip_ready":
            candidateTimeoutTimer?.invalidate()
            guard !isAdBlocked else { return }
            setLayerVisible(true, notify: true)

        case "clip_ad":
            let isAd = body["isAd"] as? Bool ?? false
            isAdBlocked = isAd
            if isAd {
                setLayerVisible(false, notify: true)
            }

        case "clip_failed":
            advanceToNextCandidate()

        default:
            break
        }
    }
}
