// Full-screen, borderless WebKit window for the bench dashboard on the Mac's own display.
// Built locally with swiftc (no downloaded browser, so no Gatekeeper prompt), run by a
// login LaunchAgent under `caffeinate -d` so the display stays on.
//
//   swiftc -O -o hitl-kiosk kiosk.swift && ./hitl-kiosk http://127.0.0.1:8090/
import AppKit
import WebKit

final class Kiosk: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let url: URL
    var window: NSWindow!
    var web: WKWebView!
    var activity: NSObjectProtocol?

    init(url: URL) { self.url = url }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1920, height: 1080)
        window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.level = .normal
        window.backgroundColor = .black
        window.collectionBehavior = [.fullScreenPrimary, .canJoinAllSpaces]
        // A kiosk is never "in the background": don't let WebKit throttle or suspend the page
        // (that froze the phone streams to a picture a minute), nor App Nap the process.
        let config = WKWebViewConfiguration()
        if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiated, .latencyCritical], reason: "bench dashboard kiosk")
        web = WKWebView(frame: frame, configuration: config)
        web.navigationDelegate = self
        web.autoresizingMask = [.width, .height]
        window.contentView = web
        window.makeKeyAndOrderFront(nil)
        NSApp.presentationOptions = [.hideDock, .hideMenuBar]
        NSCursor.hide()
        load()
        // Follow display changes (monitor swapped or resolution changed).
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self, let screen = NSScreen.main else { return }
            self.window.setFrame(screen.frame, display: true)
        }
    }

    func load() { web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)) }

    // The dashboard server may start after the window: retry until it answers.
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { retry() }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { retry() }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { retry() }
    func retry() { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.load() } }
}

let target = URL(string: CommandLine.arguments.dropFirst().first ?? "http://127.0.0.1:8090/")!
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Kiosk(url: target)
app.delegate = delegate
app.run()
