import AppKit
import Foundation
import ServiceManagement

// MARK: - AppStore
// Single @MainActor source of truth coordinating:
// - Authoritative startup restoration (zero stale Don Toliver Chrome hijacking, persistent Google auth preserved)
// - Monotonic request generations (prevents stale async fetches from overwriting newer tracks)
// - Fullscreen music video vs. artist portrait vs. album fallback hierarchy
// - Real track loading transition state (with actionable retry on timeout)
// - Synchronized lyrics (LRCLIB), color palettes, real audio FFT, and persistent preferences.

@MainActor
final class AppStore {
    static let shared = AppStore()

    var playback = PlaybackState()
    var loading = LoadingTrackState.idle
    var queue: [QueueItem] = []
    var displayMode: DisplayMode = .cinematic
    var palette: ColorPalette = .default
    var background: BackgroundAsset = .default
    var customMappings: [CustomBackgroundMapping] = []
    var lyrics: LyricsPayload = .empty
    var connection: ConnectionInfo = .initializing
    var audio: AudioReactiveState = .inactive
    var preferences: UserPreferences = UserPreferences()
    var isPreviewMode: Bool = false
    var isFullscreen: Bool = false
    var videoBackgroundActive: Bool = false

    var onSnapshotReady: ((String) -> Void)?
    var onSpectrumReady: ((String) -> Void)?
    var onLibraryReady: ((String) -> Void)?
    var onMenuSyncNeeded: (() -> Void)?

    private var bridgeServer: LocalBridgeServer?
    private var activeTransport: String = "embedded"
    private var embeddedSignedIn: Bool = false
    private var hasFreshLiveSession: Bool = false
    private var didRequestStartupHistory: Bool = false
    private var stateGeneration: UInt64 = 0

    private var lastTrackId: String = ""
    private var lastLyricsNormKey: String = ""
    private var lastLyricsRetryTrackId: String = ""
    private var lastLyricsDuration: Double = 0
    private var lastLyricsVideoFlag: Bool = false
    private var videoCaptionsById: [String: [CaptionCue]] = [:]
    private var pendingRawLyrics: [LyricLine] = []
    private var pendingLyricsTrackId: String = ""
    private var pendingLyricsNeedsAlignment: Bool = false
    private var companionClipActive: Bool = false
    private var companionClipLabel: String = "Music Video"
    private var companionClipTrackId: String = ""
    private var companionSearchTask: Task<Void, Never>?
    private var systemVolume: Double = 0.85
    private var systemMuted: Bool = false
    private var previewTimer: Timer?
    private var loadingTimeoutTimer: Timer?
    private var heartbeatWatchdog: Timer?

    private let prefsFileURL: URL
    private let sessionFileURL: URL

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = support.appendingPathComponent("AURA", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.prefsFileURL = dir.appendingPathComponent("preferences.json")
        self.sessionFileURL = dir.appendingPathComponent("last_verified_session.json")

        loadPreferences()
        self.displayMode = preferences.defaultMode
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            self.preferences.reducedMotion = true
        }
    }

    // MARK: - Startup (Clean, Authoritative, Zero Stale Chrome Hijacking)

    func start(webRootURL: URL, initialPreview: Bool = false) {
        let server = LocalBridgeServer(wsPort: 26542, httpPort: ArtistMediaService.httpPort, webRootURL: webRootURL)
        self.bridgeServer = server

        server.onConnectionCountChanged = { [weak self] count in
            Task { @MainActor in
                self?.handleWSConnectionCount(count)
            }
        }

        server.onExtensionMessage = { [weak self] data in
            Task { @MainActor in
                await self?.handleExtensionPayload(data)
            }
        }

        server.start()

        // Configure real audio FFT analyzer callbacks
        AudioCaptureService.shared.onStatusChange = { [weak self] status in
            Task { @MainActor in
                self?.audio = status
                self?.pushSnapshot()
            }
        }
        AudioCaptureService.shared.onSpectrum = { [weak self] bands, bass, mid, treble in
            let payload: [String: Any] = [
                "bands": bands,
                "bass": bass,
                "mid": mid,
                "treble": treble
            ]
            if let data = try? JSONSerialization.data(withJSONObject: payload),
               let jsonStr = String(data: data, encoding: .utf8) {
                Task { @MainActor in
                    self?.onSpectrumReady?(jsonStr)
                }
            }
        }

        if preferences.audioReactive {
            AudioCaptureService.shared.start()
        }

        // Sync directly with real macOS System Output Volume & MacBook volume/mute keys
        systemVolume = SystemVolumeService.shared.getVolume()
        systemMuted = SystemVolumeService.shared.isMuted()
        playback.volume = systemVolume
        playback.isMuted = systemMuted
        SystemVolumeService.shared.onVolumeChanged = { [weak self] vol, muted in
            Task { @MainActor in
                guard let self else { return }
                self.systemVolume = vol
                self.systemMuted = muted
                self.playback.volume = vol
                self.playback.isMuted = muted
                self.pushSnapshot()
            }
        }
        SystemVolumeService.shared.start()

        if !initialPreview {
            // 1. Immediately hydrate last verified user session (paused, never auto-playing) if available
            restoreLastVerifiedSession()

            // 2. Start standalone embedded YouTube Music engine (preserves existing Google auth cookies/tokens)
            let ytm = YouTubeMusicEngine.shared
            ytm.onAuthStateChanged = { [weak self] signedIn in
                Task { @MainActor in
                    guard let self else { return }
                    self.embeddedSignedIn = signedIn
                    self.connection.embeddedSignedIn = signedIn
                    self.connection.isInitializing = false
                    if signedIn {
                        self.connection.isConnected = true
                        self.connection.hasMusicTab = true
                        self.connection.source = "embedded"
                        if !self.hasFreshLiveSession {
                            self.connection.statusText = "YouTube Music Ready"
                            // Refresh real recently played tracks once per launch if nothing is actively playing yet
                            if !self.didRequestStartupHistory {
                                self.didRequestStartupHistory = true
                                ytm.requestFreshStartupHistory()
                            }
                        }
                    } else if !self.connection.isConnected {
                        self.connection.statusText = "Sign in to YouTube Music"
                    }
                    self.pushSnapshot()
                }
            }
            ytm.onHistoryRestored = { [weak self] dict in
                Task { @MainActor in
                    await self?.handleStartupHistoryPayload(dict)
                }
            }
            ytm.onStatePayload = { [weak self] data in
                Task { @MainActor in
                    await self?.handleExtensionPayload(data)
                }
            }
            ytm.onLibraryPayload = { [weak self] dict in
                if let data = try? JSONSerialization.data(withJSONObject: dict),
                   let json = String(data: data, encoding: .utf8) {
                    Task { @MainActor in
                        self?.onLibraryReady?(json)
                    }
                }
            }
            ytm.onVideoCaptions = { [weak self] videoId, rawCues in
                let cues: [CaptionCue] = rawCues.compactMap { item in
                    guard let t = item["t"] as? Double,
                          let text = item["text"] as? String, !text.isEmpty else { return nil }
                    let d = item["d"] as? Double ?? 2.5
                    return CaptionCue(t: t, d: d, text: text)
                }
                Task { @MainActor in
                    await self?.handleVideoCaptions(videoId: videoId, cues: cues)
                }
            }
            ytm.start(webRootURL: webRootURL)
            ytm.setPreferMusicVideo(preferences.preferMusicVideo)

            // Start companion muted YouTube clip engine for tracks without a native YTM video
            let clipEngine = ClipBackgroundEngine.shared
            clipEngine.onClipVisibilityChanged = { [weak self] visible, candidate in
                guard let self else { return }
                self.companionClipActive = visible
                if let cand = candidate {
                    self.companionClipLabel = cand.kind.label
                }
                self.updateVideoBackdropLayer()
                self.pushSnapshot()
            }
            clipEngine.start(webRootURL: webRootURL)
        }

        Task {
            self.customMappings = await ArtistMediaService.shared.getCustomMappings()
            if initialPreview {
                await enablePreviewMode(true)
            } else {
                // If we restored a verified session, enrich its background & lyrics asynchronously
                if !self.playback.track.isEmpty {
                    let gen = self.stateGeneration
                    await self.refreshMediaAndLyrics(for: self.playback.track, generation: gen)
                } else {
                    self.pushSnapshot()
                }
            }
        }

        startHeartbeatWatchdog()
    }

    func extensionFolderPath() -> String {
        let candidates = [
            Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("Extension").path,
            FileManager.default.currentDirectoryPath + "/Extension",
            NSHomeDirectory() + "/Desktop/AURA/Extension"
        ]
        for path in candidates where FileManager.default.fileExists(atPath: path) {
            return path
        }
        return NSHomeDirectory() + "/Desktop/AURA/Extension"
    }

    // MARK: - Verified Session Persistence (Never Persists Preview / Loading / Stale Chrome)

    private func restoreLastVerifiedSession() {
        guard let data = try? Data(contentsOf: sessionFileURL),
              let saved = try? JSONDecoder().decode(PersistedSession.self, from: data),
              !saved.track.isEmpty else {
            return
        }

        stateGeneration &+= 1
        self.playback = PlaybackState(
            track: saved.track,
            isPlaying: false, // Never unexpectedly auto-start audio on launch
            currentTime: saved.currentTime,
            volume: saved.volume,
            isMuted: false,
            shuffle: false,
            repeatMode: .off,
            hasPlayableVideo: false,
            videoAvailable: false,
            isBuffering: false,
            capabilities: .default,
            updatedAtMs: Date().timeIntervalSince1970 * 1000
        )
        self.queue = saved.queue
        self.palette = saved.palette
        self.lastTrackId = saved.track.id
        self.connection.statusText = "Restoring YouTube Music…"
    }

    private func persistVerifiedSession() {
        guard !isPreviewMode, !playback.track.isEmpty, activeTransport == "embedded" else { return }
        let session = PersistedSession(
            track: playback.track,
            queue: queue,
            currentTime: playback.currentTime,
            volume: playback.volume,
            palette: palette,
            savedAtMs: Date().timeIntervalSince1970 * 1000
        )
        if let data = try? JSONEncoder().encode(session) {
            try? data.write(to: sessionFileURL)
        }
    }

    // Fresh authoritative YouTube Music history refresh on cold launch (does NOT auto-start audio)
    private func handleStartupHistoryPayload(_ dict: [String: Any]) async {
        // Never overwrite if the user already started playing a live song!
        guard !isPreviewMode, !hasFreshLiveSession, !playback.isPlaying else { return }
        guard let rawTracks = dict["tracks"] as? [[String: Any]], !rawTracks.isEmpty else { return }

        var freshQueue: [QueueItem] = []
        for (idx, item) in rawTracks.prefix(25).enumerated() {
            let t = (item["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { continue }
            let a = item["artist"] as? String ?? ""
            let al = item["album"] as? String ?? ""
            let d = item["durationText"] as? String ?? ""
            let art = await ArtistMediaService.shared.upgradeArtworkURL(item["artworkUrl"] as? String ?? "")
            let vid = item["videoId"] as? String ?? ""
            freshQueue.append(QueueItem(
                index: idx,
                title: t,
                artist: a,
                album: al,
                durationText: d,
                artworkUrl: art,
                isActive: idx == 0,
                videoId: vid
            ))
        }

        guard let first = freshQueue.first else { return }
        let artResult = await ArtistMediaService.shared.cacheArtwork(urlString: first.artworkUrl)
        let trackId = !first.videoId.isEmpty ? "\(first.videoId)::\(first.title)" : "\(first.title)||\(first.artist)"

        let durParts = first.durationText.split(separator: ":").compactMap { Double($0) }
        let dur = durParts.count == 2 ? (durParts[0] * 60 + durParts[1]) : 0

        let track = Track(
            id: trackId,
            title: first.title,
            artist: first.artist,
            album: first.album,
            duration: dur,
            artworkUrl: first.artworkUrl,
            cachedArtworkUrl: artResult.localURL.isEmpty ? first.artworkUrl : artResult.localURL,
            videoId: first.videoId,
            isLiked: false
        )

        stateGeneration &+= 1
        let gen = stateGeneration
        self.queue = freshQueue
        self.playback = PlaybackState(
            track: track,
            isPlaying: false,
            currentTime: 0,
            volume: playback.volume,
            isMuted: playback.isMuted,
            shuffle: false,
            repeatMode: .off,
            hasPlayableVideo: false,
            videoAvailable: false,
            isBuffering: false,
            capabilities: .default,
            updatedAtMs: Date().timeIntervalSince1970 * 1000
        )
        self.lastTrackId = trackId
        if let data = artResult.imageData {
            self.palette = ColorPaletteEngine.extractPalette(from: data)
        }
        self.connection.isInitializing = false
        self.connection.statusText = "YouTube Music · Recently Played"
        self.persistVerifiedSession()
        self.pushSnapshot()

        await refreshMediaAndLyrics(for: track, generation: gen)
    }

    // MARK: - Snapshot Push

    func buildSnapshotJSON() -> String {
        let snap = AppSnapshot(
            playback: playback,
            loading: loading,
            queue: queue,
            displayMode: displayMode,
            palette: palette,
            background: background,
            customMappings: customMappings,
            lyrics: lyrics,
            connection: connection,
            audio: audio,
            preferences: preferences,
            isPreviewMode: isPreviewMode,
            isFullscreen: isFullscreen,
            videoBackgroundActive: videoBackgroundActive,
            extensionPath: extensionFolderPath()
        )
        let encoder = JSONEncoder()
        guard let data = try? encoder.encode(snap),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    func pushSnapshot() {
        onSnapshotReady?(buildSnapshotJSON())
    }

    // MARK: - Connection Management

    private func handleWSConnectionCount(_ count: Int) {
        // Only reflect Chrome extension connection status when user opted into Chrome sync
        guard preferences.chromeExtensionSync, !isPreviewMode, activeTransport != "embedded" else { return }
        if count > 0 {
            connection.isConnected = true
            connection.source = "extension"
            connection.statusText = connection.hasMusicTab ? "Chrome YouTube Music Connected" : "Chrome Extension Connected"
            connection.lastHeartbeatMs = Date().timeIntervalSince1970 * 1000
            pushSnapshot()
        } else {
            connection.isConnected = embeddedSignedIn
            connection.source = embeddedSignedIn ? "embedded" : "disconnected"
            connection.statusText = embeddedSignedIn ? "YouTube Music Ready" : "Sign in to YouTube Music"
            pushSnapshot()
        }
    }

    private func startHeartbeatWatchdog() {
        heartbeatWatchdog?.invalidate()
        heartbeatWatchdog = Timer.scheduledTimer(withTimeInterval: 6.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.isPreviewMode else { return }
                if self.connection.isInitializing {
                    self.connection.isInitializing = false
                    self.pushSnapshot()
                }
            }
        }
    }

    // MARK: - Incoming Playback Payloads

    private func handleExtensionPayload(_ data: Data) async {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }

        let nowMs = Date().timeIntervalSince1970 * 1000
        let transport = json["transport"] as? String ?? "extension"
        let isEmbedded = (transport == "embedded")

        // CRITICAL STARTUP BUG FIX:
        // Never allow a stale paused Chrome tab (like an old Don Toliver tab left open in Chrome)
        // to hijack AURA's standalone built-in YouTube Music experience!
        if !isEmbedded {
            let extPlaying = json["isPlaying"] as? Bool ?? false
            if !preferences.chromeExtensionSync {
                // Ignore Chrome extension entirely unless user enabled Chrome Sync in Studio
                return
            }
            if !extPlaying && (embeddedSignedIn || activeTransport == "embedded") {
                return
            }
        }

        switch type {
        case "connected", "heartbeat":
            let extVersion = json["version"] as? String ?? connection.extensionVersion
            let hasTab = json["hasMusicTab"] as? Bool ?? connection.hasMusicTab
            if !isPreviewMode && !isEmbedded && preferences.chromeExtensionSync && activeTransport != "embedded" {
                connection = ConnectionInfo(
                    isConnected: true,
                    hasMusicTab: hasTab,
                    embeddedSignedIn: embeddedSignedIn,
                    isInitializing: false,
                    source: "extension",
                    statusText: hasTab ? "Chrome YouTube Music Connected" : "Chrome Extension Ready",
                    extensionVersion: extVersion,
                    lastHeartbeatMs: nowMs
                )
                pushSnapshot()
            }

        case "no_tab":
            if !isPreviewMode && !isEmbedded && activeTransport == "extension" {
                activeTransport = "embedded"
                connection.source = "embedded"
                connection.statusText = embeddedSignedIn ? "YouTube Music Ready" : "Sign in to YouTube Music"
                pushSnapshot()
            }

        case "state":
            let title = (json["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if let signedInFlag = json["signedIn"] as? Bool {
                embeddedSignedIn = signedInFlag
            }

            if title.isEmpty {
                // Embedded player hasn't loaded an active song yet — do not clobber restored session
                connection.isInitializing = false
                if isEmbedded && embeddedSignedIn {
                    connection.isConnected = true
                    connection.embeddedSignedIn = true
                    if playback.track.isEmpty {
                        connection.statusText = "YouTube Music Ready"
                    }
                    pushSnapshot()
                }
                return
            }

            if isPreviewMode {
                disablePreviewModeInternal()
            }

            let newTransport = isEmbedded ? "embedded" : "extension"
            if newTransport != activeTransport {
                queue = []
            }
            activeTransport = newTransport
            hasFreshLiveSession = true

            let artist = (json["artist"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let album = (json["album"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let duration = json["duration"] as? Double ?? 0
            let currentTime = json["currentTime"] as? Double ?? 0
            let isPlaying = json["isPlaying"] as? Bool ?? false
            let artworkUrl = json["artworkUrl"] as? String ?? ""
            let videoId = json["videoId"] as? String ?? ""
            let shuffle = json["shuffle"] as? Bool ?? false
            let isLiked = json["isLiked"] as? Bool ?? false
            let hasPlayableVideo = json["hasPlayableVideo"] as? Bool ?? false
            let videoAvailable = json["videoAvailable"] as? Bool ?? false
            let isBuffering = json["isBuffering"] as? Bool ?? false
            let repeatRaw = json["repeatMode"] as? String ?? "off"
            let repeatMode = RepeatMode(rawValue: repeatRaw) ?? .off

            let capsDict = json["capabilities"] as? [String: Any]
            let capabilities = PlaybackCapabilities(
                seek: capsDict?["seek"] as? Bool ?? true,
                volume: capsDict?["volume"] as? Bool ?? true,
                shuffle: capsDict?["shuffle"] as? Bool ?? true,
                repeatControl: capsDict?["repeatControl"] as? Bool ?? true,
                queueSelect: capsDict?["queueSelect"] as? Bool ?? true
            )

            let sourceLabel = isEmbedded ? "YouTube Music" : "Chrome YouTube Music"
            connection = ConnectionInfo(
                isConnected: true,
                hasMusicTab: true,
                embeddedSignedIn: embeddedSignedIn,
                isInitializing: false,
                source: transport,
                statusText: isPlaying ? "\(sourceLabel) · Playing" : "\(sourceLabel) · Paused",
                extensionVersion: json["version"] as? String ?? connection.extensionVersion,
                lastHeartbeatMs: nowMs
            )

            // Parse deduplicated queue
            if let rawQueue = json["queue"] as? [[String: Any]] {
                var parsed: [QueueItem] = []
                for (offset, item) in rawQueue.enumerated() {
                    let qt = (item["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !qt.isEmpty else { continue }
                    let qa = item["artist"] as? String ?? ""
                    let qal = item["album"] as? String ?? ""
                    let qd = item["durationText"] as? String ?? ""
                    let qart = await ArtistMediaService.shared.upgradeArtworkURL(item["artworkUrl"] as? String ?? "")
                    let qActive = item["isActive"] as? Bool ?? false
                    let qIdx = item["index"] as? Int ?? offset
                    let qVid = item["videoId"] as? String ?? ""
                    parsed.append(QueueItem(
                        index: qIdx,
                        title: qt,
                        artist: qa,
                        album: qal,
                        durationText: qd,
                        artworkUrl: qart,
                        isActive: qActive,
                        videoId: qVid
                    ))
                }
                if !parsed.isEmpty {
                    queue = parsed
                } else {
                    let stillMatches = queue.contains {
                        (!videoId.isEmpty && $0.videoId == videoId) ||
                        $0.title.caseInsensitiveCompare(title) == .orderedSame
                    }
                    if !stillMatches {
                        queue = []
                    }
                }
            }

            let trackId = !videoId.isEmpty ? "\(videoId)::\(title)" : "\(title)||\(artist)"
            let isNewTrack = (trackId != lastTrackId)

            // Clear real loading transition once the target track starts playing or finishes buffering
            if loading.isLoading {
                let matchedTarget =
                    (!loading.videoId.isEmpty && loading.videoId == videoId) ||
                    (!loading.title.isEmpty && title.caseInsensitiveCompare(loading.title) == .orderedSame) ||
                    (isNewTrack && isPlaying && !isBuffering)
                if matchedTarget && !isBuffering {
                    clearLoadingState()
                }
            }

            var cachedArt = isNewTrack ? "" : playback.track.cachedArtworkUrl
            var artData: Data? = nil
            if isNewTrack || cachedArt.isEmpty {
                let artResult = await ArtistMediaService.shared.cacheArtwork(urlString: artworkUrl)
                cachedArt = artResult.localURL
                artData = artResult.imageData
            }

            let upgradedArt = await ArtistMediaService.shared.upgradeArtworkURL(artworkUrl)
            let track = Track(
                id: trackId,
                title: title,
                artist: artist,
                album: album,
                duration: duration,
                artworkUrl: upgradedArt,
                cachedArtworkUrl: cachedArt.isEmpty ? upgradedArt : cachedArt,
                videoId: videoId,
                isLiked: isLiked
            )

            playback = PlaybackState(
                track: track,
                isPlaying: isPlaying,
                currentTime: currentTime,
                volume: systemVolume,
                isMuted: systemMuted,
                shuffle: shuffle,
                repeatMode: repeatMode,
                hasPlayableVideo: hasPlayableVideo,
                videoAvailable: videoAvailable,
                isBuffering: isBuffering,
                capabilities: capabilities,
                updatedAtMs: nowMs
            )

            updateVideoBackdropLayer()
            if companionClipActive || companionClipTrackId == trackId {
                ClipBackgroundEngine.shared.syncPlayback(isPlaying: isPlaying, currentTime: currentTime, forceSeek: false)
            }

            let normLyricsKey = await LyricsService.shared.normalizedKey(title: title, artist: artist, duration: duration)

            if isNewTrack {
                lastTrackId = trackId
                stateGeneration &+= 1
                let gen = stateGeneration

                pendingRawLyrics = []
                pendingLyricsTrackId = trackId
                pendingLyricsNeedsAlignment = false

                // Clear previous track's companion clip smoothly so we never show the old artist's video
                if companionClipTrackId != trackId {
                    companionSearchTask?.cancel()
                    companionClipTrackId = ""
                    if companionClipActive {
                        companionClipActive = false
                        ClipBackgroundEngine.shared.stopAndHide()
                        updateVideoBackdropLayer()
                    }
                }

                if let artData {
                    palette = ColorPaletteEngine.extractPalette(from: artData)
                }

                // Immediately update background to active track's artwork or video (never leave previous artist photo!)
                if !videoBackgroundActive {
                    let immediateArt = cachedArt.isEmpty ? upgradedArt : cachedArt
                    if !immediateArt.isEmpty && background.kind != .customVideo && background.kind != .customImage {
                        background = BackgroundAsset(
                            kind: .artworkFallback,
                            url: immediateArt,
                            sourceLabel: "Album Atmosphere",
                            artistName: artist
                        )
                    }
                }

                // Only reuse existing lyrics if same song AND same duration bucket & video mode
                let canReuseExisting =
                    normLyricsKey == lastLyricsNormKey &&
                    lyrics.status == "available" &&
                    lastLyricsVideoFlag == hasPlayableVideo &&
                    abs(lastLyricsDuration - duration) < 6.0

                if !canReuseExisting {
                    lyrics = LyricsPayload(trackId: trackId, status: "loading", isSynced: false, lines: [])
                } else {
                    lyrics = LyricsPayload(trackId: trackId, status: lyrics.status, isSynced: lyrics.isSynced, lines: lyrics.lines)
                }

                persistVerifiedSession()
                pushSnapshot()

                scheduleCompanionClipIfNeeded(for: track, generation: gen)
                await refreshMediaAndLyrics(for: track, normLyricsKey: normLyricsKey, generation: gen)
            } else {
                if !hasPlayableVideo && companionClipTrackId != trackId {
                    scheduleCompanionClipIfNeeded(for: track, generation: stateGeneration)
                }
                // Re-verify lyrics if duration just became known (0 -> >15s), changed significantly (Song <-> MV),
                // or video mode activated after an audio-only initial fetch.
                let durationChanged = duration > 15 && (lastLyricsDuration <= 15 || abs(duration - lastLyricsDuration) >= 10.0)
                let videoFlagChanged = hasPlayableVideo && !lastLyricsVideoFlag && duration > 15
                if (durationChanged || videoFlagChanged || (duration > 15 && lyrics.status == "unavailable")) && lastLyricsRetryTrackId != "\(trackId)::\(Int(duration))::\(hasPlayableVideo)" {
                    lastLyricsRetryTrackId = "\(trackId)::\(Int(duration))::\(hasPlayableVideo)"
                    let gen = stateGeneration
                    Task {
                        await self.refreshMediaAndLyrics(for: track, normLyricsKey: normLyricsKey, generation: gen)
                    }
                }
                if Int(currentTime) % 10 == 0 {
                    persistVerifiedSession()
                }
                pushSnapshot()
            }

        default:
            break
        }
    }

    private func scheduleCompanionClipIfNeeded(for track: Track, generation: UInt64) {
        let hasCustomOverride = background.kind == .customVideo || background.kind == .customImage
        guard !isPreviewMode,
              preferences.preferMusicVideo,
              !hasCustomOverride,
              !playback.hasPlayableVideo,
              !track.title.isEmpty else {
            return
        }

        companionSearchTask?.cancel()
        companionClipTrackId = track.id

        // If YouTube Music has a native Song/Video toggle on this track, give it 1.4s to switch natively first;
        // otherwise launch companion YouTube clip discovery IMMEDIATELY!
        let delayNs: UInt64 = playback.videoAvailable ? 1_400_000_000 : 150_000_000

        companionSearchTask = Task { @MainActor [weak self] in
            if delayNs > 0 {
                try? await Task.sleep(nanoseconds: delayNs)
            }
            guard let self,
                  !Task.isCancelled,
                  self.stateGeneration == generation,
                  self.playback.track.id == track.id,
                  self.preferences.preferMusicVideo,
                  !self.playback.hasPlayableVideo else {
                return
            }

            let candidates = await ClipSearchService.shared.findClips(
                title: track.title,
                artist: track.artist,
                trackDuration: self.playback.track.duration,
                excludeVideoId: track.videoId
            )

            guard !Task.isCancelled,
                  self.stateGeneration == generation,
                  self.playback.track.id == track.id,
                  self.preferences.preferMusicVideo,
                  !self.playback.hasPlayableVideo else {
                return
            }

            let hasCustom = self.background.kind == .customVideo || self.background.kind == .customImage
            guard !hasCustom else { return }

            if !candidates.isEmpty {
                ClipBackgroundEngine.shared.loadCandidates(
                    candidates,
                    forTrackId: track.id,
                    trackDuration: self.playback.track.duration,
                    currentTime: self.playback.currentTime,
                    isPlaying: self.playback.isPlaying
                )
            }
        }
    }

    private func updateVideoBackdropLayer() {
        let hasCustomOverride = background.kind == .customVideo || background.kind == .customImage
        let allowVideo = !isPreviewMode && preferences.preferMusicVideo && !hasCustomOverride
        let useNativeVideo = allowVideo && activeTransport == "embedded" && playback.hasPlayableVideo
        let useCompanionClip = allowVideo && !useNativeVideo && companionClipActive
        let shouldShowVideo = useNativeVideo || useCompanionClip

        if useNativeVideo {
            YouTubeMusicEngine.shared.setVideoBackdropVisible(true)
            if companionClipActive || !companionClipTrackId.isEmpty {
                companionSearchTask?.cancel()
                companionClipTrackId = ""
                companionClipActive = false
                ClipBackgroundEngine.shared.stopAndHide()
            }
        } else {
            YouTubeMusicEngine.shared.setVideoBackdropVisible(false)
            if !allowVideo && (companionClipActive || !companionClipTrackId.isEmpty) {
                companionSearchTask?.cancel()
                companionClipTrackId = ""
                companionClipActive = false
                ClipBackgroundEngine.shared.stopAndHide()
            }
        }

        let desiredLabel = useNativeVideo ? "Music Video" : companionClipLabel
        if shouldShowVideo != videoBackgroundActive || (shouldShowVideo && background.sourceLabel != desiredLabel) {
            videoBackgroundActive = shouldShowVideo
            if shouldShowVideo {
                background = BackgroundAsset(
                    kind: .musicVideo,
                    url: "",
                    sourceLabel: desiredLabel,
                    artistName: playback.track.artist
                )
            } else if background.kind == .musicVideo {
                let art = playback.track.cachedArtworkUrl.isEmpty ? playback.track.artworkUrl : playback.track.cachedArtworkUrl
                background = BackgroundAsset(
                    kind: art.isEmpty ? .ambientDefault : .artworkFallback,
                    url: art,
                    sourceLabel: art.isEmpty ? "Ambient Atmosphere" : "Album Atmosphere",
                    artistName: playback.track.artist
                )
            }
        }
    }

    private func handleVideoCaptions(videoId: String, cues: [CaptionCue]) async {
        videoCaptionsById[videoId] = cues
        guard playback.track.videoId == videoId,
              pendingLyricsTrackId == playback.track.id,
              !pendingRawLyrics.isEmpty else {
            return
        }

        let aligned = await LyricsService.shared.applyCaptionAlignment(
            rawLines: pendingRawLyrics,
            needsVideoAlignment: pendingLyricsNeedsAlignment,
            hasPlayableVideo: playback.hasPlayableVideo,
            captions: cues,
            trackId: playback.track.id,
            videoId: videoId,
            duration: playback.track.duration
        )
        guard playback.track.videoId == videoId, pendingLyricsTrackId == playback.track.id else { return }
        pendingLyricsNeedsAlignment = aligned.needsVideoAlignment
        lyrics = aligned.payload
        pushSnapshot()
    }

    private func refreshMediaAndLyrics(for track: Track, normLyricsKey: String = "", generation: UInt64) async {
        let key = normLyricsKey.isEmpty
            ? await LyricsService.shared.normalizedKey(title: track.title, artist: track.artist, duration: track.duration)
            : normLyricsKey

        let isVideo = playback.hasPlayableVideo
        let knownCaptions = track.videoId.isEmpty ? nil : videoCaptionsById[track.videoId]

        async let bgAsset = ArtistMediaService.shared.resolveBackground(for: track, preferArtistPortrait: false)
        async let fetchedResult: LyricsFetchResult = LyricsService.shared.fetchLyrics(
            trackId: track.id,
            videoId: track.videoId,
            title: track.title,
            artist: track.artist,
            album: track.album,
            duration: track.duration,
            hasPlayableVideo: isVideo,
            captions: knownCaptions
        )

        let resolvedBg = await bgAsset
        let lyricsResult = await fetchedResult

        // Guard against stale async completion overwriting a newer track
        guard generation == stateGeneration, playback.track.id == track.id else { return }
        if (playback.hasPlayableVideo || companionClipActive) && preferences.preferMusicVideo && resolvedBg.kind != .customVideo && resolvedBg.kind != .customImage {
            background = BackgroundAsset(
                kind: .musicVideo,
                url: "",
                sourceLabel: playback.hasPlayableVideo ? "Music Video" : companionClipLabel,
                artistName: resolvedBg.artistName
            )
        } else {
            background = resolvedBg
        }

        pendingRawLyrics = lyricsResult.rawLines
        pendingLyricsTrackId = track.id
        pendingLyricsNeedsAlignment = lyricsResult.needsVideoAlignment
        lastLyricsDuration = track.duration
        lastLyricsVideoFlag = isVideo
        lyrics = lyricsResult.payload
        if lyricsResult.payload.status == "available" {
            lastLyricsNormKey = key
        }
        updateVideoBackdropLayer()
        pushSnapshot()

        // If waiting on YouTube captions to align a mismatched Music Video, time out gracefully after 3.5s
        // so we never stay stuck in "loading" (suppresses desynced lyrics cleanly if no captions arrive).
        if lyricsResult.needsVideoAlignment && knownCaptions == nil {
            let trackIdSnapshot = track.id
            let videoIdSnapshot = track.videoId
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 3_500_000_000)
                guard let self,
                      self.stateGeneration == generation,
                      self.playback.track.id == trackIdSnapshot,
                      self.pendingLyricsNeedsAlignment else { return }
                let cues = self.videoCaptionsById[videoIdSnapshot] ?? []
                await self.handleVideoCaptions(videoId: videoIdSnapshot, cues: cues)
            }
        }
    }

    // MARK: - Track Loading Transition State

    private func beginLoadingTransition(title: String, artist: String, artworkUrl: String, videoId: String, playlistId: String) {
        loadingTimeoutTimer?.invalidate()
        loading = LoadingTrackState(
            isLoading: true,
            title: title,
            artist: artist,
            artworkUrl: artworkUrl,
            videoId: videoId,
            playlistId: playlistId,
            errorMessage: ""
        )
        pushSnapshot()

        // Actionable retry if YouTube Music fails to start playback within 12s
        loadingTimeoutTimer = Timer.scheduledTimer(withTimeInterval: 12.0, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.loading.isLoading else { return }
                self.loading.errorMessage = "Playback is taking longer than expected."
                self.pushSnapshot()
            }
        }
    }

    private func clearLoadingState() {
        loadingTimeoutTimer?.invalidate()
        loadingTimeoutTimer = nil
        if loading.isLoading || !loading.errorMessage.isEmpty {
            loading = .idle
        }
    }

    func retryPendingTrack() {
        guard !loading.videoId.isEmpty || !loading.playlistId.isEmpty else {
            clearLoadingState()
            pushSnapshot()
            return
        }
        let vid = loading.videoId
        let pid = loading.playlistId
        loading.errorMessage = ""
        pushSnapshot()
        playFromLibrary(videoId: vid, playlistId: pid, title: loading.title, artist: loading.artist, artworkUrl: loading.artworkUrl)
    }

    // MARK: - Playback Controls (Bidirectional)

    func sendPlaybackCommand(_ command: String, params: [String: Any] = [:]) {
        // Bind volume & mute directly to real macOS System Output Volume!
        if command == "setVolume", let v = params["volume"] as? Double {
            SystemVolumeService.shared.setVolume(v)
            return
        }
        if command == "toggleMute" {
            SystemVolumeService.shared.toggleMute()
            return
        }

        if isPreviewMode {
            handlePreviewCommand(command, params: params)
            return
        }

        // If user clicked Play on a restored paused session before embedded player loaded it, load & play it now
        if command == "togglePlayPause" && !hasFreshLiveSession && !playback.track.videoId.isEmpty {
            playFromLibrary(
                videoId: playback.track.videoId,
                playlistId: "",
                title: playback.track.title,
                artist: playback.track.artist,
                artworkUrl: playback.track.cachedArtworkUrl
            )
            return
        }

        if command == "playQueueIndex" {
            let idx = params["index"] as? Int ?? -1
            let vid = params["videoId"] as? String ?? ""
            if let qItem = queue.first(where: { (!vid.isEmpty && $0.videoId == vid) || $0.index == idx }) {
                beginLoadingTransition(
                    title: qItem.title,
                    artist: qItem.artist,
                    artworkUrl: qItem.artworkUrl,
                    videoId: qItem.videoId,
                    playlistId: ""
                )
            }
        }

        if command == "seek", let targetSec = params["time"] as? Double {
            if companionClipActive {
                ClipBackgroundEngine.shared.syncPlayback(isPlaying: playback.isPlaying, currentTime: targetSec, forceSeek: true)
            }
        }

        if activeTransport == "embedded" {
            YouTubeMusicEngine.shared.sendCommand(command, params: params)
            return
        }
        var payload: [String: Any] = ["command": command]
        for (k, v) in params { payload[k] = v }
        bridgeServer?.sendCommand(payload)
    }

    func playFromLibrary(videoId: String, playlistId: String, title: String = "", artist: String = "", artworkUrl: String = "") {
        if isPreviewMode {
            disablePreviewModeInternal()
        }
        activeTransport = "embedded"
        if !title.isEmpty || !artworkUrl.isEmpty {
            beginLoadingTransition(title: title, artist: artist, artworkUrl: artworkUrl, videoId: videoId, playlistId: playlistId)
        }
        YouTubeMusicEngine.shared.playItem(videoId: videoId, playlistId: playlistId)
    }

    func browseLibrary(section: String, query: String = "", browseId: String = "") {
        YouTubeMusicEngine.shared.browseLibrary(section: section, query: query, browseId: browseId)
    }

    func openLibraryPlaylist(browseId: String, playlistId: String) {
        YouTubeMusicEngine.shared.openPlaylist(browseId: browseId, playlistId: playlistId)
    }

    func setDisplayMode(_ mode: DisplayMode) {
        displayMode = mode
        onMenuSyncNeeded?()
        pushSnapshot()
    }

    // MARK: - Preferences & Background Customization

    func updatePreferences(_ patch: [String: Any]) {
        if let v = patch["preferMusicVideo"] as? Bool {
            preferences.preferMusicVideo = v
            YouTubeMusicEngine.shared.setPreferMusicVideo(v)
            updateVideoBackdropLayer()
            if v && !playback.hasPlayableVideo && !playback.track.isEmpty {
                companionClipTrackId = ""
                scheduleCompanionClipIfNeeded(for: playback.track, generation: stateGeneration)
            }
        }
        if let v = patch["chromeExtensionSync"] as? Bool { preferences.chromeExtensionSync = v }
        if let v = patch["reducedMotion"] as? Bool { preferences.reducedMotion = v }
        if let v = patch["batterySaver"] as? Bool { preferences.batterySaver = v }
        if let v = patch["edgeLighting"] as? Bool { preferences.edgeLighting = v }
        if let v = patch["edgeLightingIntensity"] as? Double { preferences.edgeLightingIntensity = max(0, min(1.5, v)) }
        if let v = patch["edgeLightingColor"] as? String { preferences.edgeLightingColor = v }
        if let v = patch["parallaxEnabled"] as? Bool { preferences.parallaxEnabled = v }
        if let v = patch["filmGrain"] as? Bool { preferences.filmGrain = v }
        if let v = patch["showQueue"] as? Bool { preferences.showQueue = v }
        if let v = patch["showRemainingTime"] as? Bool { preferences.showRemainingTime = v }
        if let v = patch["clockFormat24h"] as? Bool { preferences.clockFormat24h = v }
        if let v = patch["backgroundDim"] as? Double { preferences.backgroundDim = max(0, min(0.75, v)) }
        if let v = patch["sphereCurvature"] as? Double { preferences.sphereCurvature = max(0.2, min(1.2, v)) }
        if let v = patch["sphereBulge"] as? Double { preferences.sphereBulge = max(0.15, min(1.0, v)) }
        if let v = patch["lyricsTimingOffset"] as? Double { preferences.lyricsTimingOffset = max(-2.0, min(2.0, v)) }
        if let v = patch["autoActivateOnIdle"] as? Bool { preferences.autoActivateOnIdle = v }
        if let v = patch["idleMinutes"] as? Double { preferences.idleMinutes = max(1, min(60, v)) }
        if let v = patch["defaultMode"] as? String, let m = DisplayMode(rawValue: v) { preferences.defaultMode = m }
        if let v = patch["launchAtLogin"] as? Bool {
            preferences.launchAtLogin = v
            applyLaunchAtLogin(v)
        }
        if let v = patch["audioReactive"] as? Bool {
            preferences.audioReactive = v
            if v { AudioCaptureService.shared.start() } else { AudioCaptureService.shared.stop() }
        }
        savePreferences()
        onMenuSyncNeeded?()
        pushSnapshot()
    }

    func assignCustomBackground(scope: BackgroundScope, key: String, fileURL: URL) async {
        if let _ = await ArtistMediaService.shared.assignCustomMedia(scope: scope, key: key, sourceFileURL: fileURL) {
            customMappings = await ArtistMediaService.shared.getCustomMappings()
            background = await ArtistMediaService.shared.resolveBackground(for: playback.track)
            updateVideoBackdropLayer()
            pushSnapshot()
        }
    }

    func removeCustomBackground(id: String) async {
        await ArtistMediaService.shared.removeCustomMapping(id: id)
        customMappings = await ArtistMediaService.shared.getCustomMappings()
        background = await ArtistMediaService.shared.resolveBackground(for: playback.track)
        updateVideoBackdropLayer()
        pushSnapshot()
    }

    private func applyLaunchAtLogin(_ enable: Bool) {
        if #available(macOS 13.0, *) {
            do {
                if enable { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            } catch {
                print("AURA: LaunchAtLogin skipped: \(error.localizedDescription)")
            }
        }
    }

    private func loadPreferences() {
        if let data = try? Data(contentsOf: prefsFileURL),
           let decoded = try? JSONDecoder().decode(UserPreferences.self, from: data) {
            self.preferences = decoded
        }
    }

    private func savePreferences() {
        if let data = try? JSONEncoder().encode(preferences) {
            try? data.write(to: prefsFileURL)
        }
    }

    // MARK: - Explicit Showcase Preview Mode (Opt-In Only — NEVER Runs on Production Startup)

    func enablePreviewMode(_ enable: Bool) async {
        if !enable {
            disablePreviewModeInternal()
            restoreLastVerifiedSession()
            pushSnapshot()
            return
        }

        isPreviewMode = true
        videoBackgroundActive = false
        YouTubeMusicEngine.shared.setVideoBackdropVisible(false)

        connection = ConnectionInfo(
            isConnected: false,
            hasMusicTab: false,
            embeddedSignedIn: embeddedSignedIn,
            isInitializing: false,
            source: "preview",
            statusText: "Showcase Preview",
            extensionVersion: "",
            lastHeartbeatMs: Date().timeIntervalSince1970 * 1000
        )

        let previewQueue = await fetchDynamicShowcaseQueue()
        self.queue = previewQueue
        if previewQueue.indices.contains(2) {
            await selectPreviewTrack(index: 2)
        } else if !previewQueue.isEmpty {
            await selectPreviewTrack(index: 0)
        }

        previewTimer?.invalidate()
        previewTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.isPreviewMode, self.playback.isPlaying else { return }
                let nextTime = self.playback.currentTime + 1.0
                if nextTime >= self.playback.track.duration && self.playback.track.duration > 0 {
                    let activeIdx = self.queue.firstIndex(where: { $0.isActive }) ?? 0
                    await self.selectPreviewTrack(index: (activeIdx + 1) % max(1, self.queue.count))
                } else {
                    self.playback.currentTime = nextTime
                    self.playback.updatedAtMs = Date().timeIntervalSince1970 * 1000
                }
            }
        }
    }

    private func disablePreviewModeInternal() {
        isPreviewMode = false
        previewTimer?.invalidate()
        previewTimer = nil
        connection = .disconnected
        playback = PlaybackState()
        queue = []
        lyrics = .empty
        background = .default
        lastTrackId = ""
    }

    private func handlePreviewCommand(_ command: String, params: [String: Any]) {
        let activeIdx = queue.firstIndex(where: { $0.isActive }) ?? 0
        switch command {
        case "togglePlayPause":
            playback.isPlaying.toggle()
            playback.updatedAtMs = Date().timeIntervalSince1970 * 1000
            pushSnapshot()
        case "next":
            guard !queue.isEmpty else { return }
            Task { await selectPreviewTrack(index: (activeIdx + 1) % queue.count) }
        case "previous":
            guard !queue.isEmpty else { return }
            Task { await selectPreviewTrack(index: (activeIdx - 1 + queue.count) % queue.count) }
        case "seek":
            if let t = params["time"] as? Double {
                playback.currentTime = max(0, min(playback.track.duration, t))
                playback.updatedAtMs = Date().timeIntervalSince1970 * 1000
                pushSnapshot()
            }
        case "setVolume":
            if let v = params["volume"] as? Double {
                playback.volume = max(0, min(1, v))
                playback.isMuted = v <= 0.001
                pushSnapshot()
            }
        case "toggleMute":
            playback.isMuted.toggle()
            pushSnapshot()
        case "toggleShuffle":
            playback.shuffle.toggle()
            pushSnapshot()
        case "cycleRepeat":
            switch playback.repeatMode {
            case .off: playback.repeatMode = .all
            case .all: playback.repeatMode = .one
            case .one: playback.repeatMode = .off
            }
            pushSnapshot()
        case "playQueueIndex":
            if let idx = params["index"] as? Int, queue.indices.contains(idx) {
                Task { await selectPreviewTrack(index: idx) }
            }
        default:
            break
        }
    }

    private func selectPreviewTrack(index: Int) async {
        guard queue.indices.contains(index) else { return }
        for i in queue.indices { queue[i].isActive = (i == index) }
        let item = queue[index]
        let artResult = await ArtistMediaService.shared.cacheArtwork(urlString: item.artworkUrl)
        let durParts = item.durationText.split(separator: ":").compactMap { Double($0) }
        let dur = durParts.count == 2 ? (durParts[0] * 60 + durParts[1]) : 210.0

        let track = Track(
            id: "preview::\(index)::\(item.title)",
            title: item.title,
            artist: item.artist,
            album: item.album,
            duration: dur,
            artworkUrl: item.artworkUrl,
            cachedArtworkUrl: artResult.localURL.isEmpty ? item.artworkUrl : artResult.localURL,
            videoId: "",
            isLiked: true
        )

        stateGeneration &+= 1
        let gen = stateGeneration
        playback = PlaybackState(
            track: track,
            isPlaying: true,
            currentTime: min(56, dur * 0.28),
            volume: playback.volume,
            isMuted: playback.isMuted,
            shuffle: playback.shuffle,
            repeatMode: playback.repeatMode,
            hasPlayableVideo: false,
            videoAvailable: false,
            isBuffering: false,
            capabilities: .default,
            updatedAtMs: Date().timeIntervalSince1970 * 1000
        )

        if let data = artResult.imageData {
            palette = ColorPaletteEngine.extractPalette(from: data)
        }
        lyrics = LyricsPayload(trackId: track.id, status: "loading", isSynced: false, lines: [])
        pushSnapshot()
        await refreshMediaAndLyrics(for: track, generation: gen)
    }

    private func fetchDynamicShowcaseQueue() async -> [QueueItem] {
        let queries = [
            "The Weeknd Blinding Lights",
            "Daft Punk Instant Crush",
            "The Weeknd Save Your Tears",
            "SZA Snooze",
            "Frank Ocean Nights",
            "Tame Impala The Less I Know The Better",
            "Billie Eilish Birds of a Feather",
            "Kendrick Lamar Luther"
        ]

        let results: [(Int, QueueItem)] = await withTaskGroup(of: (Int, QueueItem)?.self) { group in
            for (idx, query) in queries.enumerated() {
                group.addTask {
                    var comps = URLComponents(string: "https://api.deezer.com/search")!
                    comps.queryItems = [
                        URLQueryItem(name: "q", value: query),
                        URLQueryItem(name: "limit", value: "1")
                    ]
                    guard let url = comps.url,
                          let (data, _) = try? await URLSession.shared.data(from: url),
                          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                          let list = json["data"] as? [[String: Any]],
                          let first = list.first else {
                        return nil
                    }
                    let title = first["title_short"] as? String ?? first["title"] as? String ?? query
                    let artist = (first["artist"] as? [String: Any])?["name"] as? String ?? "Unknown Artist"
                    let albumObj = first["album"] as? [String: Any]
                    let album = albumObj?["title"] as? String ?? ""
                    let cover = albumObj?["cover_xl"] as? String ?? albumObj?["cover_big"] as? String ?? ""
                    let dur = first["duration"] as? Int ?? 215
                    let durText = String(format: "%d:%02d", dur / 60, dur % 60)

                    let cached = await ArtistMediaService.shared.cacheArtwork(urlString: cover)
                    let item = QueueItem(
                        index: idx,
                        title: title,
                        artist: artist,
                        album: album,
                        durationText: durText,
                        artworkUrl: cached.localURL.isEmpty ? cover : cached.localURL,
                        isActive: idx == 2,
                        videoId: ""
                    )
                    return (idx, item)
                }
            }
            var collected: [(Int, QueueItem)] = []
            for await pair in group { if let pair { collected.append(pair) } }
            return collected.sorted { $0.0 < $1.0 }
        }

        var items = results.map { $0.1 }
        for i in items.indices {
            items[i].index = i
            items[i].isActive = (i == min(2, items.count - 1))
        }
        return items
    }
}
