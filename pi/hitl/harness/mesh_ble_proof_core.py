"""mesh_ble_proof's pure logic (no hardware): the `[ble]` MESH INFO line, the beacon-tag
collision that forces a foreign BLE link, and the per-case checks."""

from __future__ import annotations

import re
import secrets

# splanc_mesh::ble_leg::PROVE_US: an unproven member link closes after this.
PROVE_S = 20.0

# A Bluetooth-only lamp's mesh time against its parent's side of the mesh (design T5).
CLOCK_MS = 5.0
CLOCK_MIN_BEACONS = 20

LINK_RX = re.compile(r"link=Some\(\((\w+), (\w+), (\d+), (-?\d+), (-?\d+), (\d+), (\d+)\)\)")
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


def clock_problem(agree: dict) -> str | None:
    """c's mesh time against a's, at the AP beacons both heard (Agreement.summary())."""
    n, c = agree.get("beacons") or 0, agree.get("c") or {}
    if n < CLOCK_MIN_BEACONS:
        return f"clock: only {n} common AP beacons (want {CLOCK_MIN_BEACONS}): not measured"
    if c.get("p95_abs_us", 1e9) > CLOCK_MS * 1000:
        return f"clock: c vs a p95 {c.get('p95_abs_us')} us (limit {CLOCK_MS:.0f} ms)"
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
