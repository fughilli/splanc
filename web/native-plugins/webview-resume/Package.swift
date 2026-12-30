// swift-tools-version: 5.9
import PackageDescription

// Local Capacitor plugin — Capacitor's `cap sync` discovers it via the
// `capacitor.ios.src` field in package.json (it's a link: dependency of web/)
// and adds this package to the app's CapApp-SPM graph, exactly like
// @splanc/wss-bridge.
// The package + product name MUST be Capacitor's PascalCase derivation of the npm
// package name (@splanc/webview-resume → SplancWebviewResume): `cap sync` wires
// CapApp-SPM to `.product(name: "SplancWebviewResume", package: "SplancWebviewResume")`.
// The target name is independent of this.
let package = Package(
    name: "SplancWebviewResume",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "SplancWebviewResume", targets: ["SplancWebviewResume"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "SplancWebviewResume",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/WebViewResume")
    ]
)
