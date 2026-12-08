import Foundation
import Network

// MARK: - LocalBridgeServer
// Dual local server strictly bound to 127.0.0.1:
// 1. WebSocket server (port 26542) for real-time bidirectional Chrome Extension <-> AURA communication.
// 2. HTTP server (port 26543) serving bundled web UI, cached artist/album imagery, Range-enabled
//    local video wallpapers, and an HTTP state/command fallback endpoint (/api/state, /api/health).

final class LocalBridgeServer {
    let wsPort: UInt16
    let httpPort: UInt16
    let webRootURL: URL

    var onExtensionMessage: ((Data) -> Void)?
    var onConnectionCountChanged: ((Int) -> Void)?

    private var wsListener: NWListener?
    private var httpListener: NWListener?
    private var wsConnections: [NWConnection] = []
    private var pendingHttpCommands: [[String: Any]] = []

    private let wsQueue = DispatchQueue(label: "aura.bridge.ws", qos: .userInitiated)
    private let httpQueue = DispatchQueue(label: "aura.bridge.http", qos: .userInitiated)

    init(wsPort: UInt16 = 26542, httpPort: UInt16 = 26543, webRootURL: URL) {
        self.wsPort = wsPort
        self.httpPort = httpPort
        self.webRootURL = webRootURL
    }

    func start() {
        startWebSocketServer()
        startHTTPServer()
    }

    func stop() {
        wsQueue.async { [weak self] in
            self?.wsConnections.forEach { $0.cancel() }
            self?.wsConnections.removeAll()
            self?.wsListener?.cancel()
            self?.wsListener = nil
        }
        httpQueue.async { [weak self] in
            self?.httpListener?.cancel()
            self?.httpListener = nil
        }
    }

    // MARK: - Send Command to Extension

    func sendCommand(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        wsQueue.async { [weak self] in
            guard let self else { return }
            if self.wsConnections.isEmpty {
                // Queue for HTTP fallback polling if WS is temporarily reconnecting
                self.httpQueue.async {
                    self.pendingHttpCommands.append(payload)
                    if self.pendingHttpCommands.count > 12 {
                        self.pendingHttpCommands.removeFirst()
                    }
                }
                return
            }
            for conn in self.wsConnections {
                self.sendWebSocketText(data, on: conn)
            }
        }
    }

    // MARK: - WebSocket Server (127.0.0.1:26542)

    private func startWebSocketServer() {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: NWEndpoint.Host("127.0.0.1"),
            port: NWEndpoint.Port(rawValue: wsPort)!
        )

        let wsOptions = NWProtocolWebSocket.Options()
        wsOptions.autoReplyPing = true
        wsOptions.maximumMessageSize = 4 * 1024 * 1024
        params.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

        do {
            let listener = try NWListener(using: params)
            self.wsListener = listener

            listener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    print("AURA: WebSocket bridge listening on ws://127.0.0.1:\(self.wsPort)")
                case .failed(let error):
                    print("AURA: WebSocket listener failed: \(error)")
                default:
                    break
                }
            }

            listener.newConnectionHandler = { [weak self] conn in
                self?.acceptWebSocket(conn)
            }

            listener.start(queue: wsQueue)
        } catch {
            print("AURA: Failed to create WebSocket listener: \(error)")
        }
    }

    private func acceptWebSocket(_ connection: NWConnection) {
        wsConnections.append(connection)

        connection.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                print("AURA: Chrome extension WebSocket connected (total: \(self.wsConnections.count))")
                self.onConnectionCountChanged?(self.wsConnections.count)
                // Ask extension immediately for current YouTube Music state
                if let helloData = try? JSONSerialization.data(withJSONObject: [
                    "type": "hello",
                    "version": "3.0",
                    "command": "getState"
                ]) {
                    self.sendWebSocketText(helloData, on: connection)
                }
                self.receiveWebSocket(on: connection)
            case .failed, .cancelled:
                self.wsConnections.removeAll { $0 === connection }
                self.onConnectionCountChanged?(self.wsConnections.count)
            default:
                break
            }
        }

        connection.start(queue: wsQueue)
    }

    private func receiveWebSocket(on connection: NWConnection) {
        connection.receiveMessage { [weak self] data, context, isComplete, error in
            guard let self else { return }
            if let error {
                print("AURA: WebSocket receive error: \(error)")
                connection.cancel()
                return
            }

            if let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
                if metadata.opcode == .close {
                    connection.cancel()
                    return
                }
            }

            if let data, !data.isEmpty {
                self.onExtensionMessage?(data)
            }

            self.receiveWebSocket(on: connection)
        }
    }

    private func sendWebSocketText(_ data: Data, on connection: NWConnection) {
        let meta = NWProtocolWebSocket.Metadata(opcode: .text)
        let ctx = NWConnection.ContentContext(identifier: "aura-ws-text", metadata: [meta])
        connection.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { error in
            if let error {
                print("AURA: WebSocket send error: \(error)")
            }
        })
    }

    // MARK: - Local HTTP Server (127.0.0.1:26543)

    private func startHTTPServer() {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: NWEndpoint.Host("127.0.0.1"),
            port: NWEndpoint.Port(rawValue: httpPort)!
        )

        do {
            let listener = try NWListener(using: params)
            self.httpListener = listener

            listener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                if case .ready = state {
                    print("AURA: Local HTTP media/UI server listening on http://127.0.0.1:\(self.httpPort)")
                } else if case .failed(let error) = state {
                    print("AURA: Local HTTP listener failed: \(error)")
                }
            }

            listener.newConnectionHandler = { [weak self] conn in
                self?.handleHTTPConnection(conn)
            }

            listener.start(queue: httpQueue)
        } catch {
            print("AURA: Failed to start HTTP server: \(error)")
        }
    }

    private func handleHTTPConnection(_ conn: NWConnection) {
        conn.start(queue: httpQueue)
        readHTTPRequest(on: conn, buffer: Data())
    }

    private func readHTTPRequest(on conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else { conn.cancel(); return }
            if let error {
                _ = error
                conn.cancel()
                return
            }

            var accumulated = buffer
            if let data { accumulated.append(data) }

            let separator = Data("\r\n\r\n".utf8)
            guard let headerRange = accumulated.range(of: separator) else {
                if isComplete || accumulated.count > 1_048_576 {
                    conn.cancel()
                } else {
                    self.readHTTPRequest(on: conn, buffer: accumulated)
                }
                return
            }

            let headerData = accumulated[..<headerRange.lowerBound]
            let bodyStart = headerRange.upperBound
            let headerStr = String(data: headerData, encoding: .utf8) ?? ""
            let lines = headerStr.components(separatedBy: "\r\n")
            guard let requestLine = lines.first else { conn.cancel(); return }

            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                if let colon = line.firstIndex(of: ":") {
                    let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                    let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    headers[k] = v
                }
            }

            let contentLength = Int(headers["content-length"] ?? "0") ?? 0
            let currentBodyLen = accumulated.count - bodyStart
            if currentBodyLen < contentLength && !isComplete {
                self.readHTTPRequest(on: conn, buffer: accumulated)
                return
            }

            let bodyData = accumulated.subdata(in: bodyStart..<min(accumulated.count, bodyStart + contentLength))
            let parts = requestLine.components(separatedBy: " ")
            let method = parts.count > 0 ? parts[0] : "GET"
            let rawPath = parts.count > 1 ? parts[1] : "/"
            let pathOnly = rawPath.components(separatedBy: "?").first ?? "/"

            self.routeHTTP(method: method, path: pathOnly, headers: headers, body: bodyData, on: conn)
        }
    }

    private func routeHTTP(method: String, path: String, headers: [String: String], body: Data, on conn: NWConnection) {
        if method == "OPTIONS" {
            sendHTTPResponse(status: "204 No Content", contentType: "text/plain", body: Data(), on: conn)
            return
        }

        if path == "/api/health" {
            let payload = #"{"app":"AURA","version":"3.0","wsPort":\#(wsPort)}"#
            sendHTTPResponse(status: "200 OK", contentType: "application/json", body: Data(payload.utf8), on: conn)
            return
        }

        if path == "/api/state" && method == "POST" {
            if !body.isEmpty {
                onExtensionMessage?(body)
            }
            let queued = pendingHttpCommands
            pendingHttpCommands.removeAll()
            let respObj: [String: Any] = ["ok": true, "commands": queued]
            let respData = (try? JSONSerialization.data(withJSONObject: respObj)) ?? Data("{\"ok\":true,\"commands\":[]}".utf8)
            sendHTTPResponse(status: "200 OK", contentType: "application/json", body: respData, on: conn)
            return
        }

        // Static UI files: /ui/*
        if path == "/" || path == "/ui" || path == "/ui/" {
            serveFile(webRootURL.appendingPathComponent("index.html"), rangeHeader: headers["range"], on: conn)
            return
        }

        if path.hasPrefix("/ui/") {
            let rel = String(path.dropFirst("/ui/".count))
            if let fileURL = safeFileURL(base: webRootURL, relativePath: rel) {
                serveFile(fileURL, rangeHeader: headers["range"], on: conn)
                return
            }
        }

        // Cached media & user custom wallpapers: /media/artist/*, /media/artwork/*, /media/custom/*
        if path.hasPrefix("/media/") {
            let rel = String(path.dropFirst("/media/".count))
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
                .appendingPathComponent("AURA", isDirectory: true)
            let targetBase: URL?
            let fileName: String

            if rel.hasPrefix("artist/") {
                targetBase = support.appendingPathComponent("ArtistCache", isDirectory: true)
                fileName = String(rel.dropFirst("artist/".count))
            } else if rel.hasPrefix("artwork/") {
                targetBase = support.appendingPathComponent("ArtworkCache", isDirectory: true)
                fileName = String(rel.dropFirst("artwork/".count))
            } else if rel.hasPrefix("custom/") {
                targetBase = support.appendingPathComponent("CustomMedia", isDirectory: true)
                fileName = String(rel.dropFirst("custom/".count))
            } else {
                targetBase = nil
                fileName = ""
            }

            if let base = targetBase, let fileURL = safeFileURL(base: base, relativePath: fileName) {
                serveFile(fileURL, rangeHeader: headers["range"], on: conn)
                return
            }
        }

        sendHTTPResponse(status: "404 Not Found", contentType: "text/plain", body: Data("Not Found".utf8), on: conn)
    }

    private func safeFileURL(base: URL, relativePath: String) -> URL? {
        let decoded = relativePath.removingPercentEncoding ?? relativePath
        guard !decoded.contains("..") else { return nil }
        let candidate = base.appendingPathComponent(decoded).standardizedFileURL
        let stdBase = base.standardizedFileURL.path
        guard candidate.path.hasPrefix(stdBase) else { return nil }
        return candidate
    }

    private func serveFile(_ fileURL: URL, rangeHeader: String?, on conn: NWConnection) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: fileURL.path),
              let attrs = try? fm.attributesOfItem(atPath: fileURL.path),
              let totalSize = (attrs[.size] as? NSNumber)?.intValue else {
            sendHTTPResponse(status: "404 Not Found", contentType: "text/plain", body: Data("File Not Found".utf8), on: conn)
            return
        }

        let mime = mimeType(for: fileURL.pathExtension.lowercased())

        // Handle HTTP Range requests (required for smooth HTML5 <video> streaming & looping in WebKit)
        if let rangeHeader, rangeHeader.hasPrefix("bytes=") {
            let spec = String(rangeHeader.dropFirst("bytes=".count)).components(separatedBy: ",").first ?? ""
            let bounds = spec.components(separatedBy: "-")
            let start = Int(bounds.first ?? "") ?? 0
            let requestedEnd = (bounds.count > 1 && !bounds[1].isEmpty) ? (Int(bounds[1]) ?? (totalSize - 1)) : min(totalSize - 1, start + 2_097_151)
            let clampedStart = max(0, min(start, totalSize - 1))
            let clampedEnd = max(clampedStart, min(requestedEnd, totalSize - 1))
            let chunkLen = clampedEnd - clampedStart + 1

            guard let handle = try? FileHandle(forReadingFrom: fileURL) else {
                sendHTTPResponse(status: "500 Internal Server Error", contentType: "text/plain", body: Data(), on: conn)
                return
            }
            defer { try? handle.close() }
            try? handle.seek(toOffset: UInt64(clampedStart))
            let chunk = (try? handle.read(upToCount: chunkLen)) ?? Data()

            let header = """
            HTTP/1.1 206 Partial Content\r
            Content-Type: \(mime)\r
            Content-Length: \(chunk.count)\r
            Content-Range: bytes \(clampedStart)-\(clampedStart + chunk.count - 1)/\(totalSize)\r
            Accept-Ranges: bytes\r
            Access-Control-Allow-Origin: *\r
            Cache-Control: no-cache\r
            Connection: close\r
            \r\n
            """
            var resp = Data(header.utf8)
            resp.append(chunk)
            conn.send(content: resp, completion: .contentProcessed { _ in conn.cancel() })
            return
        }

        guard let data = try? Data(contentsOf: fileURL) else {
            sendHTTPResponse(status: "500 Internal Server Error", contentType: "text/plain", body: Data(), on: conn)
            return
        }

        sendHTTPResponse(status: "200 OK", contentType: mime, body: data, extraHeaders: ["Accept-Ranges": "bytes"], on: conn)
    }

    private func sendHTTPResponse(
        status: String,
        contentType: String,
        body: Data,
        extraHeaders: [String: String] = [:],
        on conn: NWConnection
    ) {
        var headerLines = [
            "HTTP/1.1 \(status)",
            "Content-Type: \(contentType)",
            "Content-Length: \(body.count)",
            "Access-Control-Allow-Origin: *",
            "Access-Control-Allow-Methods: GET, POST, OPTIONS",
            "Access-Control-Allow-Headers: Content-Type",
            "Cache-Control: no-cache",
            "Connection: close"
        ]
        for (k, v) in extraHeaders {
            headerLines.append("\(k): \(v)")
        }
        let headerString = headerLines.joined(separator: "\r\n") + "\r\n\r\n"
        var payload = Data(headerString.utf8)
        payload.append(body)
        conn.send(content: payload, completion: .contentProcessed { _ in conn.cancel() })
    }

    private func mimeType(for ext: String) -> String {
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "heic": return "image/heic"
        case "gif": return "image/gif"
        case "ttf": return "font/ttf"
        case "woff2": return "font/woff2"
        case "mp4", "m4v": return "video/mp4"
        case "mov": return "video/quicktime"
        case "webm": return "video/webm"
        default: return "application/octet-stream"
        }
    }
}
