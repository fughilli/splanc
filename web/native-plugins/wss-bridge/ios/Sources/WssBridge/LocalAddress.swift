import Foundation

/// Which servers may use a self-signed certificate: those on the user's own networks. Any
/// other server needs one iOS itself accepts.
///
/// Decided by address, so a name of the user's own that points to a private address counts
/// as local. A name is looked up when its certificate is presented; it is local only if
/// every address it has (of the kinds this phone can use) is.
/// Test: ios/Tests/LocalAddressTest.swift.
enum LocalAddress {
    static func isLocal(host: String, resolve: (String) -> [[UInt8]] = lookUp) -> Bool {
        var name = host.lowercased()
        if name.hasPrefix("["), name.hasSuffix("]") { name = String(name.dropFirst().dropLast()) }
        if name.hasSuffix(".") { name.removeLast() }
        if name.hasSuffix(".local") { return true }  // mDNS: only ever this network
        if let a = literal(name) { return isLocal(a) }
        let found = resolve(name)
        return !found.isEmpty && found.allSatisfy(isLocal)
    }

    /// `a`: the 4 or 16 bytes of an address.
    static func isLocal(_ a: [UInt8]) -> Bool {
        if a.count == 4 {
            switch (a[0], a[1]) {
            case (10, _), (127, _), (192, 168), (169, 254): return true
            case (172, 16...31): return true
            case (100, 64...127): return true  // shared range; Tailscale's addresses
            default: return false
            }
        }
        guard a.count == 16 else { return false }
        if a[0..<10].allSatisfy({ $0 == 0 }), a[10] == 0xff, a[11] == 0xff {
            return isLocal(Array(a[12...]))  // ::ffff:a.b.c.d
        }
        if a[0..<15].allSatisfy({ $0 == 0 }) { return a[15] == 1 }  // ::1
        return a[0] & 0xfe == 0xfc  // fc00::/7: unique local, Tailscale's too
            || (a[0] == 0xfe && a[1] & 0xc0 == 0x80)  // fe80::/10: link-local
    }

    static func literal(_ s: String) -> [UInt8]? {
        let bare = s.split(separator: "%", maxSplits: 1).first.map(String.init) ?? s  // fe80::1%en0
        var v4 = [UInt8](repeating: 0, count: 4), v6 = [UInt8](repeating: 0, count: 16)
        if inet_pton(AF_INET, bare, &v4) == 1 { return v4 }
        if inet_pton(AF_INET6, bare, &v6) == 1 { return v6 }
        return nil
    }

    /// The addresses of a name; empty when it can't be looked up.
    static func lookUp(_ name: String) -> [[UInt8]] {
        var hints = addrinfo()
        hints.ai_flags = AI_ADDRCONFIG
        hints.ai_socktype = SOCK_STREAM
        var head: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(name, nil, &hints, &head) == 0 else { return [] }
        defer { freeaddrinfo(head) }
        var out: [[UInt8]] = []
        var next = head
        while let e = next?.pointee {
            if e.ai_family == AF_INET {
                e.ai_addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { p in
                    out.append(withUnsafeBytes(of: p.pointee.sin_addr) { Array($0) })
                }
            } else if e.ai_family == AF_INET6 {
                e.ai_addr.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { p in
                    out.append(withUnsafeBytes(of: p.pointee.sin6_addr) { Array($0) })
                }
            }
            next = e.ai_next
        }
        return out
    }
}
