import Capacitor
import CryptoKit
import Foundation
import Security

// print() lands on the process stdout, which `devicectl process launch --console`
// streams back to the build server (tools/iosctl device-log) — so these show up
// live while investigating a connection.
private func wlog(_ s: String) {
    print("[wss-bridge] \(s)")
}

/// Native WebSocket bridge for the Splanc control plane (docs/design/ios-support.md §4.3).
///
/// The device serves `wss://<lan-ip>/ws` with a **self-signed** certificate. In a
/// browser the user clicks through a one-time trust prompt, but a WKWebView gives
/// JS `new WebSocket()` no way to accept an untrusted cert and shares nothing with
/// Safari — so on iOS the control socket can never open from JS. This plugin owns
/// the socket natively via `URLSessionWebSocketTask`, whose delegate trusts the
/// device's cert, and relays frames to/from JS. `net/nativeSocket.ts` adapts it to
/// the `SocketLike` seam that `LedMapperClient`'s injectable `SocketFactory` expects.
///
/// Trust model: the `open` event carries the SHA-256 of the certificate the server proved it
/// holds (`certSha256`), and JS compares it with the one remembered for the lamp
/// (net/lampCert.ts). That is for servers on the user's
/// own networks (LocalAddress.swift); any other needs a certificate iOS accepts, and its
/// `open` event says `verified` instead. Scoped to this plugin's own
/// URLSessions (the WebView's normal traffic is unaffected).
@objc(WssBridge)
public class WssBridge: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WssBridge"
    public let jsName = "WssBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startDiscovery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopDiscovery", returnType: CAPPluginReturnPromise)
    ]

    private var conns: [String: WssConnection] = [:]
    private let lock = NSLock()
    /// The running Bonjour browse for `_splanc._tcp` (main thread only).
    private var browser: SplancServiceBrowser?

    /// Start finding Splanc fixtures on the LAN by their mDNS adverts (D-72).
    /// Each resolved advert is pushed as a `mdnsService` event
    /// `{ name, host, port, addresses: [ipv4], txt: {id,name,fw,…}, lost: false }`;
    /// a vanished one as `{ name, lost: true }`. Idempotent. Needs
    /// `NSBonjourServices = [_splanc._tcp]` in Info.plist (ios-config/apply.sh).
    @objc func startDiscovery(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.browser == nil {
                let b = SplancServiceBrowser { [weak self] payload in
                    self?.notifyListeners("mdnsService", data: payload)
                }
                self.browser = b
                b.start()
                wlog("discovery: browsing _splanc._tcp")
            }
            call.resolve()
        }
    }

    @objc func stopDiscovery(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.browser?.stop()
            self.browser = nil
            call.resolve()
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"), let url = URL(string: urlStr) else {
            call.reject("connect: missing/invalid 'url'")
            return
        }
        // webSocketTask(with:) raises an NSException (uncatchable in Swift: the app
        // aborts) for any scheme but ws/wss, e.g. a Bluetooth device's `ble:` key.
        guard let scheme = url.scheme?.lowercased(), scheme == "ws" || scheme == "wss" else {
            call.reject("connect: not a ws/wss URL")
            return
        }
        let id = UUID().uuidString
        let conn = WssConnection(id: id, url: url) { [weak self] payload in
            self?.notifyListeners("wssEvent", data: payload)
        }
        lock.lock(); conns[id] = conn; lock.unlock()
        conn.onClosed = { [weak self] in
            guard let self = self else { return }
            self.lock.lock(); self.conns[id] = nil; self.lock.unlock()
        }
        conn.start()
        call.resolve(["id": id])
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("send: missing 'id'"); return }
        lock.lock(); let conn = conns[id]; lock.unlock()
        guard let conn = conn else { call.reject("send: unknown socket \(id)"); return }
        let isBinary = call.getBool("binary") ?? false
        guard let data = call.getString("data") else { call.reject("send: missing 'data'"); return }
        if isBinary {
            guard let bytes = Data(base64Encoded: data) else { call.reject("send: bad base64"); return }
            conn.send(.data(bytes)) { err in
                if let err = err { call.reject("send failed: \(err.localizedDescription)") }
                else { call.resolve() }
            }
        } else {
            conn.send(.string(data)) { err in
                if let err = err { call.reject("send failed: \(err.localizedDescription)") }
                else { call.resolve() }
            }
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("close: missing 'id'"); return }
        lock.lock(); let conn = conns[id]; conns[id] = nil; lock.unlock()
        conn?.close()
        call.resolve()
    }

    /// One-shot HTTP(S) request that trusts a self-signed server cert, using the
    /// SAME cert bridge as the WebSocket path (CertTrustingDelegate). Lets the app
    /// POST to a LAN debug server whose self-signed cert the WKWebView's fetch()
    /// would otherwise reject — no manual "open in a tab and accept" step on iOS.
    /// Resolves { status, body }; rejects only on a transport error.
    @objc func httpRequest(_ call: CAPPluginCall) {
        guard let urlStr = call.getString("url"), let url = URL(string: urlStr) else {
            call.reject("httpRequest: missing/invalid 'url'")
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = call.getString("method") ?? "POST"
        if let headers = call.getObject("headers") {
            for (k, v) in headers { if let s = v as? String { req.setValue(s, forHTTPHeaderField: k) } }
        }
        if let body = call.getString("body") { req.httpBody = body.data(using: .utf8) }

        // Same local-interface pinning as the socket path (LAN peer, maybe on a
        // Wi-Fi with no internet), and the shared trust-accepting delegate.
        let config = URLSessionConfiguration.ephemeral
        config.allowsCellularAccess = false
        config.allowsConstrainedNetworkAccess = true
        config.allowsExpensiveNetworkAccess = true
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config, delegate: CertTrustingDelegate(),
                                 delegateQueue: nil)
        let task = session.dataTask(with: req) { data, resp, err in
            // Referencing `session` here retains it until the request completes.
            defer { session.finishTasksAndInvalidate() }
            if let err = err {
                call.reject("httpRequest failed: \(err.localizedDescription)")
                return
            }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let text = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            call.resolve(["status": status, "body": text])
        }
        task.resume()
    }
}

/// Trusts a local server's self-signed cert for the URLSessions this plugin opens —
/// the native counterpart of the browser's one-time "accept self-signed
/// cert" step, scoped to this plugin's own sessions (the WebView's normal traffic
/// is unaffected). Shared by the HTTP path and (inline) the WebSocket path.
private final class CertTrustingDelegate: NSObject, URLSessionDelegate {
    func urlSession(_ session: URLSession,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition,
                                                  URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard LocalAddress.isLocal(host: challenge.protectionSpace.host) else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

/// Every certificate each `host:port` presented since the app started. iOS may resume a TLS
/// session within this process, and then doesn't ask about the server's trust again: which
/// certificate it began with is known only if there was just one. (Lamps don't resume
/// sessions, so theirs always ask.)
private final class MetCerts {
    static let shared = MetCerts()
    /// In place of a hash: iOS checked the certificate itself.
    static let verified = "verified"
    private let lock = NSLock()
    private var byHost: [String: Set<String>] = [:]

    func add(_ host: String, _ sha: String) { lock.lock(); byHost[host, default: []].insert(sha); lock.unlock() }
    /// The only one, "" if there were none or several.
    func only(_ host: String) -> String {
        lock.lock(); defer { lock.unlock() }
        let met = byHost[host] ?? []
        return met.count == 1 ? met.first! : ""
    }
}

/// Lower-case hex SHA-256 of the server's own (leaf) certificate, "" if there is none.
private func leafSha256(_ trust: SecTrust) -> String {
    guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
          let leaf = chain.first else { return "" }
    let der = SecCertificateCopyData(leaf) as Data
    return SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
}

/// One native WebSocket connection + its URLSession delegate.
private class WssConnection: NSObject, URLSessionWebSocketDelegate {
    let id: String
    private let url: URL
    private let emit: ([String: Any]) -> Void
    private var session: URLSession!
    private var task: URLSessionWebSocketTask!
    private var closedEmitted = false
    /// The certificate this connection's own handshake presented; nil: it was resumed.
    /// Delegate calls of one session come one after another.
    private var presented: String?
    private var closed = false  // set once the client asks to close, to mute the
    // receive loop's expected "Socket is not connected" after cancel.
    var onClosed: (() -> Void)?

    init(id: String, url: URL, emit: @escaping ([String: Any]) -> Void) {
        self.id = id
        self.url = url
        self.emit = emit
        super.init()
    }

    func start() {
        let config = URLSessionConfiguration.ephemeral
        // The device is always a LAN peer (often on a Wi-Fi with no internet, so
        // its address can be link-local). Pin the socket to local interfaces:
        //  - no cellular: stop iOS routing a "looks internet-less" Wi-Fi request
        //    out over cellular, where the device's IP is unreachable (-1009).
        //  - allow on constrained/expensive Wi-Fi (Low Data Mode / hotspot).
        config.allowsCellularAccess = false
        config.allowsConstrainedNetworkAccess = true
        config.allowsExpensiveNetworkAccess = true
        config.waitsForConnectivity = false
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        task = session.webSocketTask(with: url)
        task.resume()
        receiveLoop()
    }

    func send(_ message: URLSessionWebSocketTask.Message, completion: @escaping (Error?) -> Void) {
        task.send(message) { error in completion(error) }
    }

    func close() {
        closed = true
        task?.cancel(with: .normalClosure, reason: nil)
        emitClose(code: 1000, reason: "client closed")
        session?.invalidateAndCancel()
    }

    // Pump incoming frames to JS, re-arming until the socket ends.
    private func receiveLoop() {
        task.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let error):
                // After a client close(), receive() completes with the expected
                // "Socket is not connected" — swallow it, we already emitted close.
                if self.closed { return }
                wlog("receive error \(self.id): \(error.localizedDescription)")
                self.emitError(error)
                self.emitClose(code: 1006, reason: error.localizedDescription)
            case .success(let message):
                switch message {
                case .data(let data):
                    self.emit(["id": self.id, "type": "message",
                               "data": data.base64EncodedString(), "binary": true])
                case .string(let text):
                    self.emit(["id": self.id, "type": "message", "data": text, "binary": false])
                @unknown default:
                    break
                }
                self.receiveLoop()
            }
        }
    }

    /// `certRejected`: a server outside the user's networks whose certificate iOS refused.
    private func emitError(_ error: Error) {
        let e = error as NSError
        let rejected = e.domain == NSURLErrorDomain && [
            NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate,
            NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid,
            NSURLErrorSecureConnectionFailed,
        ].contains(e.code) && presented == MetCerts.verified
        emit(["id": id, "type": "error", "message": error.localizedDescription, "certRejected": rejected])
    }

    private func emitClose(code: Int, reason: String) {
        if closedEmitted { return }
        closedEmitted = true
        emit(["id": id, "type": "close", "code": code, "message": reason])
        onClosed?()
    }

    // MARK: URLSessionWebSocketDelegate

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                           didOpenWithProtocol protocol: String?) {
        // The handshake is complete here: the certificate presented below is proven.
        // "": no certificate is known for this connection.
        let cert = presented ?? MetCerts.shared.only(hostKey)
        let verified = cert == MetCerts.verified
        emit(["id": id, "type": "open", "certSha256": verified ? "" : cert, "verified": verified])
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                           didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
                           reason: Data?) {
        let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        emitClose(code: closeCode.rawValue, reason: text)
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask,
                           didCompleteWithError error: Error?) {
        if !closed, let error = error {
            emitError(error)
        }
        emitClose(code: 1006, reason: error?.localizedDescription ?? "completed")
    }

    private var hostKey: String { "\(url.host?.lowercased() ?? ""):\(url.port ?? 443)" }

    // Complete the handshake with the device's self-signed certificate and note which one
    // it was: JS decides whether it is the lamp's (see the trust model above).
    public func urlSession(_ session: URLSession,
                           didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition,
                                                         URLCredential?) -> Void) {
        let method = challenge.protectionSpace.authenticationMethod
        guard method == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard LocalAddress.isLocal(host: challenge.protectionSpace.host) else {
            presented = MetCerts.verified  // the connection opens only if iOS accepts it
            MetCerts.shared.add(hostKey, MetCerts.verified)
            completionHandler(.performDefaultHandling, nil)
            return
        }
        let sha = leafSha256(trust)
        presented = sha
        MetCerts.shared.add(hostKey, sha)
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

/// Bonjour browse + resolve for `_splanc._tcp` (firmware/mdns). NetServiceBrowser
/// rather than NWBrowser: it resolves to addresses + TXT in one step, which is all
/// the connect list needs. Scheduled on the main run loop (created on main).
private final class SplancServiceBrowser: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    private let browser = NetServiceBrowser()
    /// Services must be retained while they resolve.
    private var services: [NetService] = []
    private let emit: ([String: Any]) -> Void

    init(emit: @escaping ([String: Any]) -> Void) {
        self.emit = emit
        super.init()
        browser.delegate = self
    }

    func start() {
        browser.searchForServices(ofType: "_splanc._tcp.", inDomain: "local.")
    }

    func stop() {
        browser.stop()
        for s in services { s.stop() }
        services.removeAll()
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        services.append(service)
        service.delegate = self
        service.resolve(withTimeout: 5)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        services.removeAll { $0 == service }
        emit(["name": service.name, "lost": true])
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        wlog("discovery: browse failed \(errorDict)")
        emit(["error": "\(errorDict)"])
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        var txt: [String: String] = [:]
        if let data = sender.txtRecordData() {
            for (k, v) in NetService.dictionary(fromTXTRecord: data) {
                txt[k] = String(data: v, encoding: .utf8) ?? ""
            }
        }
        let addrs = (sender.addresses ?? []).compactMap(ipv4String)
        emit([
            "name": sender.name,
            "host": sender.hostName ?? "",
            "port": sender.port,
            "addresses": addrs,
            "txt": txt,
            "lost": false
        ])
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        wlog("discovery: could not resolve \(sender.name): \(errorDict)")
    }
}

/// Dotted-quad text of an IPv4 sockaddr (nil for IPv6 and anything else: the
/// player is IPv4-only).
private func ipv4String(_ data: Data) -> String? {
    return data.withUnsafeBytes { raw -> String? in
        guard raw.count >= MemoryLayout<sockaddr_in>.size,
              let base = raw.baseAddress else { return nil }
        let family = base.assumingMemoryBound(to: sockaddr.self).pointee.sa_family
        guard family == sa_family_t(AF_INET) else { return nil }
        var addr = base.assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
        var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
        guard inet_ntop(AF_INET, &addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil else { return nil }
        return String(cString: buf)
    }
}
