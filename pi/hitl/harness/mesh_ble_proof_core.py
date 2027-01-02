"""mesh_ble_proof's pure logic (no hardware): the `[ble]` MESH INFO line, the beacon-tag
collision that forces a foreign BLE link, and the per-case checks."""

from __future__ import annotations

import re
import secrets

# splanc_mesh::ble_leg::PROVE_US: an unproven member link closes after this.
PROVE_S = 20.0

LINK_RX = re.compile(r"link=Some\(\((\w+), (\w+), (\d+), (-?\d+), (-?\d+), (\d+), (\d+)\)\)")
LINK_LINE_RX = re.compile(
    r"\[mesh\] ble link (?:up: (?:central to|peripheral of) ((?:[0-9a-f]{2}:){5}[0-9a-f]{2})|down)"
)
BASE_MAC_RX = re.compile(r"^(?:BASE )?MAC: +((?:[0-9a-f]{2}:){5}[0-9a-f]{2})\s*$", re.M)
PEERS_RX = re.compile(r"\[mesh\] topic .*?\bpeers=(\d+)")


def mesh_tag(mesh_id: int) -> int:
    """The 16-bit tag a BLE beacon carries (splanc_mesh::discovery::mesh_tag)."""
    t = (mesh_id ^ (mesh_id >> 16)) & 0xFFFF
    return t or 1


def colliding_id(a: int, rand=secrets.randbits) -> int:
    """Another 31-bit mesh id whose beacon tag equals `a`'s."""
    tag = mesh_tag(a)
    while True:
        hi = rand(15)
        f = (hi << 16) | ((tag ^ hi) & 0xFFFF)
        if f != a and hi != (a >> 16) and mesh_tag(f) == tag:
            return f


def parse_ble(line: str) -> dict | None:
    """The `[ble] on=...` line (mesh_disc.rs report_ble) as a dict; `link` is None or a dict
    (role, why, node, rssi, up_ms, rx, tx); prove_ms=last/max splits in two. None if the
    line is not one."""
    i = line.find("[ble] on=")
    if i < 0:
        return None
    s = line[i:]
    out: dict = {"link": None}
    m = LINK_RX.search(s)
    if m:
        out["link"] = {
            "role": m.group(1),
            "why": m.group(2),
            "node": int(m.group(3)),
            "rssi": int(m.group(4)),
            "up_ms": int(m.group(5)),
            "rx": int(m.group(6)),
            "tx": int(m.group(7)),
        }
        s = LINK_RX.sub("link=L", s)
    for kv in s.split()[1:]:
        k, _, v = kv.partition("=")
        if k == "link":
            continue
        if k == "prove_ms":
            last, _, mx = v.partition("/")
            out["prove_ms"], out["prove_ms_max"] = int(last), int(mx)
            continue
        try:
            out[k] = int(v)
        except ValueError:
            out[k] = v
    return out


def ble_address(flash_log: str) -> str:
    """A C6's Bluetooth address as another lamp's link-up line names it: static random, from
    its Bluetooth MAC, which is the base MAC (esptool's, from the flash log) + 2."""
    m = BASE_MAC_RX.search(flash_log)
    if not m:
        raise ValueError("no base MAC in the flash log")
    n = int(m.group(1).replace(":", ""), 16) + 2
    b = bytearray(n.to_bytes(6, "big"))
    b[0] |= 0xC0
    return ":".join(f"{x:02x}" for x in b)


def link_spans(lines: list[tuple[float | None, str]]) -> list[dict]:
    """A lamp's Bluetooth links from its console, oldest first: {peer, up, down}, with the
    lines' rig-clock seconds (`down` None: still up). A down line without a link is an
    attempt that failed."""
    out: list[dict] = []
    for t, text in lines:
        m = LINK_LINE_RX.search(text)
        if not m or t is None:
            continue
        if out and out[-1]["down"] is None:  # a lamp has one link: a new one ends the last
            out[-1]["down"] = t
        if m.group(1):
            out.append({"peer": m.group(1), "up": t, "down": None})
    return out


def held_by_stranger(spans: list[dict], own: set[str]) -> bool:
    """Whether the lamp's link of now is with a board that is not part of the test. Boards on
    other rigs are in Bluetooth range (#1855)."""
    return bool(spans) and spans[-1]["down"] is None and spans[-1]["peer"] not in own


def own_durations(spans: list[dict], own: set[str]) -> list[float]:
    """How long each closed link with one of the test's own boards held."""
    return [
        round(x["down"] - x["up"], 1) for x in spans if x["peer"] in own and x["down"] is not None
    ]


def stranger_s(spans: list[dict], own: set[str], since: float, now: float) -> float:
    """How long since `since` boards that are not part of the test held the lamp's one
    connection."""
    return sum(
        max(0.0, (x["down"] or now) - max(since, x["up"])) for x in spans if x["peer"] not in own
    )


def own_foreign_closes(count: int, spans: list[dict], own: set[str]) -> int:
    """Of `count` links the lamp closed as foreign, those that must be with the test's own
    boards. A stranger's link may have been one of them, but only if it held for PROVE_S: a lamp
    closes none earlier (2 s for the console's clock, as in foreign_problems)."""
    strangers = sum(
        x["peer"] not in own and x["down"] is not None and x["down"] - x["up"] >= PROVE_S - 2
        for x in spans
    )
    return max(0, count - strangers)


def peers_of(lines: list[str]) -> int | None:
    """`mesh/peers` from a MESH TOPICS reply (its first topic line)."""
    for t in lines:
        m = PEERS_RX.search(t)
        if m:
            return int(m.group(1))
    return None


def foreign_problems(
    base_peers: dict, max_peers: dict, durations: list, closed: int, c_peers_max: int
) -> list[str]:
    """The foreign case: c (mesh F, A's tag) linked to members of A."""
    why = []
    if closed < 1:
        why.append("foreign: no link closed as foreign (was the link forced?)")
    over = {k: v for k, v in max_peers.items() if v > (base_peers.get(k) or 1)}
    if over:
        why.append(f"foreign: a member counted c: max peers {max_peers}, before {base_peers}")
    if c_peers_max:
        why.append(f"foreign: c counted a member of A (peers {c_peers_max})")
    for d in durations:
        if not (PROVE_S - 2 <= d["s"] <= PROVE_S + 6):
            why.append(f"foreign: link held {d['s']} s on {d['dut']} (want ~{PROVE_S:.0f} s)")
    return why


def member_link_problem(before: dict, after: dict) -> str | None:
    """a and b, both on Wi-Fi, never ask each other for a Bluetooth link: `connects` of their
    [ble] lines before they were keyed and once they formed."""
    made = {k: after[k].get("connects", 0) - before[k].get("connects", 0) for k in after}
    if any(made.values()):
        return f"bench: a member on Wi-Fi asked for a Bluetooth parent as it joined: {made}"
    return None


def genuine_peers_problem(peers: dict, parent: str) -> str | None:
    """The genuine case's counts: the parent counts its other member and c, the other
    member only the parent, c only its parent."""
    other = "b" if parent == "a" else "a"
    if peers.get(parent) != 2 or peers.get(other) != 1 or peers.get("c") != 1:
        return f"genuine: peers {peers} (want {parent} 2, {other} 1, c 1)"
    return None


def prove_problem(prove_ms: list[int]) -> str | None:
    """Every genuine link proved, each inside half of PROVE_US (the margin a weak link
    needs)."""
    if not prove_ms:
        return "genuine: no link proved"
    slow = [x for x in prove_ms if not 0 < x < PROVE_S * 1000 / 2]
    if slow:
        return f"genuine: links proved in {sorted(slow)} ms (want 0 < x < {PROVE_S * 500:.0f})"
    return None
