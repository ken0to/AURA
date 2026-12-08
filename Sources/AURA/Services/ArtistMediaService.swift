import CryptoKit
import Foundation

// MARK: - ArtistMediaService
// Dynamically resolves high-resolution artist photography from public music APIs (Deezer + Wikipedia),
// caches album artwork & artist images locally, and manages user-assigned custom photos & videos
// per artist, album, track, or global default.

actor ArtistMediaService {
    static let shared = ArtistMediaService()

    static let httpPort: UInt16 = 26543

    let baseDir: URL
    let artistCacheDir: URL
    let artworkCacheDir: URL
    let customMediaDir: URL
    private let mappingsFile: URL

    private var customMappings: [CustomBackgroundMapping] = []
    private var artistMissCache: Set<String> = []
    private let session: URLSession

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        self.baseDir = support.appendingPathComponent("AURA", isDirectory: true)
        self.artistCacheDir = baseDir.appendingPathComponent("ArtistCache", isDirectory: true)
        self.artworkCacheDir = baseDir.appendingPathComponent("ArtworkCache", isDirectory: true)
        self.customMediaDir = baseDir.appendingPathComponent("CustomMedia", isDirectory: true)
        self.mappingsFile = baseDir.appendingPathComponent("custom_backgrounds.json")

        let fm = FileManager.default
        try? fm.createDirectory(at: artistCacheDir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: artworkCacheDir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: customMediaDir, withIntermediateDirectories: true)

        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 10
        cfg.httpAdditionalHeaders = ["User-Agent": "AURA-macOS/3.0"]
        self.session = URLSession(configuration: cfg)

        if let data = try? Data(contentsOf: mappingsFile),
           let decoded = try? JSONDecoder().decode([CustomBackgroundMapping].self, from: data) {
            self.customMappings = decoded
        }
    }

    // MARK: - Custom Mappings

    func getCustomMappings() -> [CustomBackgroundMapping] {
        customMappings
    }

    func assignCustomMedia(scope: BackgroundScope, key: String, sourceFileURL: URL) -> CustomBackgroundMapping? {
        let ext = sourceFileURL.pathExtension.lowercased()
        let videoExts: Set<String> = ["mp4", "mov", "m4v", "webm"]
        let imageExts: Set<String> = ["jpg", "jpeg", "png", "webp", "heic", "avif", "gif"]
        let mediaType: String
        if videoExts.contains(ext) {
            mediaType = "video"
        } else if imageExts.contains(ext) {
            mediaType = "image"
        } else {
            return nil
        }

        let normalizedKey = scope == .global ? "global" : key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedKey.isEmpty else { return nil }

        let hash = sha256Hex("\(scope.rawValue)::\(normalizedKey.lowercased())::\(Date().timeIntervalSince1970)")
        let fileName = "\(hash.prefix(24)).\(ext)"
        let dest = customMediaDir.appendingPathComponent(fileName)

        do {
            if FileManager.default.fileExists(atPath: dest.path) {
                try FileManager.default.removeItem(at: dest)
            }
            try FileManager.default.copyItem(at: sourceFileURL, to: dest)
        } catch {
            print("AURA: Failed to copy custom media: \(error)")
            return nil
        }

        let mapping = CustomBackgroundMapping(
            scope: scope,
            key: normalizedKey,
            fileName: fileName,
            originalName: sourceFileURL.lastPathComponent,
            mediaType: mediaType
        )

        customMappings.removeAll { $0.id == mapping.id }
        customMappings.insert(mapping, at: 0)
        persistMappings()
        return mapping
    }

    func removeCustomMapping(id: String) {
        if let existing = customMappings.first(where: { $0.id == id }) {
            let fileURL = customMediaDir.appendingPathComponent(existing.fileName)
            try? FileManager.default.removeItem(at: fileURL)
        }
        customMappings.removeAll { $0.id == id }
        persistMappings()
    }

    private func persistMappings() {
        if let data = try? JSONEncoder().encode(customMappings) {
            try? data.write(to: mappingsFile)
        }
    }

    // MARK: - Resolve Background Asset for Current Track

    func resolveBackground(for track: Track, preferArtistPortrait: Bool = false) async -> BackgroundAsset {
        // 1. Check user-assigned custom backgrounds in priority order: track -> album -> artist -> global
        if let custom = matchingCustomMapping(for: track) {
            let localURL = "http://127.0.0.1:\(Self.httpPort)/media/custom/\(custom.fileName)"
            let kind: BackgroundAssetKind = custom.mediaType == "video" ? .customVideo : .customImage
            return BackgroundAsset(
                kind: kind,
                url: localURL,
                sourceLabel: "Custom \(custom.scope.rawValue.capitalized): \(custom.originalName)",
                artistName: primaryArtistName(from: track.artist)
            )
        }

        let artistName = primaryArtistName(from: track.artist)

        // 2. Optional artist portrait photography (when explicitly enabled)
        if preferArtistPortrait && !artistName.isEmpty {
            if let localArtistURL = await fetchOrLoadArtistPhoto(artistName: artistName) {
                return BackgroundAsset(
                    kind: .artistPhoto,
                    url: localArtistURL,
                    sourceLabel: "Artist Portrait · \(artistName)",
                    artistName: artistName
                )
            }
        }

        // 3. Default non-video fallback: tasteful blurred album artwork from the active track
        if !track.cachedArtworkUrl.isEmpty {
            return BackgroundAsset(
                kind: .artworkFallback,
                url: track.cachedArtworkUrl,
                sourceLabel: "Album Atmosphere",
                artistName: artistName
            )
        } else if !track.artworkUrl.isEmpty {
            return BackgroundAsset(
                kind: .artworkFallback,
                url: track.artworkUrl,
                sourceLabel: "Album Atmosphere",
                artistName: artistName
            )
        }

        return .default
    }

    private func matchingCustomMapping(for track: Track) -> CustomBackgroundMapping? {
        let trackKey = "\(track.title) — \(primaryArtistName(from: track.artist))".lowercased()
        let titleOnly = track.title.lowercased()
        let albumKey = track.album.lowercased()
        let artistKey = primaryArtistName(from: track.artist).lowercased()

        if !titleOnly.isEmpty,
           let m = customMappings.first(where: {
               $0.scope == .track && ($0.key.lowercased() == trackKey || $0.key.lowercased() == titleOnly)
           }) {
            return m
        }
        if !albumKey.isEmpty,
           let m = customMappings.first(where: { $0.scope == .album && $0.key.lowercased() == albumKey }) {
            return m
        }
        if !artistKey.isEmpty,
           let m = customMappings.first(where: { $0.scope == .artist && $0.key.lowercased() == artistKey }) {
            return m
        }
        return customMappings.first(where: { $0.scope == .global })
    }

    // MARK: - Artwork Caching + Palette Data

    func cacheArtwork(urlString: String) async -> (localURL: String, imageData: Data?) {
        let upgraded = upgradeArtworkURL(urlString)
        guard !upgraded.isEmpty, let remoteURL = URL(string: upgraded) else {
            return ("", nil)
        }

        let fileName = "\(sha256Hex(upgraded).prefix(28)).jpg"
        let dest = artworkCacheDir.appendingPathComponent(fileName)
        let localURL = "http://127.0.0.1:\(Self.httpPort)/media/artwork/\(fileName)"

        if let existing = try? Data(contentsOf: dest), !existing.isEmpty {
            return (localURL, existing)
        }

        guard let (data, resp) = try? await session.data(from: remoteURL),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              data.count > 512 else {
            return (upgraded, nil)
        }

        try? data.write(to: dest)
        return (localURL, data)
    }

    func upgradeArtworkURL(_ url: String) -> String {
        guard !url.isEmpty else { return "" }
        var upgraded = url
        if upgraded.contains("lh3.googleusercontent.com") || upgraded.contains("yt3.ggpht.com") {
            if let regex = try? NSRegularExpression(pattern: #"=w\d+-h\d+[^&?]*"#) {
                upgraded = regex.stringByReplacingMatches(
                    in: upgraded,
                    range: NSRange(upgraded.startIndex..., in: upgraded),
                    withTemplate: "=w1000-h1000-l90-rj"
                )
            } else if let regex = try? NSRegularExpression(pattern: #"=s\d+[^&?]*"#) {
                upgraded = regex.stringByReplacingMatches(
                    in: upgraded,
                    range: NSRange(upgraded.startIndex..., in: upgraded),
                    withTemplate: "=s1000-l90-rj"
                )
            }
        }
        return upgraded
    }

    // MARK: - Artist Portrait Fetching (Deezer Public API -> Wikipedia PageImages)

    private func fetchOrLoadArtistPhoto(artistName: String) async -> String? {
        let normalized = artistName.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return nil }

        let fileName = "\(sha256Hex(normalized).prefix(28)).jpg"
        let dest = artistCacheDir.appendingPathComponent(fileName)
        let localURL = "http://127.0.0.1:\(Self.httpPort)/media/artist/\(fileName)"

        if FileManager.default.fileExists(atPath: dest.path) {
            return localURL
        }
        if artistMissCache.contains(normalized) {
            return nil
        }

        // Source 1: Deezer public artist search (high-res 1000x1000 studio portraits, no auth required)
        if let photoURL = await fetchDeezerArtistPortraitURL(artistName: artistName),
           await downloadImage(from: photoURL, to: dest) {
            return localURL
        }

        // Source 2: Wikipedia PageImages fallback (high-res portrait)
        if let wikiURL = await fetchWikipediaArtistImageURL(artistName: artistName),
           await downloadImage(from: wikiURL, to: dest) {
            return localURL
        }

        artistMissCache.insert(normalized)
        return nil
    }

    private func fetchDeezerArtistPortraitURL(artistName: String) async -> URL? {
        guard var comps = URLComponents(string: "https://api.deezer.com/search/artist") else { return nil }
        comps.queryItems = [
            URLQueryItem(name: "q", value: artistName),
            URLQueryItem(name: "limit", value: "5")
        ]
        guard let url = comps.url,
              let (data, resp) = try? await session.data(from: url),
              let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = json["data"] as? [[String: Any]], !list.isEmpty else {
            return nil
        }

        let target = artistName.lowercased()
        let best = list.first(where: { ($0["name"] as? String)?.lowercased() == target }) ?? list[0]
        if let xl = best["picture_xl"] as? String, !xl.isEmpty, !xl.contains("images/artist//") {
            return URL(string: xl)
        }
        if let big = best["picture_big"] as? String, !big.isEmpty {
            return URL(string: big)
        }
        return nil
    }

    private func fetchWikipediaArtistImageURL(artistName: String) async -> URL? {
        guard var comps = URLComponents(string: "https://en.wikipedia.org/w/api.php") else { return nil }
        comps.queryItems = [
            URLQueryItem(name: "action", value: "query"),
            URLQueryItem(name: "titles", value: artistName),
            URLQueryItem(name: "prop", value: "pageimages"),
            URLQueryItem(name: "pithumbsize", value: "1200"),
            URLQueryItem(name: "redirects", value: "1"),
            URLQueryItem(name: "format", value: "json")
        ]
        guard let url = comps.url,
              let (data, resp) = try? await session.data(from: url),
              let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let query = json["query"] as? [String: Any],
              let pages = query["pages"] as? [String: Any] else {
            return nil
        }

        for (_, val) in pages {
            if let page = val as? [String: Any],
               let thumb = page["thumbnail"] as? [String: Any],
               let src = thumb["source"] as? String {
                return URL(string: src)
            }
        }
        return nil
    }

    private func downloadImage(from url: URL, to dest: URL) async -> Bool {
        guard let (data, resp) = try? await session.data(from: url),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              data.count > 2048 else {
            return false
        }
        do {
            try data.write(to: dest)
            return true
        } catch {
            return false
        }
    }

    // MARK: - Helpers

    func primaryArtistName(from raw: String) -> String {
        let separators = [" • ", " · ", ", ", " & ", " и ", " feat. ", " ft. ", " x ", " X "]
        var primary = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        for sep in separators {
            if let range = primary.range(of: sep) {
                primary = String(primary[..<range.lowerBound])
            }
        }
        // Strip trailing " - Topic" from YouTube auto-generated channels
        if primary.hasSuffix(" - Topic") {
            primary = String(primary.dropLast(" - Topic".count))
        }
        return primary.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func sha256Hex(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}
