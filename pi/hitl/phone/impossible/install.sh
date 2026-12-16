#!/usr/bin/env bash
# Build + install the ImpossiBLE BLE bridge for the ios-sim HITL unit (mac-mini).
#
# ImpossiBLE (https://github.com/mickeyl/ImpossiBLE, MIT) gives the iOS Simulator
# real Bluetooth LE: a small Objective-C shim inside the simulated app swizzles
# CBCentralManager/CBPeripheral and forwards every call as JSON over the Unix socket
# /tmp/impossible.sock to a macOS menu-bar provider (ImpossiBLE-Mac), which replays
# them on the Mac's OWN CoreBluetooth stack ("Passthrough" mode) — here the Mac
# mini's built-in radio, no USB dongle.
#
# Run as the iOS build user (the account that owns the Simulator + the build server,
# kevin on mac-mini), NOT root, NOT the hitl daemon user:
#   * the provider is a GUI (LSUIElement) app and must live in that user's Aqua
#     session — macOS only grants Bluetooth (TCC) to a process with a GUI-session
#     responsible app, never to a pure LaunchDaemon;
#   * the Simulator and the app inside it run as that same user, so the shim can
#     reach the provider's socket.
#
# What it installs (all under $HOME, no sudo):
#   ~/Applications/ImpossiBLE-Mac.app                       the provider (menu bar)
#   ~/Library/Application Support/splanc-hitl/impossible/libImpossiBLE-sim.dylib
#                                                           the shim, iphonesimulator
#   defaults com.impossible.ble-mac SelectedProviderMode = passthrough
#
# The shim is NEVER linked into dev.splanc.app: tools/ios_build_server.py's
# sim-launch injects it at launch time (SIMCTL_CHILD_DYLD_INSERT_LIBRARIES) for a
# ble=real ios-sim run only, so no device/TestFlight/App Store build can carry it.
#
# Signing: when the bench's dedicated signing keychain is set up
# (~/.config/hitl/sign-keychain.pass, tools/ios_build_server.py device-build), the
# provider is signed with that keychain's "Apple Development" identity, so the
# Bluetooth grant (keyed on the code-signing requirement) survives a rebuild/pin
# bump. Otherwise it is signed ad hoc — macOS then asks for Bluetooth again after
# every rebuild.
#
# Usage:  pi/hitl/phone/impossible/install.sh [--no-launch]
# After it: macOS shows "“ImpossiBLE-Mac” would like to use Bluetooth" on the Mac's
# screen the first time the provider starts in Passthrough — click Allow (once).
set -euo pipefail

# Pinned upstream (3.1.0-1, 2026-10-12). Bump deliberately: the shim and the
# provider speak a versioned JSON protocol and must come from the same commit.
IMPOSSIBLE_REPO="${IMPOSSIBLE_REPO:-https://github.com/mickeyl/ImpossiBLE}"
IMPOSSIBLE_REV="${IMPOSSIBLE_REV:-79f7b576cf3c9af511236f427c27326817aaff87}"
SRC="${IMPOSSIBLE_SRC:-$HOME/Library/Caches/splanc-hitl/ImpossiBLE}"
APP_DIR="$HOME/Applications"
APP="$APP_DIR/ImpossiBLE-Mac.app"
SHIM_DIR="$HOME/Library/Application Support/splanc-hitl/impossible"
SHIM="$SHIM_DIR/libImpossiBLE-sim.dylib"
LAUNCH=1
[ "${1:-}" = "--no-launch" ] && LAUNCH=0

[ "$(id -u)" != 0 ] || { echo "run as the iOS build user, not root" >&2; exit 1; }
export DEVELOPER_DIR="${DEVELOPER_DIR:-$(ls -d /Applications/Xcode*.app 2>/dev/null | head -1)/Contents/Developer}"

echo "[impossible] source $IMPOSSIBLE_REPO @ $IMPOSSIBLE_REV"
if [ ! -d "$SRC/.git" ]; then
  mkdir -p "$(dirname "$SRC")"
  git clone -q "$IMPOSSIBLE_REPO" "$SRC"
fi
git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q --detach "$IMPOSSIBLE_REV"

# --- the simulator shim: the library's Objective-C sources as one injectable dylib.
# (Upstream ships it as a SwiftPM library to link into an app; it activates in +load,
# so injecting it with DYLD_INSERT_LIBRARIES behaves the same without touching the
# app's Xcode project.)
echo "[impossible] building the simulator shim"
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
mkdir -p "$SHIM_DIR"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
xcrun clang -dynamiclib -fobjc-arc -fmodules -O2 \
  -target arm64-apple-ios14.0-simulator -isysroot "$sdk" \
  -I"$SRC/Sources/ImpossiBLE/include" -I"$SRC/Sources/ImpossiBLE" \
  "$SRC"/Sources/ImpossiBLE/*.m \
  -framework Foundation -framework CoreBluetooth \
  -install_name "$SHIM" -o "$tmp/libImpossiBLE-sim.dylib"
codesign --force --sign - "$tmp/libImpossiBLE-sim.dylib" >/dev/null
mv -f "$tmp/libImpossiBLE-sim.dylib" "$SHIM"
echo "$IMPOSSIBLE_REV" >"$SHIM_DIR/REVISION"
echo "[impossible] shim -> $SHIM"

# --- the provider app (SwiftPM build; Package.resolved pins SimBridgeKit).
echo "[impossible] building the provider"
( cd "$SRC/Sources/ImpossiBLE-Mac" && swift build --disable-sandbox -c release 2>&1 | tail -3 )
bundle="$tmp/ImpossiBLE-Mac.app"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
cp "$SRC/Sources/ImpossiBLE-Mac/Resources/Info.plist" "$bundle/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $(git -C "$SRC" rev-list --count HEAD)" \
  "$bundle/Contents/Info.plist"
cp "$SRC/Sources/ImpossiBLE-Mac/.build/release/ImpossiBLE-Mac" "$bundle/Contents/MacOS/"
cp "$SRC/Sources/ImpossiBLE-Mac/Resources/ImpossiBLE.icns" "$bundle/Contents/Resources/"
cp "$SRC/Sources/ImpossiBLE-Mac/ProviderKit/Resources/fa-brands-400.ttf" "$bundle/Contents/Resources/"
# SwiftPM resource bundles sit next to the binary.
for b in "$SRC"/Sources/ImpossiBLE-Mac/.build/release/*.bundle; do
  [ -e "$b" ] && cp -R "$b" "$bundle/Contents/Resources/"
done
ent="$SRC/Sources/ImpossiBLE-Mac/Resources/entitlements.plist"
kc="$HOME/Library/Keychains/hitl-signing.keychain-db"
pass="$HOME/.config/hitl/sign-keychain.pass"
ident=""
if [ -f "$kc" ] && [ -r "$pass" ]; then
  security unlock-keychain -p "$(cat "$pass")" "$kc" 2>/dev/null || true
  ident="$(security find-identity -v -p codesigning "$kc" | awk -F'"' '/Apple Development/ {print $2; exit}')"
fi
if [ -n "$ident" ]; then
  echo "[impossible] signing the provider with the bench's Apple Development identity"
  codesign --force --options runtime --keychain "$kc" --sign "$ident" \
    --entitlements "$ent" "$bundle" >/dev/null
else
  echo "[impossible] no signing keychain: ad-hoc signature (Bluetooth is re-asked after a rebuild)"
  codesign --force --sign - --entitlements "$ent" "$bundle" >/dev/null
fi
xattr -cr "$bundle" 2>/dev/null || true

# Stop a running provider (by its exact executable path) before swapping the bundle.
running="$(ps -axo pid=,comm= | awk -v p="$APP/Contents/MacOS/ImpossiBLE-Mac" '$2==p {print $1}')"
for pid in $running; do kill "$pid" 2>/dev/null || true; done
mkdir -p "$APP_DIR"
rm -rf "$APP"
mv "$bundle" "$APP"
echo "[impossible] provider -> $APP"

# Passthrough to the real radio, selected before the first launch (the app has no
# CLI; it restores this mode at startup and opens /tmp/impossible.sock).
defaults write com.impossible.ble-mac SelectedProviderMode passthrough

if [ "$LAUNCH" = 1 ]; then
  if launchctl print "gui/$(id -u)/org.nixos.impossible-ble" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/$(id -u)/org.nixos.impossible-ble"
    echo "[impossible] restarted the launchd agent org.nixos.impossible-ble"
  else
    open -g "$APP"
    echo "[impossible] started $APP (until the nix-darwin agent takes over)"
  fi
fi
