#!/usr/bin/env python3
"""The release gate's build check for a loader the app writes (#1989, docs/design/ota.md).

Before a loader may be offered for the app to write, it must be built like the app that
proved this board starts, apart from what the loader needs on purpose. Three checks:

1. Image header: bytes 0..23 (flash mode/size/frequency, chip id, revision limits, ...)
   except the segment count (1) and the entry address (4..7), and the IDF version in the
   app description, equal those of the app from the same build and of the 1.19.5 loader
   and app (the field's proven pair).
2. Link options: only an allowlist may differ from the app's link.
3. The SDK configuration: sha256 of sdkconfig and the compiled sdkconfig.h are pinned.

Exit 0 when all hold; each failure is printed.
"""
import argparse
import hashlib
import sys
import tarfile

ALLOWED_LINK_DIFF = {
    "-Wl,--wrap=esp_perip_clk_init",  # the start counter, before the heap
    "-Wl,--wrap=app_main",  # start_guard.cpp
    "-Wl,-u,g_marker",  # the marker: nothing refers to it
}
# --allow-multiple-definition: the loader overrides some Arduino symbols, the app doesn't.
ALLOWED_LINK_DIFF_LOADER_ONLY = {"-Wl,--allow-multiple-definition"}

PINNED = {
    "sdkconfig": "293fc44b74520566ccddf7e367329dd50a7d1710ff40b93a5cd4dd0a1e16f6bd",
    "sdkconfig.h:qio_qspi": "4823ee2f037efafa0084136560ef18b4bff32223d439534b5aa57c4a0560b966",
    "sdkconfig.h:dio_qspi": "b9ae1765512c657ec27cc4dd59de391776a081744ef888029b59884b9bf1b749",
}

HEADER_SKIP = {1, 4, 5, 6, 7}
DESC_OFF = 24 + 8  # image header, first segment header
IDF_VER = slice(DESC_OFF + 0x70, DESC_OFF + 0x90)  # esp_app_desc_t.idf_ver[32]


def header_key(img: bytes):
    if len(img) < IDF_VER.stop or img[0] != 0xE9:
        raise ValueError("not an ESP image")
    head = bytes(b for i, b in enumerate(img[:24]) if i not in HEADER_SKIP)
    return head, img[IDF_VER].split(b"\0")[0]


def read_image(spec: str) -> bytes:
    """A path, or tar.path@member for an image inside a release bundle."""
    if "@" in spec:
        tar, member = spec.split("@", 1)
        with tarfile.open(tar) as t:
            f = t.extractfile(member)
            if f is None:
                raise ValueError(f"{member} not in {tar}")
            return f.read()
    with open(spec, "rb") as f:
        return f.read()


def link_args(path: str):
    with open(path) as f:
        return {a for a in f.read().split() if a.startswith("-Wl,") or a in ("-u",)}


def sha(path: str) -> str:
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--loader", required=True, help="the new loader image (.bin)")
    ap.add_argument("--app", required=True, help="the app image from the same build")
    ap.add_argument(
        "--ref",
        action="append",
        default=[],
        help="proven images (1.19.5 loader and app), path or bundle.tar@member",
    )
    ap.add_argument("--loader-link", required=True, help="the loader's link arguments (aquery)")
    ap.add_argument("--app-link", required=True, help="the app's link arguments (aquery)")
    ap.add_argument("--sdkconfig", required=True)
    ap.add_argument("--sdkconfig-h", action="append", default=[], metavar="VARIANT=PATH")
    a = ap.parse_args(argv)

    bad = []
    want = header_key(read_image(a.app))
    for name, spec in [("loader", a.loader)] + [(f"ref {r}", r) for r in a.ref]:
        got = header_key(read_image(spec))
        if got[0] != want[0]:
            bad.append(f"header: {name} {got[0].hex()} != app {want[0].hex()}")
        if got[1] != want[1]:
            bad.append(f"idf version: {name} {got[1]!r} != app {want[1]!r}")

    la, aa = link_args(a.loader_link), link_args(a.app_link)
    extra = la - aa - ALLOWED_LINK_DIFF - ALLOWED_LINK_DIFF_LOADER_ONLY
    missing = aa - la
    if extra:
        bad.append(f"link: loader only, not allowed: {sorted(extra)}")
    if missing:
        bad.append(f"link: app only: {sorted(missing)}")

    if sha(a.sdkconfig) != PINNED["sdkconfig"]:
        bad.append(f"sdkconfig: {sha(a.sdkconfig)} != pinned")
    for spec in a.sdkconfig_h:
        var, path = spec.split("=", 1)
        pin = PINNED.get(f"sdkconfig.h:{var}")
        if pin is None or sha(path) != pin:
            bad.append(f"sdkconfig.h {var}: {sha(path)} != pinned {pin}")

    for b in bad:
        print("FAIL", b)
    if not bad:
        print("OK: header, link options and SDK configuration match the proven build")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
