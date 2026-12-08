import AppKit
import Foundation

// MARK: - AppDelegate
// Manages macOS menu bar status item, display selection, inactivity auto-activation,
// local/global shortcuts, and application lifecycle.

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    var windowController: ImmersiveWindowController?
    private var statusItem: NSStatusItem?
    private var inactivityTimer: Timer?
    private var modeMenuItems: [DisplayMode: NSMenuItem] = [:]

    let startPreview: Bool
    let startWindowed: Bool
    let initialMode: DisplayMode?
    let screenshotPath: String?

    init(startPreview: Bool, startWindowed: Bool, initialMode: DisplayMode?, screenshotPath: String?) {
        self.startPreview = startPreview
        self.startWindowed = startWindowed
        self.initialMode = initialMode
        self.screenshotPath = screenshotPath
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)

        if let initialMode {
            AppStore.shared.displayMode = initialMode
        }

        let webRoot = resolveWebRootURL()
        print("AURA: Serving web UI from \(webRoot.path)")

        AppStore.shared.start(webRootURL: webRoot, initialPreview: startPreview)
        AppStore.shared.onMenuSyncNeeded = { [weak self] in
            self?.syncMenuStates()
        }

        setupMenuBar()
        setupAppMainMenu()

        let controller = ImmersiveWindowController(startFullscreen: !startWindowed)
        self.windowController = controller

        // Give local HTTP server a brief moment to bind before loading UI
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            controller.loadUI()
            controller.show(fullscreen: !self.startWindowed)

            if let screenshotPath = self.screenshotPath {
                // Autonomous visual QA capture after artist artwork & animations settle
                DispatchQueue.main.asyncAfter(deadline: .now() + 4.5) {
                    controller.captureWindowSnapshot(to: screenshotPath) { ok in
                        print("AURA: Snapshot \(ok ? "saved" : "failed") -> \(screenshotPath)")
                        NSApp.terminate(nil)
                    }
                }
            }
        }

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppHidden),
            name: NSApplication.didHideNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppUnhidden),
            name: NSApplication.didUnhideNotification,
            object: nil
        )

        startInactivityMonitor()
    }

    @objc private func handleAppHidden() {
        windowController?.setRenderActive(false)
        ClipBackgroundEngine.shared.syncPlayback(isPlaying: false, currentTime: AppStore.shared.playback.currentTime)
    }

    @objc private func handleAppUnhidden() {
        windowController?.setRenderActive(true)
        ClipBackgroundEngine.shared.syncPlayback(
            isPlaying: AppStore.shared.playback.isPlaying,
            currentTime: AppStore.shared.playback.currentTime,
            forceSeek: true
        )
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        NSApp.presentationOptions = []
        AudioCaptureService.shared.stop()
        SystemVolumeService.shared.stop()
    }

    // MARK: - Resolve Bundled Web Resources

    private func resolveWebRootURL() -> URL {
        let fm = FileManager.default
        let exeDir = Bundle.main.executableURL?.deletingLastPathComponent()
        let candidates: [URL?] = [
            Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true),
            Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/web", isDirectory: true),
            exeDir?.appendingPathComponent("AURA_AURA.bundle/Contents/Resources/web", isDirectory: true),
            exeDir?.appendingPathComponent("AURA_AURA.bundle/web", isDirectory: true),
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("Sources/AURA/Resources/web", isDirectory: true),
            URL(fileURLWithPath: NSHomeDirectory() + "/Desktop/AURA/Sources/AURA/Resources/web", isDirectory: true)
        ]

        for candidate in candidates {
            if let url = candidate,
               fm.fileExists(atPath: url.appendingPathComponent("index.html").path) {
                return url
            }
        }

        return URL(fileURLWithPath: NSHomeDirectory() + "/Desktop/AURA/Sources/AURA/Resources/web", isDirectory: true)
    }

    // MARK: - Menu Bar

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        guard let button = statusItem?.button else { return }
        button.image = NSImage(systemSymbolName: "waveform", accessibilityDescription: "AURA")
        button.image?.isTemplate = true
        rebuildStatusMenu()
    }

    private func rebuildStatusMenu() {
        let menu = NSMenu()

        let openFS = NSMenuItem(title: "Open AURA Fullscreen", action: #selector(openFullscreen), keyEquivalent: "o")
        openFS.keyEquivalentModifierMask = [.command, .shift]
        openFS.target = self
        menu.addItem(openFS)

        let openWin = NSMenuItem(title: "Open AURA Windowed", action: #selector(openWindowed), keyEquivalent: "")
        openWin.target = self
        menu.addItem(openWin)

        menu.addItem(.separator())

        // Display Modes
        let modesMenu = NSMenu()
        modeMenuItems.removeAll()
        for mode in DisplayMode.allCases {
            let item = NSMenuItem(title: mode.title, action: #selector(selectMode(_:)), keyEquivalent: mode.keyEquivalent)
            item.representedObject = mode
            item.target = self
            item.state = AppStore.shared.displayMode == mode ? .on : .off
            modesMenu.addItem(item)
            modeMenuItems[mode] = item
        }
        let modesParent = NSMenuItem(title: "Display Mode", action: nil, keyEquivalent: "")
        modesParent.submenu = modesMenu
        menu.addItem(modesParent)

        // Multi-monitor display selector
        let displaysMenu = NSMenu()
        for (idx, screen) in NSScreen.screens.enumerated() {
            let title = "\(screen.localizedName) (\(Int(screen.frame.width))×\(Int(screen.frame.height)))"
            let item = NSMenuItem(title: title, action: #selector(selectDisplay(_:)), keyEquivalent: "")
            item.tag = idx
            item.target = self
            displaysMenu.addItem(item)
        }
        let displaysParent = NSMenuItem(title: "Display Screen", action: nil, keyEquivalent: "")
        displaysParent.submenu = displaysMenu
        menu.addItem(displaysParent)

        menu.addItem(.separator())

        let libraryItem = NSMenuItem(title: "Library & Search…", action: #selector(openLibrary), keyEquivalent: "k")
        libraryItem.target = self
        menu.addItem(libraryItem)

        let signInItem = NSMenuItem(title: "YouTube Music Account / Sign In…", action: #selector(openYTMSignIn), keyEquivalent: "")
        signInItem.target = self
        menu.addItem(signInItem)

        let customize = NSMenuItem(title: "Customize & Settings…", action: #selector(openCustomizer), keyEquivalent: ",")
        customize.target = self
        menu.addItem(customize)

        let extItem = NSMenuItem(title: "Reveal Chrome Extension Folder", action: #selector(revealExtension), keyEquivalent: "")
        extItem.target = self
        menu.addItem(extItem)

        let previewItem = NSMenuItem(title: "Toggle Showcase Preview", action: #selector(togglePreview), keyEquivalent: "")
        previewItem.target = self
        previewItem.state = AppStore.shared.isPreviewMode ? .on : .off
        menu.addItem(previewItem)

        menu.addItem(.separator())

        let quit = NSMenuItem(title: "Quit AURA", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(quit)

        statusItem?.menu = menu
    }

    private func setupAppMainMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)

        let appMenu = NSMenu(title: "AURA")
        let prefs = NSMenuItem(title: "Customize & Settings…", action: #selector(openCustomizer), keyEquivalent: ",")
        prefs.target = self
        appMenu.addItem(prefs)
        appMenu.addItem(.separator())
        appMenu.addItem(NSMenuItem(title: "Hide AURA", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"))
        appMenu.addItem(NSMenuItem(title: "Quit AURA", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        appItem.submenu = appMenu

        NSApp.mainMenu = mainMenu
    }

    private func syncMenuStates() {
        for (mode, item) in modeMenuItems {
            item.state = AppStore.shared.displayMode == mode ? .on : .off
        }
    }

    // MARK: - Menu Actions

    @objc private func openFullscreen() {
        windowController?.show(fullscreen: true)
    }

    @objc private func openWindowed() {
        windowController?.show(fullscreen: false)
    }

    @objc private func selectMode(_ sender: NSMenuItem) {
        guard let mode = sender.representedObject as? DisplayMode else { return }
        AppStore.shared.setDisplayMode(mode)
        windowController?.show(fullscreen: AppStore.shared.isFullscreen)
    }

    @objc private func selectDisplay(_ sender: NSMenuItem) {
        windowController?.moveToScreen(index: sender.tag)
    }

    @objc private func openLibrary() {
        windowController?.openLibraryModal()
    }

    @objc private func openYTMSignIn() {
        YouTubeMusicEngine.shared.showSignInWindow()
    }

    @objc private func openCustomizer() {
        windowController?.openCustomizerDrawer()
    }

    @objc private func revealExtension() {
        let path = AppStore.shared.extensionFolderPath()
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    @objc private func togglePreview() {
        Task {
            await AppStore.shared.enablePreviewMode(!AppStore.shared.isPreviewMode)
            rebuildStatusMenu()
        }
    }

    // MARK: - Inactivity Auto-Activation

    private func startInactivityMonitor() {
        inactivityTimer = Timer.scheduledTimer(withTimeInterval: 10.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.checkInactivity()
            }
        }
    }

    private func checkInactivity() {
        let prefs = AppStore.shared.preferences
        guard prefs.autoActivateOnIdle else { return }
        let threshold = max(60.0, prefs.idleMinutes * 60.0)
        let mouseIdle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .mouseMoved)
        let keyIdle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
        let idle = min(mouseIdle, keyIdle)
        if idle >= threshold && !(windowController?.window.isVisible ?? false) {
            windowController?.show(fullscreen: true)
        }
    }
}
