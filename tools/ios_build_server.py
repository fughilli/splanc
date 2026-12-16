#!/usr/bin/env python3
"""Host-side Capacitor/Xcode build helper for the Splanc iOS wrapper (FUG-92).

Xcode, CocoaPods and the iOS Simulator only exist on the macOS host — the dev
container can't run any of them. So run THIS on the host and drive the iOS build
from inside the container over HTTP, exactly like tools/flash_server.py does for
firmware:

    python3 tools/ios_build_server.py                  # binds 0.0.0.0:8099
    #   (or:  bazel run //tools:ios_build_server)

    # from the container (the host is reachable at host.docker.internal):
    tools/iosctl doctor                                # what's installed?
    tools/iosctl bootstrap                             # one-time: deps + ios/ project
    tools/iosctl rebuild                               # web build → cap sync → xcode build
    tools/iosctl run --sim "iPhone 15"                 # build + launch in the Simulator
    #   ...or with plain curl:
    curl -N host.docker.internal:8099/run?task=rebuild

The server runs a fixed ALLOWLIST of named tasks (below) — it never executes an
arbitrary command from the request, so exposing it on the LAN only ever triggers
a build of THIS repo. Each task streams its stdout/stderr back as it runs (HTTP/1.0
chunkless body, so `curl -N` / netcat show live logs).

Endpoints (GET or POST):

    /                usage + detected toolchain
    /tasks           JSON: the allowlisted tasks and what each runs
    /doctor          versions of node/pnpm/xcodebuild/pod/cap + project state
    /run?task=NAME   run one task (or a comma list: ?task=web-build,cap-sync),
                     streaming output; a non-zero exit stops the chain
                       &target=<name|udid>    ios-run target: sim name, device
                                              name, or device UDID (list-devices)
                       &configuration=Debug   xcodebuild configuration
                       &scheme=App            xcodebuild scheme
                       &bundle=dev.splanc.app app id (device-launch / device-log)
                       &server_url=<http url> phone-HITL: baked as Capacitor
                                              server.url via CAP_SERVER_URL (cap
                                              sync), so the WKWebView loads the
                                              station app (with ?driver=/&ble=real)
                       &web_dir=<abs dir>     phone-HITL (bundled): cap sync copies
                                              this staged app instead of web/dist
                                              (CAP_WEB_DIR)
                       &driver_query=<query>  phone-HITL (bundled): hitl-driver
                                              restores it as the page's ?query
                                              before the app starts
                       &sim_ble=impossible    ios-sim real BLE: sim-launch injects
                                              the ImpossiBLE shim (needs the
                                              provider running; see
                                              pi/hitl/phone/impossible/)

Named tasks:

    doctor         toolchain + project-state report (same as /doctor)
    install        `pnpm install` — pull the Capacitor deps into the workspace
    web-build      `bazel build //web:ios_payload` (hermetic node deps + WASM) → web/dist
    cap-add-ios    `cap add ios` — ONE-TIME: generate web/ios/App (native project)
    ios-config     apply web/ios-config/apply.sh (Info.plist usage strings)
    stage-wasm     (standalone) build + stage the WASM into web/dist — folded into
                   web-build's //web:ios_payload now; kept for manual use
    cap-sync       `cap sync ios` — copy web/dist + resolve plugins (SPM in Cap 8)
    pod-install    `pod install` (only for a CocoaPods setup; Cap 8 uses SPM)
    ios-build      `xcodebuild build` for the simulator (SPM or Pods; no launch)
    ios-run        `cap run ios --target …` — build + launch on a sim OR device (USB)
    device-build   `xcodebuild` a signed device .app (iphoneos SDK; no launch)
    device-install `devicectl device install` the .app on a device (USB or Wi-Fi)
    device-launch  `devicectl device process launch` — start the app on a device
    open-xcode     `cap open ios` — open the project in Xcode on the host
    list-sims      `xcrun simctl list devices available`
    sim-boot       boot simulator {target} (UDID) if needed, wait until it is ready
    sim-build      `xcodebuild build` for the simulator into build-sim/ (unsigned)
    sim-install    `simctl install` the sim .app on {target}
    sim-launch     `simctl launch` {bundle} on {target}; &sim_ble=impossible injects
                   the ImpossiBLE shim (real BLE through the Mac's radio)
    sim-terminate  quit {bundle} on {target}, if it is running
    list-devices   `xcrun xctrace list devices` — real devices + sims with UDIDs

    tf-build-number  stamp CFBundleVersion ($IOS_BUILD_NUMBER, else epoch)
    tf-signing-prep  place the App Store Connect API key (+ optional dist .p12,
                     + optional App Store provisioning profile → manual signing)
    tf-archive       `xcodebuild archive` — App-Store-signed (manual signing with
                     the supplied profile; automatic signing fallback)
    tf-export        `xcodebuild -exportArchive` → build/export/*.ipa
    tf-upload        `xcrun altool --upload-package` (explicit Apple ID) → App Store Connect / TestFlight

The device-* tasks go through devicectl (CoreDevice), so they reach a device
over USB *or* Wi-Fi — unlike ios-run (`cap run`/native-run), which only sees
USB-attached devices. Enable Wi-Fi once in Xcode → Devices and Simulators →
"Connect via network".

Convenience chains (each is just the tasks above, in order, stop-on-failure):

    bootstrap      install → web-build → cap-add-ios → ios-config → cap-sync
    rebuild        web-build → cap-sync → ios-build
    launch         web-build → cap-sync → ios-run                       (USB device/sim)
    deploy-device  web-build → cap-sync → device-build →
                   device-install → device-launch  (wireless-capable; needs &target=UDID)
    deploy-prebuilt  cap-sync → device-build → device-install → device-launch — for
                   `bazel run //tools:ios_deploy`, which already staged web/dist
                   (the payload is its label dep), so the server skips web-build
    testflight     web-build → cap-sync → tf-build-number → tf-signing-prep →
                   tf-archive → tf-export → tf-upload  (needs the ASC/signing env
                   vars — see the tf-* block below)
    testflight-prebuilt  same, minus web-build — for `bazel run //tools:ios_testflight`

Nothing here is macOS-specific in the server itself; it simply shells out to the
host's tools. On a non-mac host the Xcode tasks fail cleanly (command not found),
while `install` / `web-build` still work.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def _ios_project_exists() -> bool:
    """True once `cap add ios` has generated the native project. Capacitor 8 (SPM)
    produces App.xcodeproj; older CocoaPods setups add an App.xcworkspace — accept
    either."""
    app = Path(CFG["workspace"]) / "web" / "ios" / "App"
    return (app / "App.xcodeproj").exists() or (app / "App.xcworkspace").exists()


def _default_workspace() -> str:
    # Under `bazel run` the launcher exports the real checkout; otherwise this
    # file lives at <repo>/tools/ios_build_server.py, so the repo is its parent's
    # parent.
    return os.environ.get("BUILD_WORKSPACE_DIRECTORY") or str(Path(__file__).resolve().parents[1])


CFG: dict = {}  # populated in main()


def _log(msg: str) -> None:
    print(msg, flush=True)


# --------------------------------------------------------------------------- #
# Task allowlist
#
# A task is (argv, cwd_relative_to_workspace, needs_ios_project). `argv` may
# contain `{sim}`/`{scheme}`/`{configuration}` placeholders, filled only from
# validated query params (see _params). The web app is a pnpm workspace package
# (web/), so the Capacitor CLI is invoked as `pnpm --dir web exec cap …`.
# --------------------------------------------------------------------------- #
# pnpm runs non-interactively here (no TTY over HTTP), so pre-empt the two places
# it would otherwise BLOCK on a prompt or fail:
#   verify-deps-before-run=false — skip the pre-`run`/`exec` deps-status check,
#     which shells out to `pnpm install` and fails on the repo's un-approved
#     @bufbuild/buf build script (unrelated to iOS).
#   confirm-modules-purge=false  — auto-confirm the "remove & reinstall
#     node_modules from scratch?" prompt (e.g. after a pnpm major upgrade on the
#     host); without it `install` hangs forever waiting for a y/n it can't get.
_PNPM_FLAGS = ["--config.verify-deps-before-run=false", "--config.confirm-modules-purge=false"]
PNPM = ["pnpm", *_PNPM_FLAGS]
CAP = ["pnpm", *_PNPM_FLAGS, "--dir", "web", "exec", "cap"]

# `pnpm install` does its real work but pnpm 11 still exits 1 whenever a package
# has an un-approved build script — here the repo's @bufbuild/buf, a Bazel-side
# codegen tool the iOS build never needs. The workspace approve/ignore lists are
# Bazel-coupled (see pnpm-workspace.yaml's allowBuilds), so rather than touch
# shared config we run install and swallow that ONE benign exit — but only when
# ERR_PNPM_IGNORED_BUILDS is the SOLE pnpm error; any other ERR_PNPM still fails.
_INSTALL_SH = (
    f"set -o pipefail; log=$(mktemp); pnpm {' '.join(_PNPM_FLAGS)} install 2>&1 | tee \"$log\"; "
    "rc=${PIPESTATUS[0]}; "
    'if [ "$rc" -ne 0 ] && grep -q ERR_PNPM_IGNORED_BUILDS "$log" '
    '&& [ "$(grep -c ERR_PNPM "$log")" -eq 1 ]; then '
    'echo "[ios-build] install: sole error is ERR_PNPM_IGNORED_BUILDS '
    '(@bufbuild/buf, unused by iOS) — treating as success"; rc=0; fi; '
    'rm -f "$log"; exit $rc'
)

# Web app build via Bazel (rules_js), NOT raw `pnpm build`: node deps resolve
# hermetically from pnpm-lock.yaml, so a new app dependency (e.g. jsqr) is fetched
# by Bazel with no host `pnpm install`. `//web:ios_payload` is the complete payload
# (vite bundle + the four WASM bundles staged in), so this ALSO folds in what
# stage-wasm used to do. It lands read-only in bazel-bin/web/ios_payload; copy into
# web/dist where `cap sync` reads it (webDir: "dist").
#
# This task exists for the container/iosctl path (the server builds the app). The
# `bazel run //tools:ios_deploy` path never calls it — there the payload is a label
# dep of //tools:ios_deploy, built by that outer run and staged by ios_deploy, so
# Bazel is not re-invoked. --output_base is a DEDICATED base (child_env's
# IOS_BAZEL_OUTPUT_BASE) so an iosctl run against a `bazel run`-started server can't
# deadlock on the outer server lock.
_WEB_BUILD_SH = (
    "set -e; "
    ': "${IOS_BAZEL_OUTPUT_BASE:=$HOME/.cache/ledmapper-ios-bazel}"; '
    'echo "[web-build] bazelisk --output_base=$IOS_BAZEL_OUTPUT_BASE build //web:ios_payload"; '
    'bazelisk --output_base="$IOS_BAZEL_OUTPUT_BASE" build //web:ios_payload; '
    'src="bazel-bin/web/ios_payload"; '
    '[ -d "$src" ] || { echo "[web-build] $src missing after build" >&2; exit 1; }; '
    "rm -rf web/dist; mkdir -p web/dist; "
    'cp -RL "$src"/. web/dist/; '
    "chmod -R u+w web/dist; "
    'echo "[web-build] staged $src -> web/dist"'
)

# xcodebuild container select — App.xcworkspace (CocoaPods) if present, else the
# App.xcodeproj that Capacitor 8's SPM integration produces. Placeholders are
# filled by _fill (literal token replace), so the `{scheme}`/`{configuration}`/
# `{sim}` tokens survive into the command while `$C` etc. are left alone.
_IOS_BUILD_SH = (
    "set -e; "
    'if [ -e App.xcworkspace ]; then C="-workspace App.xcworkspace"; '
    'else C="-project App.xcodeproj"; fi; '
    'echo "[ios-build] xcodebuild $C -scheme {scheme} -configuration {configuration}"; '
    # Generic simulator destination — a compile check needs no specific/booted
    # device, so this is immune to which simulators the host has installed (a
    # named device that doesn't exist is a hard xcodebuild error). ios-run/launch
    # still target a concrete `--sim` since they actually boot + install.
    "xcodebuild $C -scheme {scheme} -configuration {configuration} "
    '-sdk iphonesimulator -destination "generic/platform=iOS Simulator" build'
)

# Quit an app on a device (the end of a HITL run). devicectl terminates by pid
# only, so find the app's install location and kill the processes running from it.
# An app that is installed but not running, or not installed, is already "quit".
# (_fill substitutes {placeholders} in every argv token, so the script avoids them.)
_DEVICE_TERMINATE_PY = r"""
import json, subprocess, sys, tempfile
dev, app = sys.argv[1], sys.argv[2]

def info(*what):
    with tempfile.NamedTemporaryFile(suffix=".json") as f:
        subprocess.run(["xcrun", "devicectl", "device", "info", *what, "--device", dev,
                        "-q", "-j", f.name], check=True, stdout=subprocess.DEVNULL)
        return json.load(open(f.name))["result"]

apps = info("apps", "--bundle-id", app).get("apps", [])
if not apps:
    print(f"[device-terminate] {app} is not installed")
    sys.exit(0)
root = apps[0]["url"].rstrip("/") + "/"
pids = [p["processIdentifier"] for p in info("processes").get("runningProcesses", [])
        if p.get("executable", "").startswith(root)]
for pid in pids:
    subprocess.run(["xcrun", "devicectl", "device", "process", "terminate", "--device", dev,
                    "--pid", str(pid), "-q"], check=True)
print(f"[device-terminate] {app}: quit {len(pids)} process(es)")
"""

# Phone-HITL, bundled app (the hitl-driver task): restore the run's ?driver=… query
# before the app's module runs. (_fill substitutes {placeholders} in every argv
# token, so the script avoids them.)
_HITL_DRIVER_PY = r"""
import json, os, re
query = os.environ.get("CAP_HITL_QUERY", "")
if not query:
    print("[hitl-driver] no driver_query: app starts normally")
    raise SystemExit(0)
open("hitl-driver.js", "w").write(
    "(function(){var q=" + json.dumps(query) + ";"
    "if(location.search!=='?'+q)history.replaceState(history.state,'','/?'+q+location.hash);})();\n"
)
html = open("index.html").read()
tag = '<script src="/hitl-driver.js"></script>'
if tag not in html:
    html, n = re.subn(r"<head([^>]*)>", lambda m: m.group(0) + tag, html, count=1)
    if n != 1:
        raise SystemExit("[hitl-driver] no <head> in index.html")
    open("index.html", "w").write(html)
print("[hitl-driver] app starts with ?" + query)
"""

# Device build (a real iPhone) — mirrors _IOS_BUILD_SH but targets the iphoneos
# SDK and writes to a fixed -derivedDataPath so `device-install` can find the
# signed .app. With a target UDID it builds for that iPhone and registers it (see
# the destination block below); otherwise `generic/platform=iOS` builds WITHOUT the
# device attached (only install + launch need it). `-allowProvisioningUpdates` lets
# automatic signing create/refresh the provisioning profile.
# Headless signing (bench): when a reservation injects a DEDICATED signing keychain
# (HITL_SIGN_KEYCHAIN = its path, HITL_SIGN_KEYCHAIN_PASS = its own password — never
# the user's login password), unlock it and put it on the user search list so
# xcodebuild finds the Apple Development identity without a GUI login session or an
# interactive prompt. Optional HITL_SIGN_TEAM pins DEVELOPMENT_TEAM for automatic
# signing on a multi-team account. All three are unset for local GUI dev, where this
# whole preamble is a no-op and xcodebuild uses the interactive login keychain.
# NOTE: _fill() does literal-token replace (not str.format), so shell `${VAR}` here
# is safe — only the exact `{scheme}`/`{configuration}` placeholders are substituted.
_DEVICE_BUILD_SH = (
    "set -e; "
    'if [ -n "$HITL_SIGN_KEYCHAIN" ] && [ -n "$HITL_SIGN_KEYCHAIN_PASS" ]; then '
    '  echo "[device-build] unlocking signing keychain $HITL_SIGN_KEYCHAIN"; '
    '  security unlock-keychain -p "$HITL_SIGN_KEYCHAIN_PASS" "$HITL_SIGN_KEYCHAIN"; '
    '  security list-keychains -d user -s "$HITL_SIGN_KEYCHAIN" '
    '    "$HOME/Library/Keychains/login.keychain-db"; '
    # Grant apple codesigning tools non-interactive access to the signing key. Without
    # this the key is usable in an interactive login session but NOT from a headless
    # launchd context — codesign/xcodebuild then report "No signing certificate … with
    # a private key" (the cert is visible but the key access is ACL-gated). Seen live:
    # a direct build in the operator session signed fine, the launchd build server did
    # not, until this partition-list grant.
    "  security set-key-partition-list -S apple-tool:,apple: -s "
    '    -k "$HITL_SIGN_KEYCHAIN_PASS" "$HITL_SIGN_KEYCHAIN" >/dev/null 2>&1 || true; '
    "fi; "
    'TEAM_ARG=""; '
    'if [ -n "$HITL_SIGN_TEAM" ]; then TEAM_ARG="DEVELOPMENT_TEAM=$HITL_SIGN_TEAM"; fi; '
    # App Store Connect API key (paid account): lets -allowProvisioningUpdates
    # create/renew the provisioning profile FULLY HEADLESS — a bench build has no
    # interactive Apple ID session. All three vars must be set to take effect.
    'ASC_ARGS=""; '
    'if [ -n "$HITL_ASC_KEY_PATH" ] && [ -n "$HITL_ASC_KEY_ID" ] && [ -n "$HITL_ASC_ISSUER_ID" ]; then '
    '  ASC_ARGS="-authenticationKeyPath $HITL_ASC_KEY_PATH '
    '-authenticationKeyID $HITL_ASC_KEY_ID -authenticationKeyIssuerID $HITL_ASC_ISSUER_ID"; '
    '  echo "[device-build] using ASC API key $HITL_ASC_KEY_ID for headless provisioning"; '
    "fi; "
    # Destination: the target iPhone itself when the request names it by UDID ($1;
    # the phone-HITL device lane always does), plus -allowProvisioningDeviceRegistration,
    # so a newly attached phone registers itself in the team and the managed profile
    # is regenerated to include it. A generic destination never registers anything:
    # a new bench iPhone (mac-mini's iPhone 13, 2026-12-16) then got a profile without
    # its UDID and devicectl install failed with 0xe8008012. Anything else (no target,
    # a simulator/device name) keeps the generic destination, which builds with the
    # device absent. $1 is an argv, never spliced into this script.
    'DEST="generic/platform=iOS"; REG=""; '
    'if printf "%s" "$1" | grep -Eqx "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9A-Fa-f]{40}"; then '
    '  DEST="id=$1"; REG="-allowProvisioningDeviceRegistration"; '
    "fi; "
    'if [ -e App.xcworkspace ]; then C="-workspace App.xcworkspace"; '
    'else C="-project App.xcodeproj"; fi; '
    'echo "[device-build] xcodebuild $C -scheme {scheme} -configuration {configuration} '
    '-sdk iphoneos -destination $DEST $REG $TEAM_ARG"; '
    "xcodebuild $C -scheme {scheme} -configuration {configuration} "
    '-sdk iphoneos -destination "$DEST" '
    "-derivedDataPath build -allowProvisioningUpdates $REG $ASC_ARGS $TEAM_ARG build"
)

# --------------------------------------------------------------------------- #
# TestFlight distribution (tf-*) — archive → export .ipa → upload to App Store
# Connect. Unlike the device-* deploy tasks (which install to a paired iPhone),
# these produce an App-Store-signed build and hand it to TestFlight.
#
# Credentials are read from the SERVER PROCESS ENVIRONMENT (child_env), never
# from the HTTP request — so no secret is ever in a URL or the streamed log. Set
# them where the build server runs (dev Mac shell / launchd, or a GitHub Actions
# `env:` from repo secrets). These are the SAME names the TestFlight job in
# .github/workflows/macos.yaml uses, so one set of secrets serves both paths:
#
#   APP_STORE_CONNECT_KEY_ID          App Store Connect API key — Key ID
#   APP_STORE_CONNECT_ISSUER_ID       …its Issuer ID
#   APP_STORE_CONNECT_KEY_P8_BASE64   base64 of the AuthKey_<KeyID>.p8   (or…)
#   APP_STORE_CONNECT_KEY_P8_PATH     …a path to the .p8 on this machine (or the
#                                     key already sits in ~/.private_keys/)
#   APPLE_TEAM_ID                     10-char Developer Team ID (else SPLANC_IOS_TEAM
#                                     / the ios-config default)
#   APPLE_DIST_CERT_P12_BASE64        base64 of an "Apple Distribution" .p12 —
#   APPLE_DIST_CERT_PASSWORD          …and its export password. OPTIONAL: only
#                                     needed on a machine whose keychain lacks a
#                                     distribution cert (a fresh CI runner). A dev
#                                     Mac that already ships device builds has one.
#   APPLE_PROVISIONING_PROFILE_BASE64 base64 of an App Store distribution
#                                     .mobileprovision for dev.splanc.app that
#                                     includes the APPLE_DIST_CERT_* certificate.
#                                     OPTIONAL but REQUIRED IN CI: when set, the
#                                     archive + export sign MANUALLY with it (no
#                                     -allowProvisioningUpdates, nothing created on
#                                     Apple's side). When unset, Xcode automatic
#                                     signing is used, which on a fresh runner mints
#                                     a new "Apple Development" certificate every
#                                     run and eventually hits Apple's cert cap
#                                     (app-v1.12.1..1.12.7 failed exactly so).
#                                     Create it at developer.apple.com → Profiles →
#                                     "+" → Distribution / App Store Connect → App
#                                     ID dev.splanc.app → the Apple Distribution
#                                     cert in the .p12; download, then
#                                     `base64 -i X.mobileprovision | pbcopy`. It
#                                     expires after a year (or when that cert is
#                                     revoked) — regenerate + update the secret.
#   IOS_BUILD_NUMBER                  CFBundleVersion for this upload (must be
#                                     unique + increasing per TestFlight build);
#                                     defaults to the current epoch seconds.
#   IOS_EXPORT_METHOD                 export method (default app-store-connect).

# Stamp CFBundleVersion so every upload is a distinct, increasing TestFlight
# build. Epoch seconds is monotonic and well under CFBundleVersion's per-field
# limit; override with IOS_BUILD_NUMBER (e.g. CI's run number). cwd web/ios/App,
# so the app Info.plist is App/Info.plist.
_TF_BUILD_NUMBER_SH = (
    "set -e; "
    'bn="${IOS_BUILD_NUMBER:-$(date +%s)}"; '
    'pb=/usr/libexec/PlistBuddy; plist="App/Info.plist"; '
    '"$pb" -c "Set :CFBundleVersion $bn" "$plist" 2>/dev/null '
    '|| "$pb" -c "Add :CFBundleVersion string $bn" "$plist"; '
    'echo "[testflight] CFBundleVersion = $bn"'
)

# Place the App Store Connect API key where xcodebuild + altool look for it, (only
# if a .p12 is supplied) import the distribution cert into a throwaway keychain,
# and (only if APPLE_PROVISIONING_PROFILE_BASE64 is supplied) install the App Store
# provisioning profile and record what tf-archive/tf-export need to sign MANUALLY.
# Reads env; writes nothing that logs a secret (the profile's UUID/Name/team/app id
# are printed — they're identifiers, not secrets: they ship inside every .ipa).
#
# The manual-signing hand-off is web/ios/App/build/tf-signing.env (TF_PROFILE_UUID,
# TF_PROFILE_NAME, TF_TEAM — `printf %q`-quoted, sourced by the later tasks). It's
# deleted up front on every run, so a stale file can never flip a later run that
# has no profile into manual mode.
_TF_SIGNING_ENV = "web/ios/App/build/tf-signing.env"  # relative to the workspace
_TF_SIGNING_PREP_SH = (
    "set -e; "
    ': "${APP_STORE_CONNECT_KEY_ID:?set APP_STORE_CONNECT_KEY_ID (see /tasks)}"; '
    ': "${APP_STORE_CONNECT_ISSUER_ID:?set APP_STORE_CONNECT_ISSUER_ID}"; '
    f'sigenv="$PWD/{_TF_SIGNING_ENV}"; mkdir -p "$(dirname "$sigenv")"; rm -f "$sigenv"; '
    'mkdir -p "$HOME/.private_keys"; '
    'p8="$HOME/.private_keys/AuthKey_${APP_STORE_CONNECT_KEY_ID}.p8"; '
    'if [ -n "${APP_STORE_CONNECT_KEY_P8_BASE64:-}" ]; then '
    '  printf %s "$APP_STORE_CONNECT_KEY_P8_BASE64" | base64 --decode > "$p8"; '
    '  echo "[testflight] wrote ASC API key -> $p8"; '
    'elif [ -n "${APP_STORE_CONNECT_KEY_P8_PATH:-}" ]; then '
    '  cp "$APP_STORE_CONNECT_KEY_P8_PATH" "$p8"; echo "[testflight] copied ASC API key -> $p8"; '
    'elif [ -f "$p8" ]; then echo "[testflight] using existing ASC API key at $p8"; '
    'else echo "[testflight] no ASC API key: set APP_STORE_CONNECT_KEY_P8_BASE64 or _PATH" >&2; exit 1; fi; '
    'chmod 600 "$p8"; '
    'if [ -n "${APPLE_DIST_CERT_P12_BASE64:-}" ]; then '
    '  kc="${TMPDIR:-/tmp}/splanc-ios-signing.keychain-db"; kcpw="$(openssl rand -base64 24)"; '
    '  security delete-keychain "$kc" 2>/dev/null || true; '
    '  security create-keychain -p "$kcpw" "$kc"; '
    '  security set-keychain-settings -lut 21600 "$kc"; '
    '  security unlock-keychain -p "$kcpw" "$kc"; '
    '  p12="${TMPDIR:-/tmp}/splanc-dist.p12"; '
    '  printf %s "$APPLE_DIST_CERT_P12_BASE64" | base64 --decode > "$p12"; '
    '  security import "$p12" -P "${APPLE_DIST_CERT_PASSWORD:-}" -A -t cert -f pkcs12 -k "$kc"; '
    '  security set-key-partition-list -S apple-tool:,apple: -s -k "$kcpw" "$kc" >/dev/null; '
    # Prepend our keychain to the search list (deduped, so re-runs don't stack it).
    '  others="$(security list-keychains -d user | sed -e "s/\\"//g" -e "s/^ *//" | grep -v -F "$kc" || true)"; '
    '  security list-keychains -d user -s "$kc" $others; '
    '  rm -f "$p12"; echo "[testflight] imported distribution cert into a temp keychain"; '
    'else echo "[testflight] APPLE_DIST_CERT_P12_BASE64 unset — using a distribution cert '
    'from the login keychain"; fi; '
    # --- Fixed App Store provisioning profile → manual signing. ---
    'if [ -n "${APPLE_PROVISIONING_PROFILE_BASE64:-}" ]; then '
    "  pb=/usr/libexec/PlistBuddy; "
    '  tmpd="$(mktemp -d "${TMPDIR:-/tmp}/splanc-profile.XXXXXX")"; '
    '  printf %s "$APPLE_PROVISIONING_PROFILE_BASE64" | base64 --decode > "$tmpd/p.mobileprovision"; '
    # A .mobileprovision is a CMS-signed plist; `security cms -D` strips the envelope.
    '  security cms -D -i "$tmpd/p.mobileprovision" -o "$tmpd/p.plist"; '
    '  uuid="$("$pb" -c "Print :UUID" "$tmpd/p.plist")"; '
    '  pname="$("$pb" -c "Print :Name" "$tmpd/p.plist")"; '
    '  pteam="$("$pb" -c "Print :TeamIdentifier:0" "$tmpd/p.plist")"; '
    '  appid="$("$pb" -c "Print :Entitlements:application-identifier" "$tmpd/p.plist")"; '
    '  pexp="$("$pb" -c "Print :ExpirationDate" "$tmpd/p.plist" 2>/dev/null || echo unknown)"; '
    '  echo "[testflight] provisioning profile: name=\\"$pname\\" uuid=$uuid team=$pteam app-id=$appid expires=$pexp"; '
    # App Store profiles list no devices; a development/ad-hoc one does (and an
    # enterprise one sets ProvisionsAllDevices) — none of those can ship to TestFlight.
    '  if "$pb" -c "Print :ProvisionedDevices" "$tmpd/p.plist" >/dev/null 2>&1 '
    '     || "$pb" -c "Print :ProvisionsAllDevices" "$tmpd/p.plist" >/dev/null 2>&1; then '
    '    echo "[testflight] APPLE_PROVISIONING_PROFILE_BASE64 is a development/ad-hoc/enterprise profile — '
    'it must be an App Store (Distribution → App Store Connect) profile" >&2; rm -rf "$tmpd"; exit 1; fi; '
    '  if [ "$appid" != "$pteam.{bundle}" ]; then '
    '    echo "[testflight] profile app-id $appid does not match $pteam.{bundle}" >&2; rm -rf "$tmpd"; exit 1; fi; '
    '  if [ -n "${APPLE_TEAM_ID:-}" ] && [ "$APPLE_TEAM_ID" != "$pteam" ]; then '
    '    echo "[testflight] profile team $pteam != APPLE_TEAM_ID $APPLE_TEAM_ID" >&2; rm -rf "$tmpd"; exit 1; fi; '
    # Xcode <16 reads ~/Library/MobileDevice/…; Xcode 16+ reads
    # ~/Library/Developer/Xcode/UserData/…. Install to both so either finds it.
    '  for d in "$HOME/Library/MobileDevice/Provisioning Profiles" '
    '           "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do '
    '    mkdir -p "$d"; cp "$tmpd/p.mobileprovision" "$d/$uuid.mobileprovision"; done; '
    '  rm -rf "$tmpd"; '
    '  { printf "TF_PROFILE_UUID=%q\\n" "$uuid"; printf "TF_PROFILE_NAME=%q\\n" "$pname"; '
    '    printf "TF_TEAM=%q\\n" "$pteam"; } > "$sigenv"; '
    '  echo "[testflight] installed profile $uuid — MANUAL signing (Apple Distribution + this profile)"; '
    "else "
    '  msg="APPLE_PROVISIONING_PROFILE_BASE64 is unset: falling back to Xcode AUTOMATIC signing '
    "(-allowProvisioningUpdates). On a machine without a cached development cert (every fresh CI "
    "runner) Xcode MINTS A NEW Apple Development certificate via the API key on every run, which "
    "eventually hits Apple's certificate cap and fails the build. Set the profile secret to sign manually.\"; "
    '  echo "[testflight] WARNING: $msg" >&2; '
    '  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::warning title=TestFlight automatic signing::$msg"; fi; '
    "fi"
)

# Archive an App-Store-signed build. Two signing modes, picked by signing-prep's
# hand-off file (build/tf-signing.env):
#  * MANUAL (profile supplied): web/ios-config/manual_signing.pl pins
#    CODE_SIGN_STYLE=Manual + "Apple Distribution" + the profile + its team onto the
#    App target's {configuration} config ONLY (global xcodebuild overrides would
#    also hit the SPM package targets, which reject provisioning profiles). The
#    pbxproj is restored afterwards so a dev Mac's project keeps automatic signing.
#    No -allowProvisioningUpdates and no API key: nothing is created on Apple's side.
#  * AUTOMATIC (no profile — local dev fallback): the ASC API key +
#    -allowProvisioningUpdates let Xcode create/refresh the profile, at the cost of
#    minting an Apple Development cert on a fresh machine (signing-prep warned).
_TF_ARCHIVE_SH = (
    "set -e; "
    'team="${APPLE_TEAM_ID:-${SPLANC_IOS_TEAM:-D9JWD94AGX}}"; '
    'p8="$HOME/.private_keys/AuthKey_${APP_STORE_CONNECT_KEY_ID}.p8"; '
    'if [ -e App.xcworkspace ]; then C="-workspace App.xcworkspace"; else C="-project App.xcodeproj"; fi; '
    "if [ -f build/tf-signing.env ]; then "
    "  . build/tf-signing.env; "
    '  pbx="App.xcodeproj/project.pbxproj"; cp "$pbx" build/project.pbxproj.pre-manual; '
    "  trap 'cp build/project.pbxproj.pre-manual \"$pbx\"' EXIT; "
    '  TF_BUNDLE="{bundle}" TF_CONFIGURATION="{configuration}" TF_TEAM="$TF_TEAM" '
    '  TF_PROFILE_SPECIFIER="$TF_PROFILE_UUID" perl ../../ios-config/manual_signing.pl "$pbx"; '
    '  echo "[tf-archive] xcodebuild archive (MANUAL: Apple Distribution, profile \\"$TF_PROFILE_NAME\\" '
    '$TF_PROFILE_UUID, team $TF_TEAM, {configuration})"; '
    "  xcodebuild $C -scheme {scheme} -configuration {configuration} "
    '  -destination "generic/platform=iOS" '
    '  -archivePath "$PWD/build/App.xcarchive" '
    "  archive; "
    "else "
    '  echo "[tf-archive] WARNING: AUTOMATIC signing (no provisioning profile) — '
    'may mint a new Apple Development certificate" >&2; '
    '  echo "[tf-archive] xcodebuild archive (team $team, {configuration})"; '
    "  xcodebuild $C -scheme {scheme} -configuration {configuration} "
    '  -destination "generic/platform=iOS" '
    '  -archivePath "$PWD/build/App.xcarchive" '
    "  -allowProvisioningUpdates "
    '  -authenticationKeyPath "$p8" '
    '  -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" '
    '  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID" '
    '  DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic '
    "  archive; "
    "fi"
)

# Export the archive to a distributable .ipa (App Store Connect method). MANUAL
# mode (profile supplied) writes signingStyle manual + "Apple Distribution" + a
# provisioningProfiles {bundle id: profile name} map and runs offline; AUTOMATIC
# mode keeps signingStyle automatic + -allowProvisioningUpdates with the API key.
# The ASC key is used by tf-upload either way.
_TF_EXPORT_SH = (
    "set -e; "
    'team="${APPLE_TEAM_ID:-${SPLANC_IOS_TEAM:-D9JWD94AGX}}"; '
    'p8="$HOME/.private_keys/AuthKey_${APP_STORE_CONNECT_KEY_ID}.p8"; '
    'method="${IOS_EXPORT_METHOD:-app-store-connect}"; '
    'mkdir -p "$PWD/build"; plist="$PWD/build/exportOptions.plist"; '
    # XML-escape a value for a <string>.
    "xml() { printf %s \"$1\" | sed -e 's/&/\\&amp;/g' -e 's/</\\&lt;/g' -e 's/>/\\&gt;/g'; }; "
    "if [ -f build/tf-signing.env ]; then "
    '  . build/tf-signing.env; manual=1; team="$TF_TEAM"; '
    '  signing="<key>signingStyle</key><string>manual</string>\n'
    "<key>signingCertificate</key><string>Apple Distribution</string>\n"
    "<key>provisioningProfiles</key><dict>\n"
    '<key>{bundle}</key><string>$(xml "$TF_PROFILE_NAME")</string>\n'
    '</dict>"; '
    "else "
    '  manual=0; signing="<key>signingStyle</key><string>automatic</string>"; '
    "fi; "
    # Unquoted heredoc so $method/$team/$signing expand; the plist itself has no
    # braces that _fill could disturb (only {bundle} above, deliberately).
    'cat > "$plist" <<PLIST\n'
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
    '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    '<plist version="1.0"><dict>\n'
    "<key>method</key><string>$method</string>\n"
    "<key>teamID</key><string>$team</string>\n"
    "$signing\n"
    "<key>destination</key><string>export</string>\n"
    "</dict></plist>\n"
    "PLIST\n"
    'if [ "$manual" = 1 ]; then '
    '  echo "[tf-export] xcodebuild -exportArchive (method $method, MANUAL signing, profile \\"$TF_PROFILE_NAME\\")"; '
    "  xcodebuild -exportArchive "
    '  -archivePath "$PWD/build/App.xcarchive" '
    '  -exportOptionsPlist "$plist" '
    '  -exportPath "$PWD/build/export"; '
    "else "
    '  echo "[tf-export] xcodebuild -exportArchive (method $method, automatic signing)"; '
    "  xcodebuild -exportArchive "
    '  -archivePath "$PWD/build/App.xcarchive" '
    '  -exportOptionsPlist "$plist" '
    '  -exportPath "$PWD/build/export" '
    "  -allowProvisioningUpdates "
    '  -authenticationKeyPath "$p8" '
    '  -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" '
    '  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"; '
    "fi"
)

# Upload the exported .ipa to App Store Connect / TestFlight. altool finds the
# AuthKey_<KeyID>.p8 in ~/.private_keys (written by signing-prep).
#
# `--upload-app` asks App Store Connect to look up the app's Apple ID from the
# bundle id, and that lookup failed for every app-v* tag ("Cannot determine the
# Apple ID from Bundle ID 'dev.splanc.app'") even though the app record exists.
# So name the app explicitly: `--upload-package` with its Apple ID (the number in
# the App Store Connect URL, apps/<id>/...; not secret) and the bundle's versions.
APPLE_APP_ID_DEFAULT = "6803339540"
_TF_UPLOAD_SH = (
    "set -e; "
    'ipa="$(ls "$PWD"/build/export/*.ipa 2>/dev/null | head -1)"; '
    '[ -n "$ipa" ] || { echo "[tf-upload] no .ipa in build/export (run tf-export first)" >&2; exit 1; }; '
    'tmp="$(mktemp -d)"; '
    'unzip -q -o "$ipa" "Payload/*.app/Info.plist" -d "$tmp"; '
    'plist="$(ls "$tmp"/Payload/*.app/Info.plist | head -1)"; '
    'bid="$(/usr/libexec/PlistBuddy -c \'Print :CFBundleIdentifier\' "$plist")"; '
    'bver="$(/usr/libexec/PlistBuddy -c \'Print :CFBundleVersion\' "$plist")"; '
    'bshort="$(/usr/libexec/PlistBuddy -c \'Print :CFBundleShortVersionString\' "$plist")"; '
    f'appid="${{APPLE_APP_ID:-{APPLE_APP_ID_DEFAULT}}}"; '
    'echo "[tf-upload] uploading $ipa ($bid $bshort ($bver), Apple ID $appid)"; '
    'xcrun altool --upload-package "$ipa" -t ios --apple-id "$appid" '
    '--bundle-id "$bid" --bundle-version "$bver" --bundle-short-version-string "$bshort" '
    '--apiKey "$APP_STORE_CONNECT_KEY_ID" --apiIssuer "$APP_STORE_CONNECT_ISSUER_ID"; '
    'echo "[tf-upload] uploaded — App Store Connect will process the build '
    '(a few minutes) before it shows in TestFlight"'
)


# --- iOS Simulator (the ios-sim HITL unit) ---------------------------------- #
# Its own -derivedDataPath (build-sim) so a simulator build never shares products
# with the signed device build (build/). Code signing off: a simulator app needs
# none (the linker's ad-hoc signature is enough to run on Apple silicon).
_SIM_BUILD_SH = (
    "set -e; "
    'if [ -e App.xcworkspace ]; then C="-workspace App.xcworkspace"; '
    'else C="-project App.xcodeproj"; fi; '
    'echo "[sim-build] xcodebuild $C -scheme {scheme} -configuration {configuration} (simulator)"; '
    "xcodebuild $C -scheme {scheme} -configuration {configuration} "
    '-sdk iphonesimulator -destination "generic/platform=iOS Simulator" '
    "-derivedDataPath build-sim CODE_SIGNING_ALLOWED=NO build"
)

# Boot the simulator if it isn't (bootstatus -b boots it and blocks until SpringBoard
# is up; on an already-booted device it returns at once).
_SIM_BOOT_SH = (
    "set -e; " 'echo "[sim-boot] simctl bootstatus $1 -b"; ' 'xcrun simctl bootstatus "$1" -b'
)

# The ImpossiBLE provider's socket. A ble=real ios-sim run REQUIRES it and the shim
# (pi/hitl/phone/impossible/install.sh puts it under Application Support; override
# with $IMPOSSIBLE_SHIM): without them the app would just see Bluetooth "powered
# off" and the run would fail much later, at the BLE scan.
IMPOSSIBLE_SOCK = "/tmp/impossible.sock"

# Launch on the simulator. sim_ble=impossible (env CAP_SIM_BLE) injects the shim
# into THIS launch only (SIMCTL_CHILD_ vars reach the app's environment): the
# library is never linked into the app, so no device/TestFlight build can carry it.
# The shim swizzles CoreBluetooth in +load and forwards it to the ImpossiBLE-Mac
# provider over /tmp/impossible.sock, which drives the Mac's own radio.
_SIM_LAUNCH_SH = (
    'set -e; dev="$1"; app="$2"; '
    'if [ "${CAP_SIM_BLE:-}" = impossible ]; then '
    '  shim="${IMPOSSIBLE_SHIM:-$HOME/Library/Application Support/splanc-hitl/impossible/libImpossiBLE-sim.dylib}"; '
    '  [ -f "$shim" ] || { echo "[sim-launch] sim_ble=impossible but no shim at $shim '
    '(run pi/hitl/phone/impossible/install.sh as this user)" >&2; exit 2; }; '
    f'  sock="${{IMPOSSIBLE_SOCK:-{IMPOSSIBLE_SOCK}}}"; '
    '  [ -S "$sock" ] || { echo "[sim-launch] sim_ble=impossible but the '
    'ImpossiBLE provider is not running (no $sock)" >&2; exit 2; }; '
    '  export SIMCTL_CHILD_DYLD_INSERT_LIBRARIES="$shim"; '
    '  echo "[sim-launch] real BLE: injecting the ImpossiBLE shim ($shim)"; '
    "fi; "
    'echo "[sim-launch] simctl launch --terminate-running-process $dev $app"; '
    'xcrun simctl launch --terminate-running-process "$dev" "$app"'
)

# Quit the app (end of a HITL run). Not running / not installed = already quit.
_SIM_TERMINATE_SH = (
    'xcrun simctl terminate "$1" "$2" 2>/dev/null '
    '&& echo "[sim-terminate] quit $2" || echo "[sim-terminate] $2 was not running"'
)


def _tasks() -> dict:
    return {
        "install": {
            "argv": ["bash", "-c", _INSTALL_SH],
            "cwd": ".",
            "desc": "pnpm install — pull Capacitor deps (tolerates the buf ignored-build gate)",
        },
        "web-build": {
            "argv": ["bash", "-c", _WEB_BUILD_SH],
            "cwd": ".",
            "desc": "bazel build //web:dist (hermetic node deps) -> web/dist",
        },
        "cap-add-ios": {
            "argv": [*CAP, "add", "ios"],
            "cwd": ".",
            "desc": "cap add ios — ONE-TIME: generate the native web/ios/App project",
        },
        "ios-config": {
            "argv": ["bash", "web/ios-config/apply.sh"],
            "cwd": ".",
            "needs_ios": True,
            "desc": "apply hand-maintained Info.plist usage strings to the fresh project",
        },
        "stage-wasm": {
            "argv": ["bash", "tools/stage_ios_wasm.sh"],
            "cwd": ".",
            "desc": "build + stage the solver/pulse/fx-compiler/fx-vm WASM into web/dist "
            "(the wrapper has no backend to serve them). Run AFTER web-build.",
        },
        "cap-sync": {
            "argv": [*CAP, "sync", "ios"],
            "cwd": ".",
            "desc": "cap sync ios — copy web/dist + resolve plugins (SPM in Cap 8)",
        },
        "hitl-driver": {
            # Phone-HITL, bundled app: after cap-sync, make the app start in driver
            # mode. The app reads `?driver=…` from location.search, which a bundled
            # load (capacitor://localhost/) never has, so a tiny classic script that
            # runs before the app's module restores the query with replaceState (no
            # navigation). A later normal cap-sync recopies public/ and drops it.
            # No-op without driver_query.
            "argv": ["python3", "-c", _HITL_DRIVER_PY],
            "cwd": "web/ios/App/App/public",
            "needs_ios": True,
            "desc": "phone-HITL: start the bundled app with ?<driver_query> (after cap-sync)",
        },
        "pod-install": {
            "argv": ["pod", "install"],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "pod install (only for a CocoaPods setup; Cap 8 uses SPM)",
        },
        "ios-build": {
            # Capacitor 8 uses Swift Package Manager → an App.xcodeproj (no Pods,
            # no App.xcworkspace). Pick -workspace only if one exists (older Pods
            # setups), else -project; xcodebuild resolves SPM deps on build.
            "argv": ["bash", "-c", _IOS_BUILD_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcodebuild build for the simulator (SPM or Pods; no launch)",
        },
        "ios-run": {
            "argv": [*CAP, "run", "ios", "--target", "{target}"],
            "cwd": ".",
            "needs_ios": True,
            "desc": "cap run ios — build + launch on --target (sim name, device name, or UDID)",
        },
        # Wireless device deploy (device-build → device-install → device-launch,
        # or the `deploy-device` chain). These go through devicectl (CoreDevice),
        # which reaches a device over USB *or* Wi-Fi — unlike `cap run`/native-run
        # (ios-run), whose device discovery can't see network-connected devices.
        "device-build": {
            # {target} rides as $1 (see _DEVICE_BUILD_SH): a UDID builds for that
            # iPhone and registers it with the team if it is new.
            "argv": ["bash", "-c", _DEVICE_BUILD_SH, "device-build", "{target}"],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcodebuild a signed device .app (iphoneos SDK); &target=<UDID> builds "
            "for that iPhone and registers it if new",
        },
        "device-install": {
            # Product path matches device-build's -derivedDataPath (relative to cwd).
            "argv": [
                "xcrun",
                "devicectl",
                "device",
                "install",
                "app",
                "--device",
                "{target}",
                "build/Build/Products/{configuration}-iphoneos/App.app",
            ],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "install the device .app on {target} over USB/Wi-Fi (devicectl)",
        },
        "device-launch": {
            "argv": [
                "xcrun",
                "devicectl",
                "device",
                "process",
                "launch",
                "--terminate-existing",
                "--device",
                "{target}",
                "{bundle}",
            ],
            "cwd": ".",
            "desc": "launch {bundle} on {target} over USB/Wi-Fi (devicectl; no console)",
        },
        "device-terminate": {
            # The end of a HITL run: quit the app so it lets go of the device under
            # test (a player serves ONE wss session, so a leftover app blocks the
            # next run's phone).
            "argv": ["python3", "-c", _DEVICE_TERMINATE_PY, "{target}", "{bundle}"],
            "cwd": ".",
            "desc": "quit {bundle} on {target} (devicectl), if it is running",
        },
        # --- TestFlight distribution (tf-*): archive → export .ipa → upload. --- #
        "tf-build-number": {
            "argv": ["bash", "-c", _TF_BUILD_NUMBER_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "stamp CFBundleVersion (IOS_BUILD_NUMBER, else epoch) so the upload is a new build",
        },
        "tf-signing-prep": {
            "argv": ["bash", "-c", _TF_SIGNING_PREP_SH],
            "cwd": ".",
            "desc": "place the ASC API key (+ optional dist cert .p12 + App Store provisioning "
            "profile) for signing/upload (reads env)",
        },
        "tf-archive": {
            "argv": ["bash", "-c", _TF_ARCHIVE_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcodebuild archive — App-Store-signed: manual (dist cert + profile) when "
            "APPLE_PROVISIONING_PROFILE_BASE64 is set, else automatic via the ASC API key",
        },
        "tf-export": {
            "argv": ["bash", "-c", _TF_EXPORT_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcodebuild -exportArchive → build/export/*.ipa (app-store-connect method)",
        },
        "tf-upload": {
            "argv": ["bash", "-c", _TF_UPLOAD_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcrun altool --upload-package — push the .ipa to App Store Connect / TestFlight",
        },
        "list-devices": {
            "argv": ["xcrun", "xctrace", "list", "devices"],
            "cwd": ".",
            "desc": "list connected devices + simulators (names + UDIDs for --target)",
        },
        "device-log": {
            # Relaunch the app on the device with its stdout/stderr streamed back
            # (print() from native code, and Capacitor's forwarded JS console).
            # Streams until the client disconnects — run in the background and stop.
            "argv": [
                "xcrun",
                "devicectl",
                "device",
                "process",
                "launch",
                "--console",
                "--terminate-existing",
                "--device",
                "{target}",
                "{bundle}",
            ],
            "cwd": ".",
            "desc": "relaunch {bundle} on {target}, streaming its console (logs) back",
        },
        "open-xcode": {
            "argv": [*CAP, "open", "ios"],
            "cwd": ".",
            "needs_ios": True,
            "desc": "cap open ios — open the project in Xcode on the host",
        },
        "list-sims": {
            "argv": ["xcrun", "simctl", "list", "devices", "available"],
            "cwd": ".",
            "desc": "list bootable simulator devices",
        },
        # --- iOS Simulator (ios-sim HITL unit): boot → build → install → launch. --- #
        "sim-boot": {
            "argv": ["bash", "-c", _SIM_BOOT_SH, "sim-boot", "{target}"],
            "cwd": ".",
            "desc": "boot simulator {target} (name or UDID) if needed and wait until ready",
        },
        "sim-build": {
            "argv": ["bash", "-c", _SIM_BUILD_SH],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "xcodebuild the simulator .app into build-sim/ (unsigned; no launch)",
        },
        "sim-install": {
            "argv": [
                "xcrun",
                "simctl",
                "install",
                "{target}",
                "build-sim/Build/Products/{configuration}-iphonesimulator/App.app",
            ],
            "cwd": "web/ios/App",
            "needs_ios": True,
            "desc": "install the simulator .app on {target} (simctl)",
        },
        "sim-launch": {
            "argv": ["bash", "-c", _SIM_LAUNCH_SH, "sim-launch", "{target}", "{bundle}"],
            "cwd": ".",
            "desc": "launch {bundle} on simulator {target}; &sim_ble=impossible injects the "
            "ImpossiBLE shim (real BLE via the Mac's radio)",
        },
        "sim-terminate": {
            "argv": ["bash", "-c", _SIM_TERMINATE_SH, "sim-terminate", "{target}", "{bundle}"],
            "cwd": ".",
            "desc": "quit {bundle} on simulator {target}, if it is running",
        },
    }


# One build at a time per checkout. A Mac bench serves several iPhone units
# (mac-mini: ios-phone + ios-phone-2; hitl-rig-mac-2: ios-16e + ios-15) from ONE
# build server and ONE workspace, and each unit's run is a chained
# cap-sync,hitl-driver,device-build,device-install,device-launch. Two runs at once
# would overwrite each other's web payload, driver query and signed .app (same
# web/ios/App/App/public and -derivedDataPath build), so a phone could be handed
# the other run's app. Tasks that touch the workspace take this lock; the run
# holds it until its first task that doesn't (device-launch etc.), so a second
# phone's build waits for the first one's install, not for its whole journey.
_WORKSPACE_LOCK = threading.Lock()
# Tasks that only talk to a device or list things: no workspace files involved.
# device-log streams until the client disconnects, so it must never hold the lock.
_LOCK_FREE_TASKS = frozenset(
    {
        "doctor",
        "device-launch",
        "device-log",
        "device-terminate",
        "list-devices",
        "list-sims",
        "sim-boot",
        "sim-launch",
        "sim-terminate",
    }
)


def _needs_workspace_lock(name: str) -> bool:
    return name not in _LOCK_FREE_TASKS


# Convenience chains — each expands to a stop-on-failure sequence of tasks above.
# No pod-install: Capacitor 8 resolves iOS deps via Swift Package Manager, so
# `cap sync` is the whole story (pod-install stays available for Pods setups).
# web-build now produces the COMPLETE payload (//web:ios_payload folds in the WASM
# that stage-wasm used to stage), so stage-wasm is no longer in the chains — it
# stays available as a standalone task for manual use.
CHAINS = {
    "bootstrap": ["install", "web-build", "cap-add-ios", "ios-config", "cap-sync"],
    "rebuild": ["web-build", "cap-sync", "ios-build"],
    "launch": ["web-build", "cap-sync", "ios-run"],
    # Wireless-capable device deploy: like `launch` but the last three steps go
    # through devicectl (USB or Wi-Fi) instead of `cap run` (USB only). Needs
    # &target=<device UDID>.
    "deploy-device": ["web-build", "cap-sync", "device-build", "device-install", "device-launch"],
    # Same as deploy-device, but the final step relaunches with the console
    # attached (device-log) so the app's stdout/stderr + forwarded JS console
    # stream back until the client disconnects.
    "deploy-device-log": ["web-build", "cap-sync", "device-build", "device-install", "device-log"],
    # PREBUILT variants: the caller already staged web/dist (the payload is a label
    # dep it built), so skip web-build. This is what `bazel run //tools:ios_deploy`
    # uses — no Bazel re-invocation on the server.
    "deploy-prebuilt": ["cap-sync", "device-build", "device-install", "device-launch"],
    "deploy-prebuilt-log": ["cap-sync", "device-build", "device-install", "device-log"],
    # TestFlight: build the App-Store-signed .ipa and upload it. `testflight`
    # builds the web payload here (container/iosctl path); `testflight-prebuilt`
    # skips web-build because `bazel run //tools:ios_testflight` already staged it.
    "testflight": [
        "web-build",
        "cap-sync",
        "tf-build-number",
        "tf-signing-prep",
        "tf-archive",
        "tf-export",
        "tf-upload",
    ],
    "testflight-prebuilt": [
        "cap-sync",
        "tf-build-number",
        "tf-signing-prep",
        "tf-archive",
        "tf-export",
        "tf-upload",
    ],
}

# Query params we allow into argv templates, with the pattern each must match.
# Kept strict so a template substitution can never inject a shell/argv surprise
# (argv is passed to Popen without a shell, but validate anyway — defence in depth).
_PARAM_RE = {
    # `target` is what `cap run ios --target` accepts: a simulator name, a device
    # name, or a device UDID (hex + dashes on modern iPhones). Apostrophes/spaces
    # in device names are fine — argv is exec'd without a shell — but stay bounded.
    "target": re.compile(r"^[A-Za-z0-9 '._:()+-]{1,80}$"),
    "scheme": re.compile(r"^[A-Za-z0-9_.-]{1,64}$"),
    "configuration": re.compile(r"^[A-Za-z0-9_.-]{1,32}$"),
    "bundle": re.compile(r"^[A-Za-z0-9._-]{1,80}$"),
}
_PARAM_DEFAULT = {
    "target": "iPhone 17",
    "scheme": "App",
    "configuration": "Debug",
    "bundle": "dev.splanc.app",
}

# `server_url` is NOT an argv placeholder — it never touches a command line. It is
# passed through to the task env as CAP_SERVER_URL, which capacitor.config.ts reads
# so `cap sync` bakes `server.url` into the native app (the phone-HITL driver seam:
# the WKWebView then loads that station URL, with its ?driver=/&ble=real query,
# instead of the bundle). Validated to a plain http(s) URL shape (defence in depth;
# it only ever becomes an environment value, never a shell token).
_SERVER_URL_RE = re.compile(r"^https?://[^\s'\"]{1,300}$")
# Bundled phone-HITL: a staged app dir (cap sync's webDir, via CAP_WEB_DIR) and the
# query hitl-driver restores (CAP_HITL_QUERY). Env only, never argv; the query is
# also JSON-encoded where it lands in the page.
_WEB_DIR_RE = re.compile(r"^/[A-Za-z0-9._/-]{1,250}$")
_DRIVER_QUERY_RE = re.compile(r"^[A-Za-z0-9=&:/._%+-]{1,400}$")
# ios-sim real BLE (CAP_SIM_BLE, read by sim-launch). Env only; one known value.
_SIM_BLE_VALUES = ("impossible",)


def _params(q: dict) -> dict:
    out = dict(_PARAM_DEFAULT)
    for k, rx in _PARAM_RE.items():
        v = q.get(k, [None])[0]
        if v is None:
            continue
        if not rx.match(v):
            raise ValueError(f"invalid value for {k!r}: {v!r}")
        out[k] = v
    return out


def _fill(argv: list[str], params: dict) -> list[str]:
    # Literal token replace (not str.format): only the exact `{sim}`/`{scheme}`/
    # `{configuration}` placeholders are substituted, leaving any other braces —
    # e.g. `${PIPESTATUS[0]}` in the install script — untouched.
    out = []
    for a in argv:
        for k, v in params.items():
            a = a.replace("{" + k + "}", v)
        out.append(a)
    return out


# --------------------------------------------------------------------------- #
# Toolchain / project introspection
# --------------------------------------------------------------------------- #
def _ver(argv: list[str]) -> str:
    exe = shutil.which(argv[0])
    if not exe:
        return "not found"
    try:
        out = subprocess.run(argv, capture_output=True, text=True, timeout=30, cwd=CFG["workspace"])
        return (
            (out.stdout or out.stderr).strip().splitlines()[0]
            if (out.stdout or out.stderr)
            else "(no output)"
        )
    except Exception as e:  # noqa: BLE001
        return f"error: {e}"


def doctor_report() -> str:
    ws = Path(CFG["workspace"])

    def state(exists: bool, missing_hint: str) -> str:
        return "present" if exists else missing_hint

    dist = state((ws / "web" / "dist" / "index.html").exists(), "MISSING (run web-build)")
    capcfg = state((ws / "web" / "capacitor.config.ts").exists(), "MISSING")
    proj = state(_ios_project_exists(), "MISSING (run cap-add-ios)")
    lines = [
        "Splanc iOS build server — toolchain & project state",
        f"  workspace     : {ws}",
        "",
        "  toolchain:",
        f"    node        : {_ver(['node', '--version'])}",
        f"    pnpm        : {_ver(['pnpm', '--version'])}",
        f"    cap (cli)   : {_ver(['pnpm', '--dir', 'web', 'exec', 'cap', '--version'])}",
        f"    xcodebuild  : {_ver(['xcodebuild', '-version'])}",
        f"    cocoapods   : {_ver(['pod', '--version'])}",
        f"    simctl      : {'present' if shutil.which('xcrun') else 'not found'}",
        "",
        "  project state:",
        f"    web/dist            : {dist}",
        f"    capacitor.config.ts : {capcfg}",
        f"    web/ios/App project : {proj}",
    ]
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
class Handler(BaseHTTPRequestHandler):
    server_version = "ios-build-server/1.0"

    def do_GET(self) -> None:
        self._dispatch()

    def do_POST(self) -> None:
        self._dispatch()

    def log_message(self, fmt: str, *args) -> None:
        _log("%s - %s" % (self.address_string(), fmt % args))

    # -- helpers ------------------------------------------------------------ #
    def _write(self, data) -> bool:
        if isinstance(data, str):
            data = data.encode("utf-8", "replace")
        try:
            self.wfile.write(data)
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError):
            return False

    def _begin_stream(self, content_type: str = "text/plain; charset=utf-8") -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def _json(self, obj, code: int = 200) -> None:
        body = json.dumps(obj, indent=2).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _text(self, text: str, code: int = 200) -> None:
        body = text.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _dispatch(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path.rstrip("/") or "/"
        q = urllib.parse.parse_qs(parsed.query)

        # Optional shared-secret gate (CFG['token']); off by default, matching
        # flash_server's host-only-LAN posture. When set, require ?token= or the
        # X-Build-Token header on anything that runs a task.
        try:
            if route == "/":
                self._usage()
            elif route == "/tasks":
                self._json({"tasks": _tasks(), "chains": CHAINS})
            elif route == "/doctor":
                if not self._auth(q):
                    return
                self._text(doctor_report())
            elif route == "/run":
                if not self._auth(q):
                    return
                self._run(q.get("task", [""])[0], q)
            else:
                self._text(f"no such endpoint: {route}\n", 404)
        except ValueError as e:
            self._text(f"error: {e}\n", 400)
        except Exception as e:  # noqa: BLE001
            self._text(f"error: {e}\n", 500)

    def _auth(self, q: dict) -> bool:
        want = CFG.get("token")
        if not want:
            return True
        got = q.get("token", [None])[0] or self.headers.get("X-Build-Token")
        if got == want:
            return True
        self._text("error: bad or missing build token\n", 403)
        return False

    # -- endpoints ---------------------------------------------------------- #
    def _usage(self) -> None:
        self._text(
            f"{__doc__}\n"
            f"workspace : {CFG['workspace']}\n"
            f"tasks     : {', '.join(_tasks())}\n"
            f"chains    : {', '.join(CHAINS)}\n"
        )

    def _run(self, task_arg: str, q: dict) -> None:
        if not task_arg:
            self._text("error: /run needs ?task=NAME (see /tasks)\n", 400)
            return
        # Expand chains and comma-lists into a flat task sequence.
        seq: list[str] = []
        for name in task_arg.split(","):
            name = name.strip()
            if not name:
                continue
            if name == "doctor":
                seq.append("doctor")
            elif name in CHAINS:
                seq.extend(CHAINS[name])
            else:
                seq.append(name)

        tasks = _tasks()
        for name in seq:
            if name != "doctor" and name not in tasks:
                self._text(f"error: unknown task {name!r} (see /tasks)\n", 400)
                return

        params = _params(q)  # validates; raises ValueError → 400
        # Optional per-run env: server_url → CAP_SERVER_URL for `cap sync` (the
        # phone-HITL driver seam; see _SERVER_URL_RE). Env only, never argv.
        env_over: dict[str, str] = {}
        server_url = q.get("server_url", [None])[0]
        if server_url is not None:
            if not _SERVER_URL_RE.match(server_url):
                raise ValueError(f"invalid server_url: {server_url!r}")
            env_over["CAP_SERVER_URL"] = server_url
        web_dir = q.get("web_dir", [None])[0]
        if web_dir is not None:
            if not _WEB_DIR_RE.match(web_dir) or ".." in web_dir.split("/"):
                raise ValueError(f"invalid web_dir: {web_dir!r}")
            if not os.path.isfile(os.path.join(web_dir, "index.html")):
                raise ValueError(f"web_dir has no index.html: {web_dir!r}")
            env_over["CAP_WEB_DIR"] = web_dir
        driver_query = q.get("driver_query", [None])[0]
        if driver_query is not None:
            if not _DRIVER_QUERY_RE.match(driver_query):
                raise ValueError(f"invalid driver_query: {driver_query!r}")
            env_over["CAP_HITL_QUERY"] = driver_query
        sim_ble = q.get("sim_ble", [None])[0]
        if sim_ble is not None:
            if sim_ble not in _SIM_BLE_VALUES:
                raise ValueError(f"invalid sim_ble: {sim_ble!r}")
            env_over["CAP_SIM_BLE"] = sim_ble
        # Device builds default to Release, simulator builds stay Debug.
        # Swift compiled -Onone is 10-100x slower, and the native capture path's
        # per-pixel reduction runs 30x/s on real hardware — a Debug device build
        # once looked like a 1.7fps architectural failure when it was purely the
        # optimizer being off. Nothing on-device is timed meaningfully in Debug,
        # so pay the compile cost by default and let --configuration override.
        if "configuration" not in q and any(n.startswith(("device-", "tf-")) for n in seq):
            params["configuration"] = "Release"
            self_note = True
        else:
            self_note = False

        self._begin_stream()
        if self_note:
            self._write(
                "[ios-build] configuration=Release (device build default; "
                "pass --configuration Debug to override)\n"
            )
        self._write(
            f"[ios-build] workspace={CFG['workspace']}\n[ios-build] plan: {' → '.join(seq)}\n\n"
        )
        if env_over.get("CAP_SERVER_URL"):
            self._write(
                f"[ios-build] CAP_SERVER_URL={env_over['CAP_SERVER_URL']} "
                "(cap sync bakes this as Capacitor server.url)\n\n"
            )
        held = False
        try:
            for name in seq:
                if _needs_workspace_lock(name):
                    if not held:
                        if not _WORKSPACE_LOCK.acquire(blocking=False):
                            self._write("[ios-build] another run is using the workspace; waiting\n")
                            _WORKSPACE_LOCK.acquire()
                        held = True
                elif held:
                    _WORKSPACE_LOCK.release()
                    held = False
                if name == "doctor":
                    self._write(doctor_report() + "\n")
                    continue
                rc = self._run_one(name, tasks[name], params, env_over)
                if rc != 0:
                    self._write(f"\n[ios-build] task {name!r} failed (exit {rc}); stopping.\n")
                    return
            self._write("\n[ios-build] all tasks OK.\n")
        finally:
            if held:
                _WORKSPACE_LOCK.release()

    def _run_one(self, name: str, task: dict, params: dict, env_over: dict | None = None) -> int:
        cwd = str(Path(CFG["workspace"]) / task.get("cwd", "."))
        if task.get("needs_ios") and not _ios_project_exists():
            self._write(
                f"[ios-build] {name}: no native project yet — run 'cap-add-ios' "
                "(or the 'bootstrap' chain) first.\n"
            )
            return 1
        argv = _fill(task["argv"], params)
        self._write(f"[ios-build] $ {' '.join(argv)}\n[ios-build]   cwd={cwd}\n\n")
        try:
            proc = subprocess.Popen(
                argv,
                cwd=cwd,
                stdin=subprocess.DEVNULL,  # no TTY over HTTP — any prompt gets EOF
                # and the tool takes its default instead of hanging forever.
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env={**child_env(), **(env_over or {})},
                bufsize=1,
                text=True,
            )
        except OSError as e:
            self._write(f"[ios-build] cannot launch {argv[0]!r}: {e}\n")
            return 127
        assert proc.stdout is not None
        for line in proc.stdout:
            if not self._write(line):
                proc.terminate()  # client hung up — abort the build
                return 130
        rc = proc.wait()
        self._write(f"\n[ios-build] {name}: exit {rc}\n")
        return rc


def child_env() -> dict:
    """Strip bazel-injected vars so a task's own tooling starts from a clean env."""
    env = dict(os.environ)
    for k in list(env):
        if k.startswith(("BAZEL", "TEST_", "RUNFILES", "BUILD_WORK")) or k in (
            "JAVA_RUNFILES",
            "RUN_UNDER_RUNFILES",
        ):
            env.pop(k, None)
    # Capacitor/CocoaPods want a UTF-8 locale and a HOME; inherit the host's.
    env.setdefault("LANG", "en_US.UTF-8")
    # Silence the Capacitor CLI's first-run telemetry question so `cap add ios`
    # never waits on a prompt (belt-and-suspenders with stdin=DEVNULL).
    env.setdefault("CAP_DISABLE_TELEMETRY", "true")
    # Dedicated Bazel output base for the nested web-build / stage-wasm builds, so
    # they don't contend for the server lock an outer `bazel run //tools:ios_deploy`
    # (the sidecar's parent) holds — that would deadlock. web-build reads this;
    # stage_ios_wasm.sh passes it through as --output_base when set. (Name doesn't
    # start with BAZEL_, so the strip loop above leaves it alone.)
    env.setdefault("IOS_BAZEL_OUTPUT_BASE", os.path.expanduser("~/.cache/ledmapper-ios-bazel"))
    return env


def _load_dotenv(workspace: str) -> list[str]:
    """Populate os.environ from <workspace>/credentials/.env if it exists, so the
    ASC/signing vars a dev drops there are picked up automatically (the sidecar
    inherits this env → child_env → the tf-* tasks). Only fills vars that aren't
    ALREADY set, so a real shell/CI env always wins; the file is gitignored
    (credentials/), and never present in a CI checkout, so this no-ops there.

    Deliberately tiny: KEY=VALUE per line, '#' comments and blanks skipped,
    optional surrounding quotes stripped. Returns the names it set (for logging —
    never the values)."""
    path = Path(workspace) / "credentials" / ".env"
    if not path.is_file():
        return []
    loaded: list[str] = []
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        if not key or key in os.environ:
            continue
        val = val.strip().strip("'").strip('"')
        os.environ[key] = val
        loaded.append(key)
    return loaded


def _lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def main() -> int:
    ap = argparse.ArgumentParser(description="Host Capacitor/Xcode build helper for Splanc iOS.")
    ap.add_argument(
        "--host",
        default="0.0.0.0",
        help="bind address (default 0.0.0.0 so the container can reach it)",
    )
    ap.add_argument("--port", type=int, default=8099, help="HTTP port (default 8099)")
    ap.add_argument(
        "--workspace",
        default=_default_workspace(),
        help="repo root to build in (default: this checkout)",
    )
    ap.add_argument(
        "--token",
        default=os.environ.get("IOS_BUILD_TOKEN"),
        help="optional shared secret; when set, /run and /doctor require it "
        "(?token= or X-Build-Token). Default: $IOS_BUILD_TOKEN or none.",
    )
    args = ap.parse_args()

    CFG.update(workspace=str(Path(args.workspace).resolve()), token=args.token)

    dotenv = _load_dotenv(CFG["workspace"])
    if dotenv:
        _log(f"loaded credentials/.env: {', '.join(dotenv)}")

    # Fail LOUDLY on a port conflict rather than silently yielding it. A stale
    # ios_build_server (e.g. a hand-started one from another checkout) squatting the
    # port would otherwise keep answering with the WRONG workspace/PATH while the
    # real (launchd) server crash-loops — a confusing failure. Name it explicitly.
    try:
        httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    except OSError as e:
        _log(
            f"FATAL: cannot bind {args.host}:{args.port} ({e}). "
            f"Another process is likely holding the port — check "
            f"`lsof -nP -iTCP:{args.port} -sTCP:LISTEN` and kill the stale server, "
            f"then restart this one."
        )
        return 1
    lan = _lan_ip()
    _log(f"ios-build-server on {args.host}:{args.port}  (workspace {CFG['workspace']})")
    _log("  from the container:  tools/iosctl doctor")
    _log(f"  or:                  curl -N host.docker.internal:{args.port}/doctor")
    _log(f"  on the LAN:          http://{lan}:{args.port}/")
    if args.token:
        _log("  token auth: ON (pass ?token= or X-Build-Token)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        _log("\nbye")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
