#!/usr/bin/env python3
"""Regenerate the LED-groups conformance cases (docs/design/led-groups.md §10.1).

    python3 shared/testdata/ledgroups/gen.py

An independent reference implementation of the §1 semantics and of the `LedGroups`
protobuf encoding, in plain Python (no protobuf runtime). It writes one JSON file
per case. Each case is read by:
  - web/tests/ledGroups.test.ts        (TS: semantics, encoding, groups_hash),
  - firmware/store/tests/groups.rs     (the device validator + groups_hash),
  - fx_compiler/tests/groups.rs        (the Rust reference, PR-2).

Case format:
  {
    "name": str, "led_count": int,
    "groups": {"map_id": str, "groups": [{"path", "ranges": [start, count, ...], "color"}]},
    "encoded": base64 of the encoded LedGroups (the exact bytes a host sends),
    "groups_hash": FNV-1a 32 of "encoded",
    "queries": [{"fn", "path", "values": [one encoded value per LED id]}]
  }
Encoded values: in_group 0/1, group_index / group_count ints, group_t and
group_child_t the 0..65535 integer q (the float is q / 65535).

invalid.json lists documents the device refuses (device_error) and the issue codes
validateGroups reports for them (ts_codes).
"""

import base64
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
MAP_ID = "m-ledgroups"


# --- §1 semantics ---------------------------------------------------------------


def _under(path, p):
    return path == p or path.startswith(p + ".")


def exists(doc, p):
    return any(_under(g["path"], p) for g in doc["groups"])


def ids(ranges):
    out = set()
    for i in range(0, len(ranges), 2):
        out.update(range(ranges[i], ranges[i] + ranges[i + 1]))
    return out


def members(doc, p):
    m = set()
    for g in doc["groups"]:
        if _under(g["path"], p):
            m |= ids(g["ranges"])
    return m


def children(doc, p):
    out = []
    depth = p.count(".") + 1
    for g in doc["groups"]:
        if g["path"].startswith(p + "."):
            c = ".".join(g["path"].split(".")[: depth + 1])
            if c not in out:
                out.append(c)
    return out


def q_of(rank, n):
    if n == 1:
        return 0
    return (rank * 65535 + (n - 1) // 2) // (n - 1)


def query(doc, fn, p, led_count):
    if not exists(doc, p):
        default = {
            "in_group": 0,
            "group_index": -1,
            "group_count": 0,
            "group_t": 0,
            "group_child_t": 0,
        }[fn]
        return [default] * led_count
    if fn == "group_count":
        return [len(children(doc, p))] * led_count
    m = members(doc, p)
    if fn == "in_group":
        return [1 if i in m else 0 for i in range(led_count)]
    if fn == "group_t":
        srt = sorted(m)
        rank = {v: k for k, v in enumerate(srt)}
        return [q_of(rank[i], len(srt)) if i in m else 0 for i in range(led_count)]
    kids = children(doc, p)
    kid_members = [members(doc, c) for c in kids]
    idx = []
    for i in range(led_count):
        k = next((k for k, km in enumerate(kid_members) if i in km), -1)
        idx.append(k)
    if fn == "group_index":
        return idx
    assert fn == "group_child_t"
    kid_t = [query(doc, "group_t", c, led_count) for c in kids]
    return [kid_t[k][i] if k >= 0 else 0 for i, k in enumerate(idx)]


# --- protobuf encoding (LedGroups / LedGroup, field order = field number) --------


def varint(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def ld(field, payload):
    return varint((field << 3) | 2) + varint(len(payload)) + payload


def encode(doc):
    out = bytearray()
    if doc["map_id"]:
        out += ld(1, doc["map_id"].encode())
    for g in doc["groups"]:
        body = bytearray()
        if g["path"]:
            body += ld(1, g["path"].encode())
        if g["ranges"]:
            body += ld(2, b"".join(varint(v) for v in g["ranges"]))
        if g.get("color", 0):
            body += varint(3 << 3) + varint(g["color"])
        out += ld(2, bytes(body))
    return bytes(out)


def fnv1a32(b):
    h = 0x811C9DC5
    for x in b:
        h ^= x
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


# --- cases ----------------------------------------------------------------------


def grp(path, *ranges, color=0):
    return {"path": path, "ranges": list(ranges), "color": color}


def radiolarian():
    gs = [grp(f"core.face{k + 1}", 30 * k, 30) for k in range(6)]
    gs += [grp(f"tips.tip{k + 1}", 180 + 10 * k, 10) for k in range(12)]
    return gs


ALL_FNS = ["in_group", "group_index", "group_count", "group_t", "group_child_t"]


def case(name, led_count, groups, paths, fns=ALL_FNS):
    doc = {"map_id": MAP_ID, "groups": groups}
    enc = encode(doc)
    assert len(enc) <= 4096, (name, len(enc))
    return {
        "name": name,
        "led_count": led_count,
        "groups": doc,
        "encoded": base64.b64encode(enc).decode(),
        "groups_hash": fnv1a32(enc),
        "queries": [
            {"fn": f, "path": p, "values": query(doc, f, p, led_count)} for p in paths for f in fns
        ],
    }


def cases():
    out = []
    out.append(
        case(
            "radiolarian",
            300,
            radiolarian(),
            ["tips", "core", "tips.tip1", "tips.tip3", "core.face6"],
        )
    )
    out.append(
        case(
            "overlap",
            300,
            radiolarian() + [grp("tips.glow", 185, 10, color=0xFF8800)],
            ["tips", "tips.glow", "tips.tip1"],
        )
    )
    out.append(
        case(
            "implicit_parents",
            64,
            [grp("a.b.c", 0, 8), grp("a.d", 20, 4, 30, 2), grp("x.y", 40, 10)],
            ["a", "a.b", "a.b.c", "a.d", "x"],
        )
    )
    out.append(
        case(
            "empty_group",
            32,
            [grp("empty"), grp("p.none"), grp("p.some", 4, 4)],
            ["empty", "p", "p.none", "p.some"],
        )
    )
    out.append(
        case(
            "missing_path",
            40,
            [grp("here", 0, 10, color=0x00FF00)],
            ["nope", "here.nope", "her", "here"],
        )
    )
    out.append(
        case(
            "single_led",
            16,
            [grp("one", 7, 1), grp("pair.only", 3, 1)],
            ["one", "pair", "pair.only"],
        )
    )
    # 2048 LEDs, fragmented across wiring order: frag.a = ids = 0 mod 6, frag.b = ids =
    # 3 mod 6 (one range per LED), plus a direct-only parent member run.
    a = [v for i in range(0, 2048, 6) for v in (i, 1)]
    b = [v for i in range(3, 2048, 6) for v in (i, 1)]
    out.append(
        case(
            "fragmented_2048",
            2048,
            [grp("frag.a", *a), grp("frag.b", *b), grp("frag", 2040, 8)],
            ["frag", "frag.a", "frag.b"],
        )
    )
    # Four deep, with direct members at every level and the deepest group listed
    # first (children appear in first-appearance order, not by name).
    out.append(
        case(
            "deep4",
            100,
            [
                grp("a.b.c.d", 10, 5),
                grp("a", 0, 2),
                grp("a.b", 20, 3),
                grp("a.b.c", 30, 4),
                grp("a.b.c.e", 40, 6),
                grp("a.z", 50, 2),
            ],
            ["a", "a.b", "a.b.c", "a.b.c.d", "a.z"],
        )
    )
    return out


def invalid():
    def bad(name, groups, device_error, ts_codes, led_count=64, map_id=MAP_ID):
        doc = {"map_id": map_id, "groups": groups}
        enc = encode(doc)
        return {
            "name": name,
            "led_count": led_count,
            "device_map_id": MAP_ID,
            "groups": doc,
            "encoded": base64.b64encode(enc).decode(),
            "device_error": device_error,
            "ts_codes": ts_codes,
        }

    many = [grp(f"g{i}", i % 64, 1) for i in range(129)]
    # 120 groups of 12 single-LED ranges with 2-byte starts: about 4.6 KB encoded.
    big = [
        grp(f"g{i}", *[v for k in range(12) for v in (200 + 10 * k + (i % 10), 1)])
        for i in range(120)
    ]
    return [
        bad("uppercase", [grp("Tips", 0, 4)], "bad_groups", ["bad_path"]),
        bad("depth5", [grp("a.b.c.d.e", 0, 4)], "bad_groups", ["bad_path"]),
        bad("empty_segment", [grp("a..b", 0, 4)], "bad_groups", ["bad_path"]),
        bad("segment_25", [grp("a" * 25, 0, 4)], "bad_groups", ["bad_path"]),
        bad(
            "path_64",
            [grp(".".join(["abcdefghijklmnop"] * 4)[:64].rstrip("."), 0, 4)],
            "bad_groups",
            ["bad_path"],
        ),
        bad("empty_path", [grp("", 0, 4)], "bad_groups", ["bad_path"]),
        bad("duplicate", [grp("a", 0, 4), grp("a", 8, 4)], "bad_groups", ["duplicate"]),
        bad("out_of_range", [grp("a", 60, 5)], "bad_groups", ["out_of_range"]),
        bad("zero_count", [grp("a", 5, 0)], "bad_groups", ["empty_range"]),
        bad("odd_ranges", [grp("a", 5, 2, 9)], "bad_groups", ["empty_range"]),
        bad("too_many", many, "bad_groups", ["too_many"]),
        bad("too_large", big, "groups_too_large", ["too_large"], led_count=2048),
        bad("map_mismatch", [grp("a", 0, 4)], "map_mismatch", [], map_id="m-other"),
    ]


def main():
    for c in cases():
        with open(os.path.join(HERE, c["name"] + ".json"), "w") as f:
            json.dump(c, f, separators=(",", ":"))
            f.write("\n")
    inv = invalid()
    # The 64-byte path really is over the limit.
    assert len(inv[4]["groups"]["groups"][0]["path"]) == 64, inv[4]["groups"]["groups"][0]["path"]
    assert len(base64.b64decode(inv[11]["encoded"])) > 4096
    with open(os.path.join(HERE, "invalid.json"), "w") as f:
        json.dump(inv, f, separators=(",", ":"))
        f.write("\n")


if __name__ == "__main__":
    main()
