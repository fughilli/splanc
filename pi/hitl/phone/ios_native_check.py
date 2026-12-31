"""Are both parts of the iPhone app under test from the same source?

The iPhone lane brings the web part of the commit under test, but the native part
(Swift plugins, project settings) is built from the build server's own checkout on the
Mac. When that checkout is older, the test runs an app that nobody ships, and a failure
says nothing about the commit (#2465).

`native_part(web_dir)` describes what a native build takes from a checkout: a SHA-256 per
file, the versions of the Capacitor packages, and the plugins. The lane compares the
commit's description with the checkout's, which this file prints as JSON when run on the
Mac (`--build-server URL`; the server says where its checkout is). Files are compared
rather than commits: an older checkout with the same native files is fine.

Not covered: whether `ios-config/apply.sh` was run after it last changed (the generated
project isn't in the repository).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import urllib.request

# What a native build reads of a plugin. Its ios/Tests and BUILD.bazel don't reach the app.
_PLUGIN_FILES = ("Package.swift", "package.json")
_PLUGIN_SOURCES = os.path.join("ios", "Sources")
_CONFIG_FILES = ("capacitor.config.ts", "ios-config/apply.sh", "ios-config/AppIcon-1024.png")


def _sha256(path: str) -> str:
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def plugins(package: dict) -> dict[str, str]:
    """The app's own native plugins: package name -> directory name in native-plugins/."""
    prefix = "link:./native-plugins/"
    deps = package.get("dependencies", {})
    return {n: v[len(prefix) :] for n, v in deps.items() if v.startswith(prefix)}


def plugin_files(plugin_dir: str) -> dict[str, str]:
    """Path within the plugin -> SHA-256, for the files a native build reads."""
    files = {n: os.path.join(plugin_dir, n) for n in _PLUGIN_FILES}
    for d, _dirs, names in os.walk(os.path.join(plugin_dir, _PLUGIN_SOURCES)):
        for n in names:
            if n != ".DS_Store":
                p = os.path.join(d, n)
                files[os.path.relpath(p, plugin_dir)] = p
    return {rel: _sha256(p) for rel, p in files.items() if os.path.isfile(p)}


def native_part(resolve) -> dict[str, str]:
    """Everything compared, as name -> value. `resolve` maps a path below web/ to a real
    path, or None when it doesn't exist."""
    pkg_path = resolve("package.json")
    if not pkg_path:
        raise SystemExit("[ios-native] web/package.json not found")
    with open(pkg_path, encoding="utf-8") as f:
        package = json.load(f)
    out = {
        f"package {n}": v
        for section in ("dependencies", "devDependencies")
        for n, v in package.get(section, {}).items()
        if n.startswith("@capacitor") or v.startswith("link:./native-plugins/")
    }
    for d in plugins(package).values():
        path = resolve(f"native-plugins/{d}")
        for rel, sha in plugin_files(path).items() if path else ():
            out[f"web/native-plugins/{d}/{rel}"] = sha
    for rel in _CONFIG_FILES:
        path = resolve(rel)
        if path:
            out[f"web/{rel}"] = _sha256(path)
    return out


def checkout_report(workspace: str) -> dict:
    """The Mac's side: the checkout's commit, its native part, and plugins the package
    manager hasn't linked yet (the app would be built without them)."""
    web = os.path.join(workspace, "web")

    def resolve(rel: str) -> str | None:
        p = os.path.join(web, rel)
        return p if os.path.exists(p) else None

    with open(os.path.join(web, "package.json"), encoding="utf-8") as f:
        names = plugins(json.load(f))
    git = subprocess.run(
        ["git", "-c", f"safe.directory={workspace}", "-C", workspace, "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    return {
        "commit": git.stdout.strip() or "unknown",
        "native": native_part(resolve),
        "not_installed": sorted(n for n in names if not resolve(f"node_modules/{n}")),
    }


def workspace_of(build_server: str) -> str:
    with urllib.request.urlopen(build_server + "/", timeout=20) as r:
        m = re.search(r"^workspace : (/.+)$", r.read().decode("utf-8", "replace"), re.M)
    if not m:
        raise SystemExit("[ios-native] the build server doesn't say where its checkout is")
    return m.group(1).strip()


def differences(want: dict[str, str], have: dict[str, str]) -> list[str]:
    """What differs, one entry each: changed, or only in one of the two."""
    out = []
    for k in sorted(want.keys() | have.keys()):
        if k not in have:
            out.append(f"{k} (missing in the build machine's checkout)")
        elif k not in want:
            out.append(f"{k} (only in the build machine's checkout)")
        elif want[k] != have[k]:
            out.append(k)
    return out


def verdict(web_commit: str, want: dict[str, str], report: dict) -> str:
    """The message the lane stops with, or an empty string when both parts match."""
    diff = differences(want, report["native"])
    diff += [
        f"{n} (in the checkout, but not installed)"
        for n in report["not_installed"]
        if f"package {n}" in want and f"package {n}" in report["native"]
    ]
    if not diff:
        return ""
    shown = "\n".join(f"  {d}" for d in diff[:20])
    more = f"\n  and {len(diff) - 20} more" if len(diff) > 20 else ""
    return (
        "[ios-native] The iPhone app can't be built from one commit: the web part is "
        f"{web_commit}, the native part {report['commit']}.\n"
        f"Different:\n{shown}{more}\n"
        "This says nothing about the app. Update the build machine's checkout to the "
        "commit under test (and run its `install` task), then run this test again. See #2465."
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--build-server", default="http://127.0.0.1:8099")
    args = ap.parse_args(argv)
    print(json.dumps(checkout_report(workspace_of(args.build_server))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
