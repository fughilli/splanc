// On a Mac, from native-plugins/wss-bridge/ios:
//   swiftc -parse-as-library -o /tmp/local-address-test \
//     Sources/WssBridge/LocalAddress.swift Tests/LocalAddressTest.swift && /tmp/local-address-test

import Foundation

@main
struct LocalAddressTest {
    static func main() {
        var failed = 0
        func check(_ host: String, _ want: Bool, _ dns: [String] = [], _ why: String) {
            let got = LocalAddress.isLocal(host: host) { _ in dns.map { LocalAddress.literal($0)! } }
            if got != want { failed += 1 }
            print("\(got == want ? "ok  " : "FAIL") \(host) \(dns) \(want ? "local" : "public"): \(why)")
        }
        check("10.0.0.1", true, [], "private")
        check("10.255.255.255", true, [], "private")
        check("11.0.0.1", false, [], "next to private")
        check("172.15.255.255", false, [], "next to private")
        check("172.16.0.1", true, [], "private")
        check("172.31.255.255", true, [], "private")
        check("172.32.0.1", false, [], "next to private")
        check("192.168.4.1", true, [], "private")
        check("192.167.1.1", false, [], "next to private")
        check("169.254.10.20", true, [], "link-local")
        check("127.0.0.1", true, [], "this phone")
        check("100.63.255.255", false, [], "next to Tailscale")
        check("100.64.0.1", true, [], "Tailscale")
        check("100.127.255.255", true, [], "Tailscale")
        check("100.128.0.1", false, [], "next to Tailscale")
        check("8.8.8.8", false, [], "public")
        check("[fd7a:115c:a1e0::1]", true, [], "Tailscale IPv6")
        check("fc00::1", true, [], "unique local")
        check("fe80::1", true, [], "link-local")
        check("fe80::1%en0", true, [], "link-local with its interface")
        check("febf::1", true, [], "link-local, last block")
        check("fec0::1", false, [], "next to link-local")
        check("::1", true, [], "this phone")
        check("::", false, [], "no address")
        check("::ffff:192.168.1.5", true, [], "private, IPv6 spelling")
        check("::ffff:8.8.8.8", false, [], "public, IPv6 spelling")
        check("2001:4860:4860::8888", false, [], "public IPv6")
        check("splanc-1234.local", true, [], "mDNS")
        check("SPLANC-1234.LOCAL.", true, [], "mDNS")
        check("notlocal", false, ["1.1.1.1"], "only ends like mDNS")
        check("a.local.example.com", false, ["1.1.1.1"], "mDNS only inside the name")
        check("lamp.example.com", true, ["192.168.1.5"], "the user's own name, private address")
        check("lamp.example.com", true, ["100.100.1.2", "fd7a:115c:a1e0::2"], "the user's own name, Tailscale")
        check("example.com", false, ["93.184.216.34"], "public name")
        check("example.com", false, ["192.168.1.5", "93.184.216.34"], "private and public")
        check("example.com", false, ["192.168.1.5", "2606:4700::1"], "private and public IPv6")
        check("10.0.0.1.example.com", false, ["93.184.216.34"], "address only in the name")
        check("nowhere.example.com", false, [], "can't be looked up")
        // The real look-up.
        if !LocalAddress.isLocal(host: "localhost") { failed += 1; print("FAIL localhost, looked up") }
        print(failed == 0 ? "PASS" : "\(failed) FAILED")
        exit(failed == 0 ? 0 : 1)
    }
}
