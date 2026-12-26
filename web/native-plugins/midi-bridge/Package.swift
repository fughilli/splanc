// swift-tools-version: 5.9
import PackageDescription

// Local Capacitor plugin — Capacitor's `cap sync` discovers it via the
// `capacitor.ios.src` field in package.json (it's a link: dependency of web/)
// and adds this package to the app's CapApp-SPM graph, exactly like
// @splanc/wss-bridge.
// The package + product name MUST be Capacitor's PascalCase derivation of the npm
// package name (@splanc/midi-bridge → SplancMidiBridge): `cap sync` wires
// CapApp-SPM to `.product(name: "SplancMidiBridge", package: "SplancMidiBridge")`.
// The target name and the JS plugin name ("MidiBridge") are independent of this.
let package = Package(
    name: "SplancMidiBridge",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "SplancMidiBridge", targets: ["SplancMidiBridge"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "SplancMidiBridge",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/MidiBridge")
    ]
)
