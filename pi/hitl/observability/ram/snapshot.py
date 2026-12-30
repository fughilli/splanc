#!/usr/bin/env python3
"""One commit's static memory attribution for every shipping firmware image.

For each target: find its ELF (the firmware_binary's `elf` output group) and the inputs of
its link action (`bazel aquery`), index the inputs' symbols and attribute the image
(elfattr.py). Run it after building the targets, with the same Bazel flags, from the
workspace root:

  python3 pi/hitl/observability/ram/snapshot.py --target esp32c6_netstack --out ram/ \\
      -- -c opt --disk_cache=...

Writes <out>/<target>.json. Without `--` flags it uses `-c opt` (plus the target's own
flags, e.g. the P4's tracker module). `--elf X --inputs list.txt` skips Bazel entirely
(backfills, tests).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import elfattr  # noqa: E402

# The images release.yaml / test.yaml ship or gate. `budget`: the C6 player's boot-heap
# budget (1024+1024 LEDs, //firmware/player_app:boot_heap_budget_test) applies.
TARGETS = {
    "esp32c6_netstack": {
        "label": "//firmware/player_app:esp32c6_netstack",
        "chip": "esp32c6",
        "title": "ESP32-C6 player (netstack)",
        "budget": True,
        # The image size gate's check (tools/image_size/image_size_budget.json): its slot in
        # the repo's partition table, and the margin it must keep there.
        "image_line": (
            "firmware/loader/partitions_ota.csv",
            "app",
            "C6 update: image into the smallest OTA slot",
        ),
    },
    "esp32p4_player_c6": {
        "label": "//firmware/player_app:esp32p4_player_c6",
        "chip": "esp32p4",
        "title": "ESP32-P4 player (as released: tracker module)",
        "flags": ["--//firmware/p4:tracker"],
        "image_line": (
            "firmware/p4/partitions_p4_ota.csv",
            "app0,app1",
            "P4 update: image into the smallest OTA slot",
        ),
    },
    "esp32c6_frontend": {
        "label": "//firmware/player_app:esp32c6_frontend",
        "chip": "esp32c6",
        "title": "P4 board's C6 front end (relay)",
        "image_line": (
            "firmware/p4/c6flash/partitions_c6_frontend.csv",
            "app0",
            "C6 front end carried by the P4: into the C6's app0",
        ),
    },
    "esp32c3_netstack": {
        "label": "//firmware/player_app:esp32c3_netstack",
        "chip": "esp32c3",
        "title": "ESP32-C3 player (build-only)",
    },
}

# The boot-heap calibration of PR #1186 (boot_heap_budget.json), used until that file is
# in the tree: an image's measured boot heap and its _heap_start / LP static end.
FALLBACK_CALIBRATION = {
    "heap_start": "0x40853880",
    "rtc_static_end": "0x50000024",
    "boot_heap": 152416,
}
LED_BUFFERS_1024x2 = 63800


def bazel(args, cwd):
    res = subprocess.run(["bazel"] + args, cwd=cwd, capture_output=True, text=True)
    if res.returncode != 0:
        sys.stderr.write(res.stderr[-4000:])
        raise SystemExit(f"bazel {' '.join(args[:2])} failed ({res.returncode})")
    return res.stdout


def startup_and_cmd(flags):
    """Split `--output_base=...` style startup options from command flags."""
    startup = [
        f for f in flags if f.startswith("--output_base") or f.startswith("--output_user_root")
    ]
    return startup, [f for f in flags if f not in startup]


def find_elf(label, flags, cwd):
    startup, cmd = startup_and_cmd(flags)
    out = bazel(startup + ["cquery", label, "--output=files", "--output_groups=elf"] + cmd, cwd)
    files = [ln.strip() for ln in out.splitlines() if ln.strip().endswith(".elf") or ln.strip()]
    elfs = [f for f in files if f.endswith(".elf")] or files
    if not elfs:
        raise SystemExit(f"no elf output for {label}")
    return os.path.join(cwd, elfs[0])


def link_inputs(label, flags, cwd):
    """The archives/objects/rlibs the image's CppLink action reads."""
    startup, cmd = startup_and_cmd(flags)
    out = bazel(
        startup
        + [
            "aquery",
            f'mnemonic("CppLink", deps({label}, 2))',
            "--output=jsonproto",
            "--include_commandline=false",
        ]
        + cmd,
        cwd,
    )
    q = json.loads(out or "{}")
    frags = {f["id"]: f for f in q.get("pathFragments", [])}

    def path(fid):
        parts = []
        while fid:
            f = frags[fid]
            parts.append(f["label"])
            fid = f.get("parentId")
        return "/".join(reversed(parts))

    arts = {a["id"]: path(a["pathFragmentId"]) for a in q.get("artifacts", [])}
    depsets = {d["id"]: d for d in q.get("depSetOfFiles", [])}

    def expand(ids, acc, seen):
        for i in ids:
            if i in seen:
                continue
            seen.add(i)
            d = depsets[i]
            acc.extend(arts[a] for a in d.get("directArtifactIds", []))
            expand(d.get("transitiveDepSetIds", []), acc, seen)

    best = []
    for a in q.get("actions", []):
        outs = [arts[o] for o in a.get("outputIds", [])]
        acc = []
        expand(a.get("inputDepSetIds", []), acc, set())
        # The firmware link has by far the most inputs (host tools link a handful).
        if len(acc) > len(best) and not any(o.endswith((".so", ".dylib")) for o in outs):
            best = acc
    return [p for p in best if p.endswith((".a", ".o", ".lo", ".rlib"))]


def find_image(label, flags, cwd):
    """The flashed image (the target's default .bin output), or None."""
    startup, cmd = startup_and_cmd(flags)
    out = bazel(startup + ["cquery", label, "--output=files"] + cmd, cwd)
    bins = [ln.strip() for ln in out.splitlines() if ln.strip().endswith(".bin")]
    return os.path.join(cwd, bins[0]) if bins else None


def image_info(target, image, cwd):
    """{bytes, slot, line, warn_line}: the app image's size, the slot it is installed into
    (the smallest of the named slots in the repo's partition table), the most the image size
    gate lets it be there (the slot less its margin in tools/image_size/image_size_budget.json)
    and the size above which the gate warns (the slot less its warn level)."""
    if not image or not os.path.exists(image):
        return None
    info = {"bytes": os.path.getsize(image), "slot": None, "line": None, "warn_line": None}
    spec = TARGETS[target].get("image_line")
    if spec:
        csv, slots, check = spec
        sys.path.insert(0, os.path.join(cwd, "tools"))
        import image_slot_check  # noqa: E402

        with open(os.path.join(cwd, csv), encoding="utf-8") as f:
            sizes = image_slot_check.slot_sizes(f.read())
        with open(
            os.path.join(cwd, "tools/image_size/image_size_budget.json"), encoding="utf-8"
        ) as f:
            entry = json.load(f)["checks"][check]
        names = slots.split(",")
        if all(n in sizes for n in names):
            info["slot"] = min(sizes[n] for n in names)
            info["line"] = info["slot"] - entry["margin"]
            info["warn_line"] = info["slot"] - entry.get("warn", entry["margin"])
    return info


def execroot(flags, cwd):
    startup, cmd = startup_and_cmd(flags)
    return bazel(startup + ["info", "execution_root"] + cmd, cwd).strip()


def build_index(paths, root):
    """Index the inputs' symbols. The toolchain's runtime libraries come in every multilib
    variant; their names are the same in all, so one copy of each is enough."""
    idx = elfattr.LinkIndex()
    seen_toolchain = set()
    for p in paths:
        if "/riscv32-esp-elf/lib/" in p:
            base = p.rsplit("/", 1)[-1]
            if base in seen_toolchain:
                continue
            seen_toolchain.add(base)
        full = p if os.path.isabs(p) else os.path.join(root, p)
        try:
            with open(full, "rb") as f:
                idx.add_path(p, f.read())
        except OSError:
            continue
    return idx


def git(cwd, *args):
    return subprocess.run(
        ["git"] + list(args), cwd=cwd, capture_output=True, text=True
    ).stdout.strip()


def commit_meta(cwd, sha=None):
    sha = sha or git(cwd, "rev-parse", "HEAD")
    fmt = git(cwd, "show", "-s", "--format=%H%x00%cI%x00%s", sha)
    full, when, subject = (fmt.split("\0") + ["", "", ""])[:3]
    m = re.search(r"\(#(\d+)\)\s*$", subject)
    return {
        "sha": full,
        "short": full[:9],
        "time": (
            dt.datetime.fromisoformat(when)
            .astimezone(dt.timezone.utc)
            .strftime("%Y-%m-%dT%H:%M:%SZ")
            if when
            else ""
        ),
        "subject": subject,
        "pr": int(m.group(1)) if m else None,
    }


def main_cpp_const(src, name):
    m = re.search(r"static const uint32_t %s = ([0-9 *]+);" % name, src)
    return eval(m.group(1), {"__builtins__": {}}) if m else None  # "62 * 1024"


def boot_heap_budget(attr, cwd):
    """The 1024+1024 boot-heap prediction of boot_heap_budget_test, from this ELF."""
    manifest = os.path.join(cwd, "firmware/player_app/boot_heap_budget.json")
    cal, led = FALLBACK_CALIBRATION, LED_BUFFERS_1024x2
    if os.path.exists(manifest):
        with open(manifest) as f:
            m = json.load(f)
        cal, led = m["calibration"], m.get("led_buffers_bytes", led)
    hs = attr["abs"].get("_heap_start")
    rtc = [
        v for k, v in attr["abs"].items() if k.startswith("_rtc_") and 0x50000000 <= v < 0x50004000
    ]
    if hs is None or not rtc:
        return None
    predicted = (
        cal["boot_heap"]
        - (hs - int(cal["heap_start"], 16))
        - (max(rtc) - int(cal["rtc_static_end"], 16))
    )
    try:
        with open(os.path.join(cwd, "firmware/player_app/main.cpp")) as f:
            src = f.read()
    except OSError:
        src = ""
    reserve = main_cpp_const(src, "kRuntimeHeapReserve") or 63488
    floor = main_cpp_const(src, "kHeapFloor") or 24576
    need = led + reserve + floor
    return {
        "predicted_boot_heap": predicted,
        "need_1024x2": need,
        "headroom": predicted - need,
        "led_buffers": led,
        "runtime_reserve": reserve,
        "heap_floor": floor,
        "calibrated": os.path.exists(manifest),
    }


def snapshot(target, *, cwd, flags=None, elf=None, inputs=None, sha=None, image=None):
    cfg = TARGETS[target]
    flags = list(flags if flags is not None else ["-c", "opt"]) + cfg.get("flags", [])
    if elf is None:
        elf = find_elf(cfg["label"], flags, cwd)
        if image is None:
            image = find_image(cfg["label"], flags, cwd)
    root = cwd
    if inputs is None:
        inputs = link_inputs(cfg["label"], flags, cwd)
        root = execroot(flags, cwd)
        missing = [p for p in inputs if not os.path.exists(os.path.join(root, p))]
        if missing:
            # With a disk/remote cache Bazel 7 only downloads top-level outputs: archives the
            # link took from the cache are not on disk. Fetch them (no rebuild: cache hits).
            print(
                f"{target}: {len(missing)} link inputs not on disk; fetching them", file=sys.stderr
            )
            startup, cmd = startup_and_cmd(flags)
            bazel(startup + ["build", "--remote_download_outputs=all", cfg["label"]] + cmd, cwd)
            missing = [p for p in inputs if not os.path.exists(os.path.join(root, p))]
            if missing:
                print(
                    f"{target}: still missing {len(missing)}, e.g. {missing[:3]}", file=sys.stderr
                )
    idx = build_index(inputs, root)
    with open(elf, "rb") as f:
        attr = elfattr.attribute(f.read(), cfg["chip"], idx)
    snap = {
        "schema": 1,
        "target": target,
        "title": cfg["title"],
        "label": cfg["label"],
        "commit": commit_meta(cwd, sha),
    }
    snap.update(attr)
    snap["budget"] = boot_heap_budget(attr, cwd) if cfg.get("budget") else None
    snap["image"] = image_info(target, image, cwd)
    snap.pop("abs", None)
    return snap


def main(argv=None):
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--target", action="append", choices=sorted(TARGETS), required=True)
    ap.add_argument("--out", required=True, help="directory for <target>.json")
    ap.add_argument("--workspace", default=os.getcwd())
    ap.add_argument("--elf", help="the ELF (skips the bazel cquery; one --target only)")
    ap.add_argument("--inputs", help="file listing link inputs, one per line (skips aquery)")
    ap.add_argument("--sha", help="commit to stamp (default HEAD)")
    ap.add_argument("--image", help="the flashed .bin (with --elf; default: found by cquery)")
    ap.add_argument("bazel_flags", nargs="*", help="after --: the build's bazel flags")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    for t in a.target:
        inputs = None
        if a.inputs:
            with open(a.inputs) as f:
                inputs = [ln.strip() for ln in f if ln.strip()]
        snap = snapshot(
            t,
            cwd=a.workspace,
            flags=a.bazel_flags or None,
            elf=a.elf,
            inputs=inputs,
            sha=a.sha,
            image=a.image,
        )
        path = os.path.join(a.out, f"{t}.json")
        with open(path, "w") as f:
            json.dump(snap, f, separators=(",", ":"))
        cov = snap["coverage"]
        tot = cov["matched_bytes"] + cov["guessed_bytes"]
        print(
            f"{t}: static RAM {snap['static_ram']} B "
            + " ".join(f"{r}={snap['regions'][r]}" for r in elfattr.REGIONS if snap["regions"][r])
            + f"; {cov['link_inputs']} link inputs, "
            + f"{100 * cov['matched_bytes'] / max(tot, 1):.1f}% of symbol bytes matched"
            + (
                f"; boot heap {snap['budget']['predicted_boot_heap']} (headroom {snap['budget']['headroom']:+d})"
                if snap.get("budget")
                else ""
            )
            + (
                f"; image {snap['image']['bytes']} B"
                + (
                    f" ({snap['image']['line'] - snap['image']['bytes']:+d} to the size gate's line)"
                    if snap["image"]["line"]
                    else ""
                )
                if snap.get("image")
                else ""
            )
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
