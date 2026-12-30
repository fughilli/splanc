#!/usr/bin/env python3
"""The release gate's build check for a loader the app writes (#1989, docs/design/ota.md).

Before a loader may be offered for the app to write, it must be built like the app that
proved this board starts, apart from what the loader needs on purpose. Three checks:

1. Image header: bytes 0..23 (flash mode/size/frequency, chip id, revision limits, ...)
   except the segment count (1) and the entry address (4..7), and the IDF version in the
   app description, equal those of the app from the same build and of the 1.19.5 loader
   and app (the field's proven pair).
2. Link options, the SDK's flags files (linker scripts) included: only an allowlist may
   differ from the app's link.
3. The SDK configuration: sha256 of sdkconfig and the compiled sdkconfig.h are pinned.

Exit 0 when all hold; each failure is printed.
"""
import argparse
import hashlib
import json
import sys
import tarfile

ALLOWED_LINK_DIFF = {
    "-Wl,--wrap=esp_perip_clk_init",  # the start counter, before the heap
    "-Wl,--wrap=app_main",  # start_guard.cpp
    "-Wl,-u,g_marker",  # the marker: nothing refers to it
}
# --allow-multiple-definition: the loader overrides some Arduino symbols, the app doesn't.
ALLOWED_LINK_DIFF_LOADER_ONLY = {"-Wl,--allow-multiple-definition"}
# What only the app has: functions it wraps for itself, each by name, so a new one is looked at.
# The loader must not get the two panic wraps: they write the app's panic note into memory kept
# over a restart, so a panic of the loader would be blamed on the app. The two flash wraps only
# time the app's saves (fs_flash_time.cpp), and the littlefs ones let it go on after a write that
# a full storage refused (lfs_cache_guard.cpp); the loader does without both.
ALLOWED_LINK_DIFF_APP_ONLY = {
    "-Wl,--wrap=esp_netif_create_default_wifi_ap",
    "-Wl,--wrap=esp_partition_erase_range",
    "-Wl,--wrap=esp_partition_write",
    "-Wl,--wrap=esp_wifi_set_config",
    "-Wl,--wrap=esp_wifi_set_mode",
    "-Wl,--wrap=lfs_file_close",
    "-Wl,--wrap=lfs_file_opencfg",
    "-Wl,--wrap=lfs_file_seek",
    "-Wl,--wrap=lfs_file_sync",
    "-Wl,--wrap=lfs_file_truncate",
    "-Wl,--wrap=lfs_file_write",
    "-Wl,--wrap=lfs_mkdir",
    "-Wl,--wrap=lfs_remove",
    "-Wl,--wrap=lfs_rename",
    "-Wl,--wrap=lfs_setattr",
    "-Wl,--wrap=panicHandler",
    "-Wl,--wrap=xTaskCreatePinnedToCore",
    "-Wl,--wrap=xt_unhandled_exception",
}
# "Keep this symbol" (the mesh's entry points): changes nothing in a program without it.
APP_ONLY_KEEP = "-Wl,-u,"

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
    """The linker options of one link, from `bazel aquery --output=jsonproto
    --include_param_files 'mnemonic(CppLink, <the cc_binary>)'`, or from a plain list."""
    with open(path) as f:
        text = f.read()
    args = text.split()
    if text.lstrip().startswith("{"):
        links = [a for a in json.loads(text).get("actions", []) if a.get("mnemonic") == "CppLink"]
        if len(links) != 1:
            raise ValueError(f"{path}: {len(links)} link actions, expected one")
        args = list(links[0].get("arguments", []))
        for p in links[0].get("paramFiles", []):
            args += p.get("arguments", [])
    # "@external/…": the SDK's own flags files, the linker scripts among them. (The link's
    # own parameter file is "@bazel-out/…"; its content is in paramFiles.)
    found = {a for a in args if a.startswith(("-Wl,", "@external/")) or a in ("-u",)}
    if not found:
        raise ValueError(f"{path}: no linker options, so nothing to compare")
    return found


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
    missing = {a for a in aa - la - ALLOWED_LINK_DIFF_APP_ONLY if not a.startswith(APP_ONLY_KEEP)}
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
