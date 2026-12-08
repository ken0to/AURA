import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

// MARK: - ImmersiveWindow
// Custom borderless-capable NSWindow with reliable key focus and Escape-to-exit behavior.

final class ImmersiveWindow: NSWindow {
    var onEscapePressed: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        onEscapePressed?()
    }
}

// MARK: - ImmersiveWindowController
// Hosts the hardware-accelerated WKWebView visual engine inside a borderless immersive macOS window,
// manages true fullscreen presentation (hiding Dock & Menu Bar), multi-monitor targeting,
// native file pickers for custom wallpapers/videos, and Swift <-> JS messaging.

@MainActor
final class ImmersiveWindowController: NSObject, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private(set) var window: ImmersiveWindow!
    private var webView: WKWebView!
    private var isImmersiveFullscreen = false
    private var savedWindowedFrame: NSRect?
    private var targetScreenIndex: Int = 0
    private var webLoaded = false
    private var pendingSnapshot: String?

    init(startFullscreen: Bool, initialScreenIndex: Int = 0) {
        self.targetScreenIndex = initialScreenIndex
        super.init()
        setupWindow(startFullscreen: startFullscreen)
        setupBindings()
    }

    private func targetScreen() -> NSScreen {
        let screens = NSScreen.screens
        if screens.indices.contains(targetScreenIndex) {
            return screens[targetScreenIndex]
        }
        return NSScreen.main ?? screens[0]
    }

    private func setupWindow(startFullscreen: Bool) {
        let screen = targetScreen()
        let initialRect = startFullscreen
            ? screen.frame
            : centeredWindowedRect(on: screen)

        let style: NSWindow.StyleMask = startFullscreen
            ? [.borderless, .fullSizeContentView]
            : [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]

        let win = ImmersiveWindow(
            contentRect: initialRect,
            styleMask: style,
            backing: .buffered,
            defer: false
        )
        win.title = "AURA"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.backgroundColor = NSColor(red: 0.035, green: 0.032, blue: 0.055, alpha: 1.0)
        win.isOpaque = true
        win.hasShadow = true
        win.isMovableByWindowBackground = false
        win.delegate = self
        win.collectionBehavior = [.fullScreenAuxiliary, .managed]
        win.onEscapePressed = { [weak self] in
            self?.handleEscape()
        }

        // Configure hardware-accelerated WKWebView
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        contentController.add(self, name: "aura")
        config.userContentController = contentController
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let wv = WKWebView(frame: win.contentView?.bounds ?? initialRect, configuration: config)
        wv.autoresizingMask = [.width, .height]
        wv.navigationDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        wv.allowsMagnification = false

        let container = NSView(frame: initialRect)
        container.autoresizingMask = [.width, .height]
        wv.frame = container.bounds
        container.addSubview(wv)

        win.contentView = container
        self.window = win
        self.webView = wv
        YouTubeMusicEngine.shared.attachBackgroundHost(container)
        ClipBackgroundEngine.shared.attachBackgroundHost(container, below: wv)
        self.isImmersiveFullscreen = startFullscreen
        AppStore.shared.isFullscreen = startFullscreen

        if startFullscreen {
            applyImmersivePresentation(true, on: screen)
        }
    }

    private func centeredWindowedRect(on screen: NSScreen) -> NSRect {
        let vf = screen.visibleFrame
        let w = min(1440.0, vf.width * 0.94)
        let h = min(900.0, vf.height * 0.92)
        let x = vf.origin.x + (vf.width - w) / 2.0
        let y = vf.origin.y + (vf.height - h) / 2.0
        return NSRect(x: x, y: y, width: w, height: h)
    }

    private func setupBindings() {
        AppStore.shared.onSnapshotReady = { [weak self] json in
            self?.pushSnapshotToWeb(json)
        }
        AppStore.shared.onSpectrumReady = { [weak self] json in
            self?.pushSpectrumToWeb(json)
        }
        AppStore.shared.onLibraryReady = { [weak self] json in
            self?.pushLibraryToWeb(json)
        }
    }

    func loadUI() {
        let url = URL(string: "http://127.0.0.1:\(ArtistMediaService.httpPort)/ui/index.html")!
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    // MARK: - Presentation & Multi-Monitor

    func show(fullscreen: Bool) {
        if fullscreen {
            enterImmersiveFullscreen()
        } else {
            exitImmersiveFullscreen(keepVisible: true)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func moveToScreen(index: Int) {
        targetScreenIndex = index
        let screen = targetScreen()
        if isImmersiveFullscreen {
            window.setFrame(screen.frame, display: true)
        } else {
            window.setFrame(centeredWindowedRect(on: screen), display: true, animate: true)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func toggleFullscreen() {
        if isImmersiveFullscreen {
            exitImmersiveFullscreen(keepVisible: true)
        } else {
            enterImmersiveFullscreen()
        }
    }

    func enterImmersiveFullscreen() {
        let screen = targetScreen()
        if !isImmersiveFullscreen {
            savedWindowedFrame = window.frame
        }
        isImmersiveFullscreen = true
        AppStore.shared.isFullscreen = true

        window.styleMask = [.borderless, .fullSizeContentView]
        window.level = .floating
        window.setFrame(screen.frame, display: true)
        applyImmersivePresentation(true, on: screen)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        AppStore.shared.pushSnapshot()
    }

    func exitImmersiveFullscreen(keepVisible: Bool) {
        isImmersiveFullscreen = false
        AppStore.shared.isFullscreen = false

        applyImmersivePresentation(false, on: targetScreen())
        window.level = .normal
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true

        if keepVisible {
            let rect = savedWindowedFrame ?? centeredWindowedRect(on: targetScreen())
            window.setFrame(rect, display: true)
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else {
            window.orderOut(nil)
        }
        AppStore.shared.pushSnapshot()
    }

    private func applyImmersivePresentation(_ immersive: Bool, on screen: NSScreen) {
        if immersive {
            NSApp.presentationOptions = [.hideDock, .hideMenuBar]
            window.level = .mainMenu + 1
            window.setFrame(screen.frame, display: true)
        } else {
            NSApp.presentationOptions = []
            window.level = .normal
        }
    }

    private func handleEscape() {
        if isImmersiveFullscreen {
            exitImmersiveFullscreen(keepVisible: true)
        } else {
            window.orderOut(nil)
        }
    }

    func openCustomizerDrawer() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView.evaluateJavaScript("window.AURA_OPEN_CUSTOMIZER && window.AURA_OPEN_CUSTOMIZER();", completionHandler: nil)
    }

    func openLibraryModal() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView.evaluateJavaScript("window.AURA_OPEN_LIBRARY && window.AURA_OPEN_LIBRARY();", completionHandler: nil)
    }

    func setRenderActive(_ active: Bool) {
        guard webLoaded else { return }
        webView.evaluateJavaScript("window.AURA_SET_ACTIVE && window.AURA_SET_ACTIVE(\(active ? "true" : "false"));", completionHandler: nil)
    }

    // MARK: - Window Snapshot Helper (for QA verification)

    func captureWindowSnapshot(to path: String, completion: @escaping (Bool) -> Void) {
        let cfg = WKSnapshotConfiguration()
        cfg.rect = webView.bounds
        webView.takeSnapshot(with: cfg) { image, error in
            guard let image, error == nil,
                  let tiff = image.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:]) else {
                completion(false)
                return
            }
            do {
                try png.write(to: URL(fileURLWithPath: path))
                completion(true)
            } catch {
                completion(false)
            }
        }
    }

    // MARK: - NSWindowDelegate

    func windowWillClose(_ notification: Notification) {
        if isImmersiveFullscreen {
            applyImmersivePresentation(false, on: targetScreen())
            isImmersiveFullscreen = false
            AppStore.shared.isFullscreen = false
        }
    }

    func windowDidResignKey(_ notification: Notification) {
        // Restore Dock/MenuBar if user Cmd-Tabs away from borderless immersive mode
        if isImmersiveFullscreen {
            NSApp.presentationOptions = []
            window.level = .normal
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        if isImmersiveFullscreen {
            NSApp.presentationOptions = [.hideDock, .hideMenuBar]
            window.level = .mainMenu + 1
        }
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webLoaded = true
        let initial = pendingSnapshot ?? AppStore.shared.buildSnapshotJSON()
        pendingSnapshot = nil
        pushSnapshotToWeb(initial)
    }

    // MARK: - Swift -> JS Push

    private func pushSnapshotToWeb(_ json: String) {
        guard webLoaded else {
            pendingSnapshot = json
            return
        }
        let script = "window.AURA_RECEIVE && window.AURA_RECEIVE(\(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func pushSpectrumToWeb(_ json: String) {
        guard webLoaded else { return }
        let script = "window.AURA_SPECTRUM && window.AURA_SPECTRUM(\(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private func pushLibraryToWeb(_ json: String) {
        guard webLoaded else { return }
        let script = "window.AURA_LIBRARY && window.AURA_LIBRARY(\(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: - JS -> Swift Message Handler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "ready":
            webLoaded = true
            pushSnapshotToWeb(AppStore.shared.buildSnapshotJSON())

        case "playback":
            if let command = body["command"] as? String {
                let params = body["params"] as? [String: Any] ?? [:]
                AppStore.shared.sendPlaybackCommand(command, params: params)
            }

        case "setMode":
            if let raw = body["mode"] as? String, let mode = DisplayMode(rawValue: raw) {
                AppStore.shared.setDisplayMode(mode)
            }

        case "toggleFullscreen":
            toggleFullscreen()

        case "exitFullscreen":
            handleEscape()

        case "updatePref":
            if let patch = body["patch"] as? [String: Any] {
                AppStore.shared.updatePreferences(patch)
            }

        case "togglePreviewMode":
            let enable = body["enable"] as? Bool ?? !AppStore.shared.isPreviewMode
            Task { await AppStore.shared.enablePreviewMode(enable) }

        case "pickBackground":
            let scopeRaw = body["scope"] as? String ?? "artist"
            let key = body["key"] as? String ?? ""
            let scope = BackgroundScope(rawValue: scopeRaw) ?? .artist
            presentBackgroundPicker(scope: scope, key: key)

        case "removeBackground":
            if let id = body["id"] as? String {
                Task { await AppStore.shared.removeCustomBackground(id: id) }
            }

        case "revealExtensionFolder":
            let path = AppStore.shared.extensionFolderPath()
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])

        case "openExternalURL":
            if let str = body["url"] as? String, let url = URL(string: str) {
                NSWorkspace.shared.open(url)
            }

        case "openYTMSignIn":
            YouTubeMusicEngine.shared.showSignInWindow()

        case "browseLibrary":
            let section = body["section"] as? String ?? "liked"
            let query = body["query"] as? String ?? ""
            let browseId = body["browseId"] as? String ?? ""
            AppStore.shared.browseLibrary(section: section, query: query, browseId: browseId)

        case "playLibraryItem":
            let videoId = body["videoId"] as? String ?? ""
            let playlistId = body["playlistId"] as? String ?? ""
            let title = body["title"] as? String ?? ""
            let artist = body["artist"] as? String ?? ""
            let artworkUrl = body["artworkUrl"] as? String ?? ""
            AppStore.shared.playFromLibrary(
                videoId: videoId,
                playlistId: playlistId,
                title: title,
                artist: artist,
                artworkUrl: artworkUrl
            )

        case "retryLoad":
            AppStore.shared.retryPendingTrack()

        case "openLibraryPlaylist":
            let browseId = body["browseId"] as? String ?? ""
            let playlistId = body["playlistId"] as? String ?? ""
            AppStore.shared.openLibraryPlaylist(browseId: browseId, playlistId: playlistId)

        default:
            break
        }
    }

    private func presentBackgroundPicker(scope: BackgroundScope, key: String) {
        let wasImmersive = isImmersiveFullscreen
        if wasImmersive {
            NSApp.presentationOptions = []
            window.level = .normal
        }

        let panel = NSOpenPanel()
        panel.title = "Choose Background Image or Video for \(scope.rawValue.capitalized)"
        panel.message = scope == .global
            ? "Select an image or video wallpaper for AURA."
            : "Assign a custom photo or video wallpaper to \"\(key)\"."
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [
            .image, .jpeg, .png, .webP, .heic, .gif,
            .movie, .mpeg4Movie, .quickTimeMovie
        ]

        panel.beginSheetModal(for: window) { [weak self] response in
            Task { @MainActor in
                if response == .OK, let url = panel.url {
                    await AppStore.shared.assignCustomBackground(scope: scope, key: key, fileURL: url)
                }
                if wasImmersive, let self {
                    self.applyImmersivePresentation(true, on: self.targetScreen())
                }
            }
        }
    }
}
