import AppKit
import Foundation

// MARK: - AURA Entry Point

let args = CommandLine.arguments
let startPreview = args.contains("--preview")
let startWindowed = args.contains("--windowed")

var initialMode: DisplayMode? = nil
if let modeIdx = args.firstIndex(of: "--mode"), args.indices.contains(modeIdx + 1) {
    initialMode = DisplayMode(rawValue: args[modeIdx + 1])
}

var screenshotPath: String? = nil
if let snapIdx = args.firstIndex(of: "--screenshot"), args.indices.contains(snapIdx + 1) {
    screenshotPath = args[snapIdx + 1]
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate(
        startPreview: startPreview,
        startWindowed: startWindowed,
        initialMode: initialMode,
        screenshotPath: screenshotPath
    )
    app.delegate = delegate
    app.run()
}
