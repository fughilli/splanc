import Capacitor
import UIKit

/// Repaints the web view when the app returns to the foreground.
///
/// On the iPhone Duo, iOS lays a backgrounded app out at the other display's size
/// and back. WebKit then never paints the parts the second layout brought back:
/// the navigation rail, search bar and lower list rows stay blank, though they
/// still take taps. Nothing the page does to itself repaints them (hiding it or
/// removing it from layout for a frame does not); a new web view size does.
///
/// No JS side: the plugin only observes the app's lifecycle.
@objc(WebViewResume)
public class WebViewResume: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WebViewResume"
    public let jsName = "WebViewResume"
    public let pluginMethods: [CAPPluginMethod] = []

    private var wasInBackground = false

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(entered), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(active), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func entered() {
        wasInBackground = true
    }

    @objc private func active() {
        // Also posted after a system alert or Control Center, which need nothing.
        guard wasInBackground, let web = bridge?.webView else { return }
        wasInBackground = false
        web.frame.size.height -= 1
        // Long enough for WebKit to lay out and commit at the other size.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            // Not the old frame: the device may have folded or rotated meanwhile.
            if let host = web.superview { web.frame = host.bounds } else { web.frame.size.height += 1 }
        }
    }
}
