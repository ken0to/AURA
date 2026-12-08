import Foundation

// MARK: - ClipSearchService
// Automatically discovers real, high-resolution YouTube music videos, visualizers, live clips,
// and official artist music videos so almost every track in AURA plays a live fullscreen clip.
// Strictly filters out static "- Topic" art tracks, "(Official Audio)", lyric videos, reactions,
// covers, interviews, and Shorts.

enum ClipKind: String, Sendable {
    case trackOfficialMV
    case trackVisualizer
    case trackLive
    case artistOfficialMV
    case trackVisualFallback

    var label: String {
        switch self {
        case .trackOfficialMV: return "Music Video"
        case .trackVisualizer: return "Official Visualizer"
        case .trackLive: return "Live Clip"
        case .artistOfficialMV: return "Artist Clip"
        case .trackVisualFallback: return "Visual Clip"
        }
    }

    var shouldSyncTimestamp: Bool {
        self == .trackOfficialMV || self == .trackVisualizer
    }
}

struct ClipCandidate: Sendable, Equatable {
    let videoId: String
    let title: String
    let channel: String
    let durationSeconds: Double
    let kind: ClipKind
    let score: Double
}

actor ClipSearchService {
    static let shared = ClipSearchService()

    private let session: URLSession
    private var trackCache: [String: [ClipCandidate]] = [:]
    private var artistCache: [String: [ClipCandidate]] = [:]

    private static let hardRejectTerms: [String] = [
        "official audio", "(audio)", "[audio]", "audio only", "audio track",
        "lyric video", "lyrics video", "(lyrics)", "[lyrics]", "with lyrics", "sub español", "traducida", "traducao",
        "karaoke", "instrumental", "acapella", "a cappella",
        "sped up", "slowed", "reverb", "nightcore", "8d audio", "bass boosted",
        "reaction", "reacts", "review", "breakdown", "explained", "meaning",
        "tutorial", "how to", "lesson", "guitar cover", "piano cover", "drum cover", "vocal cover", "violin cover", "ukulele",
        "type beat", "free beat", "interview", "podcast", "full album", "1 hour", "10 hours", "1hr",
        "#shorts", "behind the scenes", "making of", "teaser", "trailer", "snippet", "unboxing"
    ]

    init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 8
        config.httpAdditionalHeaders = [
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
            "Accept-Language": "en-US,en;q=0.9"
        ]
        self.session = URLSession(configuration: config)
    }

    func findClips(
        title: String,
        artist: String,
        trackDuration: Double,
        excludeVideoId: String
    ) async -> [ClipCandidate] {
        let cleanTitle = sanitizeTitle(title)
        let cleanArtist = sanitizeArtist(artist)
        let normKey = "\(normalizeText(cleanTitle))||\(normalizeText(cleanArtist))"

        if let cached = trackCache[normKey] {
            return cached.filter { $0.videoId != excludeVideoId }
        }

        var collected: [ClipCandidate] = []
        var seenIds = Set<String>()
        if !excludeVideoId.isEmpty { seenIds.insert(excludeVideoId) }

        func appendUnique(_ list: [ClipCandidate]) {
            for item in list {
                if seenIds.insert(item.videoId).inserted {
                    collected.append(item)
                }
            }
        }

        // Pass 1: Exact track Official Music Video / Official Visualizer
        if !cleanTitle.isEmpty {
            let q1 = cleanArtist.isEmpty
                ? "\(cleanTitle) official music video"
                : "\(cleanTitle) \(cleanArtist) official music video"
            let raw1 = await searchYouTube(query: q1)
            let scored1 = scoreTrackCandidates(
                raw1,
                cleanTitle: cleanTitle,
                cleanArtist: cleanArtist,
                trackDuration: trackDuration
            )
            appendUnique(scored1)
        }

        // Pass 2: If fewer than 2 strong track clips, search Visualizer / Live Performance
        let strongTrackCount = collected.filter { $0.score >= 45 }.count
        if strongTrackCount < 2 && !cleanTitle.isEmpty {
            let q2 = cleanArtist.isEmpty
                ? "\(cleanTitle) official visualizer OR live performance"
                : "\(cleanTitle) \(cleanArtist) visualizer OR live performance"
            let raw2 = await searchYouTube(query: q2)
            let scored2 = scoreTrackCandidates(
                raw2,
                cleanTitle: cleanTitle,
                cleanArtist: cleanArtist,
                trackDuration: trackDuration
            )
            appendUnique(scored2)
        }

        // Pass 3: Artist Official Music Video pool (guarantees clips on album deep cuts & unreleased tracks!)
        if !cleanArtist.isEmpty {
            let artistPool = await fetchArtistClips(cleanArtist: cleanArtist)
            // Deterministic per-track rotation so consecutive songs by the same artist get fresh clips
            if !artistPool.isEmpty {
                let offset = abs(stableHash(cleanTitle)) % artistPool.count
                let rotated = Array(artistPool[offset...]) + Array(artistPool[..<offset])
                appendUnique(Array(rotated.prefix(4)))
            }
        }

        // Pass 4: For underground / EDM / remix tracks whose artist has no official MV pool,
        // search visual edit / festival / visualizer clips matching the track title
        if collected.isEmpty && !cleanTitle.isEmpty {
            let q4 = cleanArtist.isEmpty
                ? "\(cleanTitle) music video OR visualizer OR edit"
                : "\(cleanTitle) \(cleanArtist) music video OR edit"
            let raw4 = await searchYouTube(query: q4)
            let fallback = scoreFallbackCandidates(raw4, cleanTitle: cleanTitle, cleanArtist: cleanArtist)
            appendUnique(fallback)
        }

        // Sort: strong exact-track clips first, then rotated artist clips, then fallback
        let final = collected.sorted { a, b in
            let aTrack = (a.kind == .trackOfficialMV || a.kind == .trackVisualizer || a.kind == .trackLive)
            let bTrack = (b.kind == .trackOfficialMV || b.kind == .trackVisualizer || b.kind == .trackLive)
            if aTrack != bTrack { return aTrack }
            return a.score > b.score
        }

        let trimmed = Array(final.prefix(6))
        if !trimmed.isEmpty {
            trackCache[normKey] = trimmed
        }
        return trimmed
    }

    private func fetchArtistClips(cleanArtist: String) async -> [ClipCandidate] {
        let normArtist = normalizeText(cleanArtist)
        guard !normArtist.isEmpty else { return [] }
        if let cached = artistCache[normArtist] {
            return cached
        }

        var raw = await searchYouTube(query: "\(cleanArtist) official music video")
        var scored = scoreArtistCandidates(raw, cleanArtist: cleanArtist)

        if scored.isEmpty {
            raw = await searchYouTube(query: "\(cleanArtist) live OR visualizer OR concert")
            scored = scoreArtistCandidates(raw, cleanArtist: cleanArtist)
        }

        let top = Array(scored.prefix(8))
        artistCache[normArtist] = top
        return top
    }

    // MARK: - Candidate Scoring

    private struct RawVideo {
        let videoId: String
        let title: String
        let channel: String
        let durationSeconds: Double
    }

    private func scoreTrackCandidates(
        _ videos: [RawVideo],
        cleanTitle: String,
        cleanArtist: String,
        trackDuration: Double
    ) -> [ClipCandidate] {
        let normTargetTitle = normalizeText(cleanTitle)
        let normTargetArtist = normalizeText(cleanArtist)
        var out: [ClipCandidate] = []

        for v in videos {
            guard isPlayableClipCandidate(v) else { continue }
            let lowerTitle = v.title.lowercased()
            let lowerChannel = v.channel.lowercased()

            let normVidTitle = normalizeText(v.title)
            let normChannel = normalizeText(v.channel)

            // Require title match
            let titleMatches =
                normVidTitle.contains(normTargetTitle) ||
                tokenOverlap(normTargetTitle, normVidTitle) >= 0.65
            guard titleMatches else { continue }

            // Require artist match in title or channel when artist is known
            let artistMatches: Bool
            if normTargetArtist.isEmpty {
                artistMatches = true
            } else {
                artistMatches =
                    normVidTitle.contains(normTargetArtist) ||
                    normChannel.contains(normTargetArtist) ||
                    tokenOverlap(normTargetArtist, normVidTitle + " " + normChannel) >= 0.55
            }
            guard artistMatches else { continue }

            var score = 30.0
            var kind: ClipKind = .trackOfficialMV

            let isOfficialChannel =
                (!normTargetArtist.isEmpty && normChannel.contains(normTargetArtist)) ||
                lowerChannel.contains("vevo") ||
                lowerChannel.contains("records") ||
                lowerChannel.contains("music")

            if isOfficialChannel { score += 35 }

            if lowerTitle.contains("official music video") || lowerTitle.contains("official video") {
                score += 45
                kind = .trackOfficialMV
            } else if lowerTitle.contains("music video") || lowerTitle.contains("(mv)") || lowerTitle.contains("[mv]") || lowerTitle.contains(" m/v") {
                score += 32
                kind = .trackOfficialMV
            } else if lowerTitle.contains("official visualizer") || lowerTitle.contains("visualizer") || lowerTitle.contains("visualiser") {
                score += 28
                kind = .trackVisualizer
            } else if lowerTitle.contains("live") || lowerTitle.contains("performance") || lowerTitle.contains("colors") || lowerTitle.contains("tiny desk") || lowerTitle.contains("vevo") || lowerTitle.contains("concert") || lowerTitle.contains("festival") {
                score += 20
                kind = .trackLive
            } else if isOfficialChannel {
                // Official artist uploads like "Drake & 21 Savage - Jimmy Cooks" or "Kendrick Lamar - Swimming Pools (Drank)"
                // without "(Audio)" are usually the official music video!
                score += 26
                kind = .trackOfficialMV
            } else {
                // Unofficial upload without explicit MV/visualizer/live tag -> lower confidence
                score += 5
                kind = .trackVisualFallback
            }

            if trackDuration > 20 && v.durationSeconds > 30 {
                let diff = abs(v.durationSeconds - trackDuration)
                if diff <= 12 { score += 14 }
                else if diff <= 45 { score += 8 }
            }

            out.append(ClipCandidate(
                videoId: v.videoId,
                title: v.title,
                channel: v.channel,
                durationSeconds: v.durationSeconds,
                kind: kind,
                score: score
            ))
        }

        return out.sorted { $0.score > $1.score }
    }

    private func scoreArtistCandidates(_ videos: [RawVideo], cleanArtist: String) -> [ClipCandidate] {
        let normTargetArtist = normalizeText(cleanArtist)
        guard !normTargetArtist.isEmpty else { return [] }
        var out: [ClipCandidate] = []

        for v in videos {
            guard isPlayableClipCandidate(v) else { continue }
            let lowerTitle = v.title.lowercased()
            let lowerChannel = v.channel.lowercased()
            let normVidTitle = normalizeText(v.title)
            let normChannel = normalizeText(v.channel)

            let artistMatches =
                normChannel.contains(normTargetArtist) ||
                normVidTitle.contains(normTargetArtist) ||
                tokenOverlap(normTargetArtist, normVidTitle + " " + normChannel) >= 0.70
            guard artistMatches else { continue }

            var score = 20.0
            if normChannel.contains(normTargetArtist) || lowerChannel.contains("vevo") {
                score += 38
            }
            if lowerTitle.contains("official music video") || lowerTitle.contains("official video") {
                score += 35
            } else if lowerTitle.contains("music video") || lowerTitle.contains("visualizer") || lowerTitle.contains("live") || lowerTitle.contains("performance") {
                score += 20
            } else if normChannel.contains(normTargetArtist) || lowerChannel.contains("vevo") {
                score += 18
            } else {
                continue
            }

            out.append(ClipCandidate(
                videoId: v.videoId,
                title: v.title,
                channel: v.channel,
                durationSeconds: v.durationSeconds,
                kind: .artistOfficialMV,
                score: score
            ))
        }

        return out.sorted { $0.score > $1.score }
    }

    private func scoreFallbackCandidates(_ videos: [RawVideo], cleanTitle: String, cleanArtist: String) -> [ClipCandidate] {
        let normTargetTitle = normalizeText(cleanTitle)
        var out: [ClipCandidate] = []
        for v in videos {
            guard isPlayableClipCandidate(v) else { continue }
            let lowerTitle = v.title.lowercased()
            let normVidTitle = normalizeText(v.title)
            guard normVidTitle.contains(normTargetTitle) || tokenOverlap(normTargetTitle, normVidTitle) >= 0.55 else { continue }
            if lowerTitle.contains("video") || lowerTitle.contains("visualizer") || lowerTitle.contains("edit") || lowerTitle.contains("live") || lowerTitle.contains("amv") || lowerTitle.contains("clip") {
                out.append(ClipCandidate(
                    videoId: v.videoId,
                    title: v.title,
                    channel: v.channel,
                    durationSeconds: v.durationSeconds,
                    kind: .trackVisualFallback,
                    score: 18
                ))
            }
        }
        return out
    }

    private func isPlayableClipCandidate(_ v: RawVideo) -> Bool {
        guard v.videoId.count == 11 else { return false }
        // Duration between 45s and 11 minutes (skip Shorts & long mixes/podcasts)
        if v.durationSeconds > 0 && (v.durationSeconds < 45 || v.durationSeconds > 660) {
            return false
        }
        let lowerChannel = v.channel.lowercased()
        if lowerChannel.hasSuffix(" - topic") || lowerChannel.hasSuffix("- topic") {
            return false
        }
        let lowerTitle = v.title.lowercased()
        for bad in Self.hardRejectTerms {
            if lowerTitle.contains(bad) {
                return false
            }
        }
        return true
    }

    // MARK: - YouTube HTML Search Parser

    private func searchYouTube(query: String) async -> [RawVideo] {
        guard var comps = URLComponents(string: "https://www.youtube.com/results") else { return [] }
        comps.queryItems = [URLQueryItem(name: "search_query", value: query)]
        guard let url = comps.url,
              let (data, resp) = try? await session.data(from: url),
              let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let html = String(data: data, encoding: .utf8) else {
            return []
        }

        guard let jsonStr = extractInitialDataJSON(from: html),
              let jsonData = jsonStr.data(using: .utf8),
              let root = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
              let contents = root["contents"] as? [String: Any],
              let twoCol = contents["twoColumnSearchResultsRenderer"] as? [String: Any],
              let primary = twoCol["primaryContents"] as? [String: Any],
              let sectionList = primary["sectionListRenderer"] as? [String: Any],
              let sections = sectionList["contents"] as? [[String: Any]] else {
            return []
        }

        var results: [RawVideo] = []
        for sec in sections {
            guard let itemSec = sec["itemSectionRenderer"] as? [String: Any],
                  let items = itemSec["contents"] as? [[String: Any]] else { continue }
            for item in items {
                guard let vr = item["videoRenderer"] as? [String: Any],
                      let vid = vr["videoId"] as? String, !vid.isEmpty else { continue }
                let title = extractRunsText(vr["title"])
                let channel = extractRunsText(vr["ownerText"])
                let lengthText = (vr["lengthText"] as? [String: Any])?["simpleText"] as? String ?? ""
                let dur = parseDurationSeconds(lengthText)
                if !title.isEmpty {
                    results.append(RawVideo(videoId: vid, title: title, channel: channel, durationSeconds: dur))
                }
                if results.count >= 14 { break }
            }
            if results.count >= 14 { break }
        }
        return results
    }

    private func extractInitialDataJSON(from html: String) -> String? {
        let markers = ["var ytInitialData = ", "window[\"ytInitialData\"] = "]
        for marker in markers {
            guard let startRange = html.range(of: marker) else { continue }
            let tail = html[startRange.upperBound...]
            guard let endRange = tail.range(of: ";</script>") else { continue }
            return String(tail[..<endRange.lowerBound])
        }
        return nil
    }

    private func extractRunsText(_ obj: Any?) -> String {
        guard let dict = obj as? [String: Any] else { return "" }
        if let simple = dict["simpleText"] as? String { return simple }
        if let runs = dict["runs"] as? [[String: Any]] {
            return runs.compactMap { $0["text"] as? String }.joined()
        }
        return ""
    }

    private func parseDurationSeconds(_ str: String) -> Double {
        let parts = str.split(separator: ":").compactMap { Double($0) }
        if parts.count == 2 { return parts[0] * 60 + parts[1] }
        if parts.count == 3 { return parts[0] * 3600 + parts[1] * 60 + parts[2] }
        return 0
    }

    // MARK: - Helpers

    private func stableHash(_ s: String) -> Int {
        var h = 5381
        for byte in s.utf8 {
            h = ((h &<< 5) &+ h) &+ Int(byte)
        }
        return h
    }

    private func tokenOverlap(_ target: String, _ haystack: String) -> Double {
        let ta = Set(target.split(separator: " ").map(String.init).filter { $0.count >= 2 })
        let tb = Set(haystack.split(separator: " ").map(String.init).filter { $0.count >= 2 })
        guard !ta.isEmpty, !tb.isEmpty else { return 0 }
        return Double(ta.intersection(tb).count) / Double(ta.count)
    }

    private func normalizeText(_ str: String) -> String {
        let standardized = str
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "‘", with: "'")
            .lowercased()
        let chars = standardized.unicodeScalars.map { ch -> Character in
            (CharacterSet.alphanumerics.contains(ch) || ch == " ") ? Character(ch) : " "
        }
        return String(chars).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    private func sanitizeTitle(_ title: String) -> String {
        var cleaned = title
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "‘", with: "'")
        if let dash = cleaned.range(of: " - ") {
            let right = String(cleaned[dash.upperBound...]).trimmingCharacters(in: .whitespaces)
            if right.count >= 2 { cleaned = right }
        }
        let patterns = [
            #"\s*\((?:feat\.?|ft\.?|official\s+music\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lyrics|audio|visualizer|explicit|clean|hd|4k|remastered[^)]*|as\s+featured[^)]*)\)"#,
            #"\s*\[(?:official\s+music\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lyrics|audio|hd|4k|explicit|remastered[^\]]*)\]"#
        ]
        for p in patterns {
            if let regex = try? NSRegularExpression(pattern: p, options: .caseInsensitive) {
                cleaned = regex.stringByReplacingMatches(in: cleaned, range: NSRange(cleaned.startIndex..., in: cleaned), withTemplate: "")
            }
        }
        return cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func sanitizeArtist(_ artist: String) -> String {
        let separators = [" • ", " · ", ", ", " & ", " и ", " feat. ", " ft. ", " x ", " X "]
        var primary = artist
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "‘", with: "'")
        for sep in separators {
            if let range = primary.range(of: sep, options: .caseInsensitive) {
                primary = String(primary[..<range.lowerBound])
            }
        }
        if primary.hasSuffix(" - Topic") { primary = String(primary.dropLast(8)) }
        if primary.hasSuffix("VEVO") && primary.count > 4 { primary = String(primary.dropLast(4)) }
        return primary.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
