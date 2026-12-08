import Foundation

// MARK: - Display Mode

enum DisplayMode: String, Codable, CaseIterable, Identifiable {
    case cinematic
    case coverflow
    case minimal
    case visualizer
    case ambient

    var id: String { rawValue }

    var title: String {
        switch self {
        case .cinematic: return "Cinematic"
        case .coverflow: return "Cover Flow"
        case .minimal: return "Minimal"
        case .visualizer: return "Visualizer"
        case .ambient: return "Ambient"
        }
    }

    var keyEquivalent: String {
        switch self {
        case .cinematic: return "1"
        case .coverflow: return "2"
        case .minimal: return "3"
        case .visualizer: return "4"
        case .ambient: return "5"
        }
    }

    // Upgrade legacy saved preference strings ("artist" / "lyrics") gracefully
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = (try? container.decode(String.self)) ?? "cinematic"
        switch raw {
        case "artist", "lyrics", "cinematic": self = .cinematic
        case "coverflow": self = .coverflow
        case "minimal": self = .minimal
        case "visualizer": self = .visualizer
        case "ambient": self = .ambient
        default: self = .cinematic
        }
    }
}

// MARK: - Repeat Mode

enum RepeatMode: String, Codable {
    case off
    case all
    case one
}

// MARK: - Track & Queue

struct Track: Codable, Equatable {
    var id: String
    var title: String
    var artist: String
    var album: String
    var duration: Double
    var artworkUrl: String
    var cachedArtworkUrl: String
    var videoId: String
    var isLiked: Bool

    static let empty = Track(
        id: "",
        title: "",
        artist: "",
        album: "",
        duration: 0,
        artworkUrl: "",
        cachedArtworkUrl: "",
        videoId: "",
        isLiked: false
    )

    var isEmpty: Bool { id.isEmpty || title.isEmpty }
}

struct QueueItem: Codable, Equatable {
    var index: Int
    var title: String
    var artist: String
    var album: String
    var durationText: String
    var artworkUrl: String
    var isActive: Bool
    var videoId: String
}

struct PlaybackState: Codable, Equatable {
    var track: Track = .empty
    var isPlaying: Bool = false
    var currentTime: Double = 0
    var volume: Double = 0.85
    var isMuted: Bool = false
    var shuffle: Bool = false
    var repeatMode: RepeatMode = .off
    var hasPlayableVideo: Bool = false
    var videoAvailable: Bool = false
    var isBuffering: Bool = false
    var capabilities: PlaybackCapabilities = .default
    var updatedAtMs: Double = 0
}

struct PlaybackCapabilities: Codable, Equatable {
    var seek: Bool
    var volume: Bool
    var shuffle: Bool
    var repeatControl: Bool
    var queueSelect: Bool

    static let `default` = PlaybackCapabilities(
        seek: true,
        volume: true,
        shuffle: true,
        repeatControl: true,
        queueSelect: true
    )
}

// MARK: - Loading Transition State

struct LoadingTrackState: Codable, Equatable {
    var isLoading: Bool
    var title: String
    var artist: String
    var artworkUrl: String
    var videoId: String
    var playlistId: String
    var errorMessage: String

    static let idle = LoadingTrackState(
        isLoading: false,
        title: "",
        artist: "",
        artworkUrl: "",
        videoId: "",
        playlistId: "",
        errorMessage: ""
    )
}

// MARK: - Color Palette

struct ColorPalette: Codable, Equatable {
    var primary: String
    var secondary: String
    var accent: String
    var highlight: String
    var background: String
    var glassTint: String
    var glowRgb: String

    static let `default` = ColorPalette(
        primary: "#12263f",
        secondary: "#091526",
        accent: "#38bdf8",
        highlight: "#c7f0ff",
        background: "#050912",
        glassTint: "rgba(18, 34, 58, 0.36)",
        glowRgb: "56, 189, 248"
    )
}

// MARK: - Lyrics

struct LyricLine: Codable, Equatable {
    var timestamp: Double
    var text: String
}

struct LyricsPayload: Codable, Equatable {
    var trackId: String
    var status: String // "idle", "loading", "available", "unavailable"
    var isSynced: Bool
    var lines: [LyricLine]

    static let empty = LyricsPayload(trackId: "", status: "idle", isSynced: false, lines: [])
}

// MARK: - Background Engine Models

enum BackgroundAssetKind: String, Codable {
    case musicVideo
    case artistPhoto
    case customImage
    case customVideo
    case artworkFallback
    case ambientDefault
}

struct BackgroundAsset: Codable, Equatable {
    var kind: BackgroundAssetKind
    var url: String
    var sourceLabel: String
    var artistName: String

    static let `default` = BackgroundAsset(
        kind: .ambientDefault,
        url: "",
        sourceLabel: "Ambient Atmosphere",
        artistName: ""
    )
}

enum BackgroundScope: String, Codable, CaseIterable {
    case artist
    case album
    case track
    case global
}

struct CustomBackgroundMapping: Codable, Equatable, Identifiable {
    var id: String { "\(scope.rawValue)::\(key.lowercased())" }
    var scope: BackgroundScope
    var key: String
    var fileName: String
    var originalName: String
    var mediaType: String // "image" | "video"
}

// MARK: - Persisted Verified User Session (Separate from Google Auth)

struct PersistedSession: Codable {
    var track: Track
    var queue: [QueueItem]
    var currentTime: Double
    var volume: Double
    var palette: ColorPalette
    var savedAtMs: Double
}

// MARK: - Connection & Audio Status

struct ConnectionInfo: Codable, Equatable {
    var isConnected: Bool
    var hasMusicTab: Bool
    var embeddedSignedIn: Bool
    var isInitializing: Bool
    var source: String // "embedded", "extension", "http-fallback", "disconnected", "preview"
    var statusText: String
    var extensionVersion: String
    var lastHeartbeatMs: Double

    static let initializing = ConnectionInfo(
        isConnected: false,
        hasMusicTab: false,
        embeddedSignedIn: false,
        isInitializing: true,
        source: "embedded",
        statusText: "Restoring YouTube Music session…",
        extensionVersion: "",
        lastHeartbeatMs: 0
    )

    static let disconnected = ConnectionInfo(
        isConnected: false,
        hasMusicTab: false,
        embeddedSignedIn: false,
        isInitializing: false,
        source: "disconnected",
        statusText: "Sign in to YouTube Music",
        extensionVersion: "",
        lastHeartbeatMs: 0
    )
}

struct AudioReactiveState: Codable, Equatable {
    var status: String
    var statusDetail: String

    static let inactive = AudioReactiveState(
        status: "inactive",
        statusDetail: "Enable Audio Capture in Studio to react to live sound"
    )
}

// MARK: - User Preferences

struct UserPreferences: Codable, Equatable {
    var defaultMode: DisplayMode = .cinematic
    var preferMusicVideo: Bool = true
    var chromeExtensionSync: Bool = false
    var reducedMotion: Bool = false
    var batterySaver: Bool = false
    var edgeLighting: Bool = true
    var edgeLightingIntensity: Double = 0.78
    var edgeLightingColor: String = "auto"
    var parallaxEnabled: Bool = true
    var filmGrain: Bool = false
    var audioReactive: Bool = false
    var autoActivateOnIdle: Bool = false
    var idleMinutes: Double = 3
    var launchAtLogin: Bool = false
    var showQueue: Bool = true
    var showRemainingTime: Bool = false
    var clockFormat24h: Bool = true
    var backgroundDim: Double = 0.24
    var sphereCurvature: Double = 0.76
    var sphereBulge: Double = 0.58
    var lyricsTimingOffset: Double = 0.0

    init() {}

    // Backward-compatible decoding when upgrading from v3.0 preferences.json
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        defaultMode = (try? c.decode(DisplayMode.self, forKey: .defaultMode)) ?? .cinematic
        preferMusicVideo = (try? c.decode(Bool.self, forKey: .preferMusicVideo)) ?? true
        chromeExtensionSync = (try? c.decode(Bool.self, forKey: .chromeExtensionSync)) ?? false
        reducedMotion = (try? c.decode(Bool.self, forKey: .reducedMotion)) ?? false
        batterySaver = (try? c.decode(Bool.self, forKey: .batterySaver)) ?? false
        edgeLighting = (try? c.decode(Bool.self, forKey: .edgeLighting)) ?? true
        edgeLightingIntensity = (try? c.decode(Double.self, forKey: .edgeLightingIntensity)) ?? 0.78
        edgeLightingColor = (try? c.decode(String.self, forKey: .edgeLightingColor)) ?? "auto"
        parallaxEnabled = (try? c.decode(Bool.self, forKey: .parallaxEnabled)) ?? true
        filmGrain = (try? c.decode(Bool.self, forKey: .filmGrain)) ?? false
        audioReactive = (try? c.decode(Bool.self, forKey: .audioReactive)) ?? false
        autoActivateOnIdle = (try? c.decode(Bool.self, forKey: .autoActivateOnIdle)) ?? false
        idleMinutes = (try? c.decode(Double.self, forKey: .idleMinutes)) ?? 3
        launchAtLogin = (try? c.decode(Bool.self, forKey: .launchAtLogin)) ?? false
        showQueue = (try? c.decode(Bool.self, forKey: .showQueue)) ?? true
        showRemainingTime = (try? c.decode(Bool.self, forKey: .showRemainingTime)) ?? false
        clockFormat24h = (try? c.decode(Bool.self, forKey: .clockFormat24h)) ?? true
        backgroundDim = (try? c.decode(Double.self, forKey: .backgroundDim)) ?? 0.24
        sphereCurvature = (try? c.decode(Double.self, forKey: .sphereCurvature)) ?? 0.76
        sphereBulge = (try? c.decode(Double.self, forKey: .sphereBulge)) ?? 0.58
        lyricsTimingOffset = (try? c.decode(Double.self, forKey: .lyricsTimingOffset)) ?? 0.0
    }
}

// MARK: - Full UI Snapshot

struct AppSnapshot: Codable {
    var playback: PlaybackState
    var loading: LoadingTrackState
    var queue: [QueueItem]
    var displayMode: DisplayMode
    var palette: ColorPalette
    var background: BackgroundAsset
    var customMappings: [CustomBackgroundMapping]
    var lyrics: LyricsPayload
    var connection: ConnectionInfo
    var audio: AudioReactiveState
    var preferences: UserPreferences
    var isPreviewMode: Bool
    var isFullscreen: Bool
    var videoBackgroundActive: Bool
    var extensionPath: String
}
