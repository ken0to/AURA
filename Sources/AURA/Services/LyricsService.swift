import Foundation

// MARK: - LyricsService
// Verified LRCLIB client + YouTube Music Video caption cross-correlation aligner.
// 1. Strictly validates title, artist, and duration so unrelated tracks never match.
// 2. Scores all verified synced LRCLIB candidates to reject "poisoned" music-video entries
//    (audio-track timestamps pasted onto a longer music-video duration) and prefer true video-timed LRC.
// 3. When playing a Music Video whose LRCLIB timestamps are still audio-timed (e.g. a 30s cinematic intro
//    before vocals start), aligns LRCLIB timestamps against the playing video's exact YouTube captionTracks
//    using multi-line median offset clustering. If no confident alignment exists for a mismatched MV,
//    suppresses out-of-sync lyrics rather than flashing vocals before singing starts.

struct CaptionCue: Sendable {
    let t: Double
    let d: Double
    let text: String
}

struct LyricsFetchResult: Sendable {
    let payload: LyricsPayload
    let needsVideoAlignment: Bool
    let rawLines: [LyricLine]
}

actor LyricsService {
    static let shared = LyricsService()

    private let baseURL = "https://lrclib.net/api"
    private let session: URLSession
    private var memoryCache: [String: LyricsFetchResult] = [:]
    private var videoAlignedCache: [String: LyricsPayload] = [:]
    private let cacheDir: URL

    private static let stopwords: Set<String> = [
        "the", "and", "you", "for", "that", "this", "with", "from",
        "your", "just", "like", "yeah", "what", "when", "they", "have",
        "know", "dont", "cant", "wont", "aint", "got", "all", "are", "but", "not"
    ]

    init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 10
        config.httpAdditionalHeaders = ["User-Agent": "AURA-macOS/4.2 (https://github.com/aura-music)"]
        self.session = URLSession(configuration: config)

        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        self.cacheDir = support.appendingPathComponent("AURA/LyricsCacheV2", isDirectory: true)
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
    }

    func normalizedKey(title: String, artist: String, duration: Double = 0) -> String {
        let ct = normalizeText(sanitizeTitle(title))
        let ca = normalizeText(sanitizeArtist(artist))
        let durBucket = duration > 15 ? Int(round(duration / 5.0) * 5) : 0
        return "\(ct)||\(ca)||\(durBucket)"
    }

    func cachedVideoAligned(videoId: String, trackId: String) -> LyricsPayload? {
        guard !videoId.isEmpty, let cached = videoAlignedCache[videoId] else { return nil }
        return LyricsPayload(trackId: trackId, status: cached.status, isSynced: cached.isSynced, lines: cached.lines)
    }

    func fetchLyrics(
        trackId: String,
        videoId: String,
        title: String,
        artist: String,
        album: String,
        duration: Double,
        hasPlayableVideo: Bool,
        captions: [CaptionCue]? = nil
    ) async -> LyricsFetchResult {
        if !videoId.isEmpty, let aligned = videoAlignedCache[videoId] {
            let payload = LyricsPayload(trackId: trackId, status: aligned.status, isSynced: aligned.isSynced, lines: aligned.lines)
            return LyricsFetchResult(payload: payload, needsVideoAlignment: false, rawLines: aligned.lines)
        }

        let cleanTitle = sanitizeTitle(title)
        let cleanArtist = sanitizeArtist(artist)
        let cacheKey = normalizedKey(title: title, artist: artist, duration: duration)

        var baseResult: LyricsFetchResult?
        if let cached = memoryCache[cacheKey] {
            baseResult = LyricsFetchResult(
                payload: LyricsPayload(trackId: trackId, status: cached.payload.status, isSynced: cached.payload.isSynced, lines: cached.payload.lines),
                needsVideoAlignment: cached.needsVideoAlignment,
                rawLines: cached.rawLines
            )
        } else {
            baseResult = await fetchBestLRCLIBCandidate(
                trackId: trackId,
                title: cleanTitle,
                artist: cleanArtist,
                album: album,
                duration: duration,
                hasPlayableVideo: hasPlayableVideo
            )
            if let res = baseResult, !res.rawLines.isEmpty {
                memoryCache[cacheKey] = res
            }
        }

        guard let res = baseResult, !res.rawLines.isEmpty else {
            return LyricsFetchResult(
                payload: LyricsPayload(trackId: trackId, status: "unavailable", isSynced: false, lines: []),
                needsVideoAlignment: false,
                rawLines: []
            )
        }

        // If we already have YouTube video captions for this videoId, align now!
        if let captions {
            return applyCaptionAlignment(
                rawLines: res.rawLines,
                needsVideoAlignment: res.needsVideoAlignment,
                hasPlayableVideo: hasPlayableVideo,
                captions: captions,
                trackId: trackId,
                videoId: videoId,
                duration: duration
            )
        }

        // If this is a music video whose LRCLIB timestamps look copied from a shorter audio track,
        // hold back premature display until YouTube captions arrive to align it!
        if res.needsVideoAlignment {
            return LyricsFetchResult(
                payload: LyricsPayload(trackId: trackId, status: "loading", isSynced: false, lines: []),
                needsVideoAlignment: true,
                rawLines: res.rawLines
            )
        }

        return res
    }

    func applyCaptionAlignment(
        rawLines: [LyricLine],
        needsVideoAlignment: Bool,
        hasPlayableVideo: Bool,
        captions: [CaptionCue],
        trackId: String,
        videoId: String,
        duration: Double
    ) -> LyricsFetchResult {
        guard !rawLines.isEmpty else {
            return LyricsFetchResult(
                payload: LyricsPayload(trackId: trackId, status: "unavailable", isSynced: false, lines: []),
                needsVideoAlignment: false,
                rawLines: []
            )
        }

        if let offset = computeCaptionOffset(lines: rawLines, captions: captions, duration: duration) {
            let finalLines: [LyricLine]
            if abs(offset) >= 1.2 {
                finalLines = rawLines.map { line in
                    LyricLine(timestamp: max(0.0, line.timestamp + offset), text: line.text)
                }
            } else {
                finalLines = rawLines
            }
            let payload = LyricsPayload(trackId: trackId, status: "available", isSynced: true, lines: finalLines)
            if !videoId.isEmpty {
                videoAlignedCache[videoId] = payload
            }
            return LyricsFetchResult(payload: payload, needsVideoAlignment: false, rawLines: rawLines)
        }

        // Could not confidently align with captions.
        // If we KNOW the LRCLIB timestamps are from a shorter audio version pasted onto a longer
        // music video, suppress out-of-sync lyrics instead of showing vocals before singing starts!
        if needsVideoAlignment {
            let payload = LyricsPayload(trackId: trackId, status: "unavailable", isSynced: false, lines: [])
            if !videoId.isEmpty {
                videoAlignedCache[videoId] = payload
            }
            return LyricsFetchResult(payload: payload, needsVideoAlignment: false, rawLines: rawLines)
        }

        let payload = LyricsPayload(trackId: trackId, status: "available", isSynced: true, lines: rawLines)
        if !videoId.isEmpty && !hasPlayableVideo {
            videoAlignedCache[videoId] = payload
        }
        return LyricsFetchResult(payload: payload, needsVideoAlignment: false, rawLines: rawLines)
    }

    // MARK: - LRCLIB Multi-Candidate Search & Poisoned-MV Detection

    private struct EvaluatedCandidate {
        let duration: Double
        let lines: [LyricLine]
        let isPoisonedAudioCopy: Bool
        let score: Double
    }

    private func fetchBestLRCLIBCandidate(
        trackId: String,
        title: String,
        artist: String,
        album: String,
        duration: Double,
        hasPlayableVideo: Bool
    ) async -> LyricsFetchResult? {
        guard !title.isEmpty else { return nil }

        var allObjects: [[String: Any]] = []

        // 1. Structured /api/search?track_name=&artist_name= (returns up to 20 candidates so we can compare MV vs Audio!)
        if var comps = URLComponents(string: "\(baseURL)/search") {
            var items = [URLQueryItem(name: "track_name", value: title)]
            if !artist.isEmpty {
                items.append(URLQueryItem(name: "artist_name", value: artist))
            }
            comps.queryItems = items
            if let objs = await fetchSearchArray(url: comps.url) {
                allObjects.append(contentsOf: objs)
            }
        }

        // 2. Broad /api/search?q=<title> <artist> (catches curly apostrophe / featured-artist variants)
        if !artist.isEmpty, var comps = URLComponents(string: "\(baseURL)/search") {
            comps.queryItems = [URLQueryItem(name: "q", value: "\(title) \(artist)")]
            if let objs = await fetchSearchArray(url: comps.url) {
                allObjects.append(contentsOf: objs)
            }
        }

        // 3. Exact /api/get fallback if searches returned nothing
        if allObjects.isEmpty, duration > 15, !artist.isEmpty, var comps = URLComponents(string: "\(baseURL)/get") {
            var items = [
                URLQueryItem(name: "track_name", value: title),
                URLQueryItem(name: "artist_name", value: artist),
                URLQueryItem(name: "duration", value: String(Int(round(duration))))
            ]
            if !album.isEmpty {
                items.append(URLQueryItem(name: "album_name", value: album))
            }
            comps.queryItems = items
            if let url = comps.url,
               let (data, resp) = try? await session.data(from: url),
               let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                allObjects.append(obj)
            }
        }

        // Deduplicate by LRCLIB id
        var seenIds = Set<Int>()
        let uniqueObjects = allObjects.filter { obj in
            if let id = obj["id"] as? Int {
                return seenIds.insert(id).inserted
            }
            return true
        }

        // STRICT VERIFICATION: title & artist must match!
        // Note: allow wider duration window (+90s) during collection ONLY so we can discover the canonical
        // audio duration vs music-video duration and detect poisoned MV entries accurately.
        let matchingTrackObjects = uniqueObjects.filter {
            resultMatchesTrack($0, targetTitle: title, targetArtist: artist, targetDuration: duration, maxDurationDelta: 95)
        }

        // Parse synced candidates
        var parsed: [(dur: Double, lines: [LyricLine])] = []
        for obj in matchingTrackObjects {
            guard let synced = obj["syncedLyrics"] as? String,
                  !synced.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                continue
            }
            let lines = Self.parseLRC(synced)
            guard lines.count >= 3 else { continue }
            let candDur = obj["duration"] as? Double ?? 0
            parsed.append((dur: candDur, lines: lines))
        }
        guard !parsed.isEmpty else { return nil }

        // Estimate canonical audio track duration (shortest sensible matching version >= 60s, or min > 20s)
        let validDurs = parsed.map(\.dur).filter { $0 > 20 }.sorted()
        let canonicalAudioDur = validDurs.first(where: { $0 >= 60 }) ?? validDurs.first ?? 0

        // Filter to candidates within a reasonable duration range of the playing track
        // (or keep best audio candidate for caption alignment if playing a longer music video)
        let evaluated: [EvaluatedCandidate] = parsed.compactMap { item in
            let firstTs = item.lines.first!.timestamp
            let lastTs = item.lines.last!.timestamp
            let durDelta = duration > 15 && item.dur > 10 ? abs(item.dur - duration) : 0

            // Reject wildly unrelated remixes/skits if not a video-vs-audio case
            if duration > 20 && item.dur > 10 && durDelta > 90 {
                return nil
            }

            // Detect poisoned audio-timed LRC pasted onto a longer Music Video duration:
            // e.g. B's On The Table (168s MV, 138s audio, LRC 1.01s..132.96s)
            // or God's Plan [1] (356s MV, 199s audio, LRC 3.24s..161.57s)
            let tailGap = duration > 20 ? (duration - lastTs) : 0
            let isMuchLongerThanAudio = canonicalAudioDur > 30 && duration > 40 && (duration - canonicalAudioDur >= 14)
            let fitsInsideShorterAudio = canonicalAudioDur > 30 && lastTs <= canonicalAudioDur + 6
            let isPoisonedAudioCopy =
                (duration > 40) &&
                (tailGap >= 24) &&
                (firstTs < 8.0) &&
                (isMuchLongerThanAudio && fitsInsideShorterAudio)

            // Score: strongly prefer genuine duration-matched non-poisoned entries!
            var score = 0.0
            if !isPoisonedAudioCopy {
                score += 1000.0
            }
            if duration > 15 && item.dur > 10 {
                score -= durDelta * 2.5
                let coverage = min(1.0, lastTs / max(1.0, duration))
                score += coverage * 80.0
            }
            if item.lines.count >= 10 {
                score += 20.0
            }

            return EvaluatedCandidate(
                duration: item.dur,
                lines: item.lines,
                isPoisonedAudioCopy: isPoisonedAudioCopy,
                score: score
            )
        }

        guard let best = evaluated.max(by: { $0.score < $1.score }) else { return nil }

        // Determine whether this candidate needs YouTube caption alignment before being shown
        let bestFirst = best.lines.first!.timestamp
        let bestLast = best.lines.last!.timestamp
        let bestTailGap = duration > 20 ? (duration - bestLast) : 0
        let durationMismatch = duration > 20 && best.duration > 10 && abs(best.duration - duration) >= 14
        let needsAlignment =
            best.isPoisonedAudioCopy ||
            (hasPlayableVideo && durationMismatch) ||
            (hasPlayableVideo && duration > 45 && bestFirst < 7.0 && bestTailGap >= 28 && canonicalAudioDur > 30 && (duration - canonicalAudioDur) >= 14)

        let payload = LyricsPayload(
            trackId: trackId,
            status: needsAlignment ? "loading" : "available",
            isSynced: !needsAlignment,
            lines: needsAlignment ? [] : best.lines
        )
        return LyricsFetchResult(payload: payload, needsVideoAlignment: needsAlignment, rawLines: best.lines)
    }

    private func fetchSearchArray(url: URL?) async -> [[String: Any]]? {
        guard let url,
              let (data, resp) = try? await session.data(from: url),
              let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return nil
        }
        return arr
    }

    // MARK: - YouTube Caption Cross-Correlation Aligner

    private func computeCaptionOffset(lines: [LyricLine], captions: [CaptionCue], duration: Double) -> Double? {
        guard !lines.isEmpty, !captions.isEmpty else { return nil }

        // Build 1-cue and 2-cue sliding windows from YouTube captions (handles ASR line splits)
        struct CapWindow {
            let t: Double
            let tokens: Set<String>
        }

        var windows: [CapWindow] = []
        windows.reserveCapacity(captions.count * 2)
        for i in 0..<captions.count {
            let t1 = contentTokens(captions[i].text)
            if !t1.isEmpty {
                windows.append(CapWindow(t: captions[i].t, tokens: t1))
            }
            if i + 1 < captions.count && (captions[i + 1].t - captions[i].t) <= 6.5 {
                let merged = t1.union(contentTokens(captions[i + 1].text))
                if merged.count > t1.count {
                    windows.append(CapWindow(t: captions[i].t, tokens: merged))
                }
            }
        }
        guard !windows.isEmpty else { return nil }

        struct Vote {
            let lineIdx: Int
            let delta: Double
            let weight: Double
        }

        var votes: [Vote] = []
        let sampleLines = Array(lines.prefix(40))
        let maxShift = max(120.0, duration * 0.5)

        for (idx, line) in sampleLines.enumerated() {
            let lineTokens = contentTokens(line.text)
            guard !lineTokens.isEmpty else { continue }

            var bestWindowDelta: Double?
            var bestWindowScore = 0.0

            for win in windows {
                let delta = win.t - line.timestamp
                if delta < -20.0 || delta > maxShift { continue }

                let common = lineTokens.intersection(win.tokens)
                guard !common.isEmpty else { continue }

                let hasStrongLongWord = common.contains { $0.count >= 6 }
                let ratio = Double(common.count) / Double(lineTokens.count)

                if common.count >= 2 || (hasStrongLongWord && ratio >= 0.45) {
                    let score = Double(common.count) * 1.5 + ratio * 2.0
                    if score > bestWindowScore {
                        bestWindowScore = score
                        bestWindowDelta = delta
                    }
                }
            }

            if let d = bestWindowDelta, bestWindowScore >= 2.0 {
                votes.append(Vote(lineIdx: idx, delta: d, weight: bestWindowScore))
            }
        }

        guard votes.count >= 2 else { return nil }

        // Find densest ±2.5s offset cluster across distinct lyric lines
        var bestCluster: [Vote] = []
        var bestWeight = 0.0

        for center in votes {
            var seenLines = Set<Int>()
            var cluster: [Vote] = []
            var totalW = 0.0
            for v in votes where abs(v.delta - center.delta) <= 2.5 {
                if seenLines.insert(v.lineIdx).inserted {
                    cluster.append(v)
                    totalW += v.weight
                }
            }
            if cluster.count >= 2 && totalW > bestWeight {
                bestWeight = totalW
                bestCluster = cluster
            }
        }

        guard bestCluster.count >= 2, bestWeight >= 4.5 else { return nil }

        // Weighted median of the winning cluster
        let sortedDeltas = bestCluster.map(\.delta).sorted()
        let medianDelta = sortedDeltas[sortedDeltas.count / 2]

        // Sanity bounds against track duration
        if let first = lines.first, first.timestamp + medianDelta < -1.5 {
            return nil
        }
        if duration > 20, let last = lines.last, last.timestamp + medianDelta > duration + 14.0 {
            return nil
        }

        return medianDelta
    }

    private func contentTokens(_ text: String) -> Set<String> {
        let norm = normalizeText(text)
        var out = Set<String>()
        for raw in norm.split(separator: " ") {
            var w = String(raw)
            // Normalize -ing -> -in so "acting" matches "actin'" in hip-hop/pop lyrics
            if w.count >= 5 && w.hasSuffix("ing") {
                w = String(w.dropLast(1))
            }
            if w.count >= 3 && !Self.stopwords.contains(w) {
                out.insert(w)
            }
        }
        return out
    }

    // MARK: - Strict Track Verification

    private func resultMatchesTrack(
        _ obj: [String: Any],
        targetTitle: String,
        targetArtist: String,
        targetDuration: Double,
        maxDurationDelta: Double = 28
    ) -> Bool {
        let candTitle = sanitizeTitle(obj["trackName"] as? String ?? obj["name"] as? String ?? "")
        let candArtist = sanitizeArtist(obj["artistName"] as? String ?? "")

        let normTargetTitle = normalizeText(targetTitle)
        let normCandTitle = normalizeText(candTitle)
        guard !normTargetTitle.isEmpty, !normCandTitle.isEmpty else { return false }

        let titleOk: Bool
        if normTargetTitle == normCandTitle {
            titleOk = true
        } else if normTargetTitle.count >= 4 && normCandTitle.count >= 4 &&
                    (normTargetTitle.contains(normCandTitle) || normCandTitle.contains(normTargetTitle)) {
            let ratio = Double(min(normTargetTitle.count, normCandTitle.count)) / Double(max(normTargetTitle.count, normCandTitle.count))
            titleOk = ratio >= 0.65
        } else {
            titleOk = tokenSimilarity(normTargetTitle, normCandTitle) >= 0.72
        }
        guard titleOk else { return false }

        let normTargetArtist = normalizeText(targetArtist)
        let normCandArtist = normalizeText(candArtist)
        if !normTargetArtist.isEmpty && !normCandArtist.isEmpty {
            let artistOk =
                normTargetArtist == normCandArtist ||
                normTargetArtist.contains(normCandArtist) ||
                normCandArtist.contains(normTargetArtist) ||
                tokenSimilarity(normTargetArtist, normCandArtist) >= 0.50
            guard artistOk else { return false }
        }

        if targetDuration > 20, let candDur = obj["duration"] as? Double, candDur > 10 {
            if abs(candDur - targetDuration) > maxDurationDelta {
                return false
            }
        }

        return true
    }

    private func tokenSimilarity(_ a: String, _ b: String) -> Double {
        let ta = Set(a.split(separator: " ").map(String.init))
        let tb = Set(b.split(separator: " ").map(String.init))
        guard !ta.isEmpty, !tb.isEmpty else { return 0 }
        let inter = Double(ta.intersection(tb).count)
        let denom = Double(max(ta.count, tb.count))
        return inter / denom
    }

    // MARK: - LRC Parser (strips non-vocal markers & credit lines)

    static func parseLRC(_ lrc: String) -> [LyricLine] {
        var lines: [LyricLine] = []
        let pattern = #"\[(\d{1,2}):(\d{2})(?:[\.:](\d{2,3}))?\]"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        let nonVocalRegex = try? NSRegularExpression(
            pattern: #"^[\[\(]?\s*(?:intro|outro|instrumental|music|interlude|verse\s*\d*|chorus|hook|bridge|pre-?chorus|refrain|break|solo|applause)\s*[\]\)]?$"#,
            options: .caseInsensitive
        )

        for rawLine in lrc.components(separatedBy: .newlines) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }
            let ns = trimmed as NSString
            let matches = regex.matches(in: trimmed, range: NSRange(location: 0, length: ns.length))
            guard !matches.isEmpty else { continue }

            let lastEnd = matches.last!.range.location + matches.last!.range.length
            let text = ns.substring(from: lastEnd).trimmingCharacters(in: .whitespaces)
            guard !text.isEmpty else { continue }

            // Skip pure musical symbols / punctuation (e.g., "♪", "♫", "...")
            if !text.unicodeScalars.contains(where: { CharacterSet.alphanumerics.contains($0) }) {
                continue
            }
            // Skip section headers like "[Intro]", "(Instrumental)", "[Chorus]"
            if let nvr = nonVocalRegex,
               nvr.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil {
                continue
            }
            // Skip metadata/credit lines
            let lower = text.lowercased()
            if lower.hasPrefix("作词") || lower.hasPrefix("作曲") || lower.hasPrefix("lyrics by") || lower.hasPrefix("produced by") {
                continue
            }

            for match in matches {
                let minStr = ns.substring(with: match.range(at: 1))
                let secStr = ns.substring(with: match.range(at: 2))
                var frac = 0.0
                if match.range(at: 3).location != NSNotFound {
                    let fracStr = ns.substring(with: match.range(at: 3))
                    let val = Double(fracStr) ?? 0
                    frac = fracStr.count == 3 ? val / 1000.0 : val / 100.0
                }
                let ts = (Double(minStr) ?? 0) * 60.0 + (Double(secStr) ?? 0) + frac
                lines.append(LyricLine(timestamp: ts, text: text))
            }
        }

        return lines.sorted { $0.timestamp < $1.timestamp }
    }

    // MARK: - Normalization Helpers

    private func normalizeText(_ str: String) -> String {
        let standardized = str
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "‘", with: "'")
            .replacingOccurrences(of: "“", with: "\"")
            .replacingOccurrences(of: "”", with: "\"")
            .lowercased()
        let allowed = standardized.unicodeScalars.map { ch -> Character in
            if CharacterSet.alphanumerics.contains(ch) || ch == " " {
                return Character(ch)
            }
            return " "
        }
        return String(allowed)
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
    }

    private func sanitizeTitle(_ title: String) -> String {
        var cleaned = title
            .replacingOccurrences(of: "’", with: "'")
            .replacingOccurrences(of: "‘", with: "'")

        if let dash = cleaned.range(of: " - ") {
            let right = String(cleaned[dash.upperBound...]).trimmingCharacters(in: .whitespaces)
            if right.count >= 2 {
                cleaned = right
            }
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
        if primary.hasSuffix(" - Topic") {
            primary = String(primary.dropLast(" - Topic".count))
        }
        if primary.hasSuffix("VEVO") && primary.count > 4 {
            primary = String(primary.dropLast(4))
        }
        return primary.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
