"""A stand-in for ``splanc-agent bridge``: writes status.json, answers control.sock.

For tests and for trying the screens without a relay::

    python3 -m splanc_display.fake_bridge --dir /tmp/fb --cycle 6
    SPLANC_BRIDGE_STATUS=/tmp/fb/status.json SPLANC_BRIDGE_CONTROL=/tmp/fb/control.sock \\
        python3 -m splanc_display.main --hdmi png:/tmp/fb/hdmi.png --oled png:/tmp/fb/oled.png

It follows the same contract as the real bridge: atomic writes (tmp + rename),
newline-delimited JSON commands, ``{"ok": true, ...}`` replies.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import socket
import string
import threading
import time

SAMPLE_PLAYERS = [
    {
        "name": "Living room arch",
        "host": "splanc-arch.local",
        "ok": True,
        "id": "02:00:5E:10:00:A1",
        "fw": "1.8.2",
        "room": "Living room",
        "session": "live",
        "leds": 300,
        "leds_src": "configured",
        "effect": "aurora-drift",
        "perf": {
            "fps": 42,
            "budget_used": 0.63,
            "overruns": 0,
            "lagging": False,
            "heap_free": 55500,
            "at": 0,
        },
    },
    {
        "name": "Porch lights",
        "host": "splanc-porch.local",
        "ok": True,
        "id": "02:00:5E:10:00:A2",
        "fw": "1.8.2",
        "session": "none",
        "leds": 120,
        "leds_src": "map",
    },
    {
        "name": "Tree wrap",
        "host": "192.168.1.57",
        "ok": False,
        "id": "02:00:5E:10:00:A3",
        "fw": "1.7.0",
        "session": "none",
        "error": "no reply to two heartbeat pings after 31 s of silence",
    },
]

# Relative times in the samples (seconds before ``now``).
_SEEN_AGO = {"Living room arch": 2, "Porch lights": 12, "Tree wrap": 340}

# Paired clients (relay grants): (id, label, kind, added s ago, last used s ago | None, live).
SAMPLE_CLIENTS = [
    ("Qm3xT9vKa2LpRw8e", "Claude", "connector", 12 * 86400, 300, True),
    ("Hn7cY2bWq5ZsJd1u", "Kevin's iPhone", "app", 3 * 86400, 40, True),
    ("Vr4kP8mNt6XeGa0o", "Home Assistant script", "token", 40 * 86400, None, False),
]

CLIENT_NAMES = [
    ("ChatGPT", "connector"),
    ("Splanc app (Android)", "app"),
    ("Claude Code on the web", "connector"),
    ("Studio laptop", "app"),
    ("curl", "token"),
    ("A connector with a really long client name, longer than any screen", "connector"),
]


def make_client(i: int, now: float, used_ago=None, live: bool = False) -> dict:
    """A made-up paired client (the ``paired_clients`` shape)."""
    name, kind = CLIENT_NAMES[i % len(CLIENT_NAMES)]
    if i >= len(CLIENT_NAMES):
        name += f" {i // len(CLIENT_NAMES) + 1}"
    return {
        "id": f"Fk{i:02d}"
        + "".join(random.Random(i).choice(string.ascii_letters) for _ in range(12)),
        "label": name,
        "kind": kind,
        "created_at": int(now) - 3600 * (i + 1),
        "last_used_at": None if used_ago is None else int(now) - int(used_ago),
        "live": live,
    }


def sample_clients(now: float) -> list:
    return [
        {
            "id": cid,
            "label": label,
            "kind": kind,
            "created_at": int(now) - added,
            "last_used_at": None if used is None else int(now) - used,
            "live": live,
        }
        for cid, label, kind, added, used, live in SAMPLE_CLIENTS
    ]


def many_clients(now: float, n: int = 9) -> list:
    """``n`` made-up clients for the list screens (the 6th has a very long name)."""
    return [
        make_client(i, now, used_ago=(i * 977) % 200000 if i % 3 else None, live=i % 4 == 0)
        for i in range(n)
    ]


def _players(now: float) -> list:
    out = []
    for p in SAMPLE_PLAYERS:
        p = dict(p, seen=int(now) - _SEEN_AGO[p["name"]])
        if "perf" in p:
            p["perf"] = dict(p["perf"], at=int(now) - 8)
        out.append(p)
    return out


def many_players(now: float, n: int = 9) -> list:
    """``n`` made-up fixtures (documentation-range addresses) for list screens."""
    names = [
        "Kitchen strip",
        "Desk halo",
        "Stair rail",
        "Window grid",
        "Hall cove",
        "Bookshelf",
        "Bar back",
        "Garden path",
        "Ceiling ring",
        "Studio wall",
    ]
    out = []
    for i in range(n):
        down = i % 4 == 3
        out.append(
            {
                "name": names[i % len(names)]
                + (f" {i // len(names) + 1}" if i >= len(names) else ""),
                "host": f"192.0.2.{20 + i}",
                "ok": not down,
                "id": f"02:00:5E:20:00:{i:02X}",
                "fw": "1.8.2",
                "session": "none" if down else "live",
                "seen": int(now) - (400 if down else 3),
                **(
                    {"error": "not answering"}
                    if down
                    else {
                        "perf": {
                            "fps": 60 - 4 * i,
                            "budget_used": 0.3 + 0.05 * i,
                            "overruns": 0,
                            "lagging": False,
                            "heap_free": 60000,
                            "at": int(now) - 5,
                        }
                    }
                ),
            }
        )
    return out


# The CSA test pairing (passcode 20202021, test vendor 0xFFF1): no real bridge uses it.
SAMPLE_MATTER_QR = "MT:-24J0AFN00KA0648G00"
SAMPLE_MATTER_MANUAL = "34970112332"


def sample_matter(commissioned: bool = False, **over) -> dict:
    """The status file's ``matter`` block (agent/src/bridge/matter.ts MatterStatus)."""
    doc = {
        "state": "ready",
        "commissioned": commissioned,
        "commissionable": not commissioned,
        "qr": SAMPLE_MATTER_QR,
        "manual": SAMPLE_MATTER_MANUAL,
        "fabrics": [{"label": "Apple Home", "vendor": 4937}] if commissioned else [],
        "lamps": len(SAMPLE_PLAYERS),
        "port": 5540,
        "error": None,
    }
    doc.update(over)
    return doc


def sample(state: str, now: float, code: str = "K7QX-M2PD", **over) -> dict:
    """A plausible status document for ``state``."""
    doc = {
        "v": 1,
        "state": state,
        "relay": "wss://relay.splanc.io",
        "bridge_id": "br_4f9a2c71",
        "pairing": None,
        "clients": 0,
        "players": [],
        "paired_clients": [],
        "paired_clients_state": "unknown" if state in ("starting", "error") else "ok",
        "lan_ip": "192.168.1.42",
        "error": None,
        "updated_at": int(now),
    }
    if state in ("unpaired", "pairing", "paired", "offline"):
        doc["players"] = _players(now)
    if state == "pairing":
        doc["pairing"] = {
            "code": code,
            "expires_at": int(now) + 272,
            # The relay's real form (agent/relay/src/bridgeObject.ts: <origin>/pair?code=),
            # so the preview's QR is the size the OLED draws for a real bridge.
            "url": f"https://splanc.pages.dev/pair?code={code}",
        }
    if state == "paired":
        doc["clients"] = 2
        doc["paired_clients"] = sample_clients(now)
    if state == "offline":
        doc["paired_clients"] = sample_clients(now)
        doc["paired_clients_state"] = "offline"
    if state == "starting":
        doc["lan_ip"] = ""
    if state == "error":
        doc["error"] = "relay rejected this bridge (bad credentials) - run: splanc-bridge logs"
    doc.update(over)
    return doc


def write_atomic(path: str, doc: dict) -> None:
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(doc, f)
    os.replace(tmp, path)


def new_code() -> str:
    alphabet = "".join(c for c in string.ascii_uppercase + string.digits if c not in "01OI")
    pick = "".join(random.choice(alphabet) for _ in range(8))
    return pick[:4] + "-" + pick[4:]


class FakeBridge:
    """Serves the control socket on a thread; ``commands`` records what it got."""

    def __init__(self, status_path: str, control_path: str):
        self.status_path = status_path
        self.control_path = control_path
        self.commands = []
        self.doc = sample("starting", time.time())
        self.fail = None  # set to a string to make every command fail with it
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._sock = None
        self._thread = None

    def set(self, doc: dict) -> None:
        with self._lock:
            self.doc = doc
            write_atomic(self.status_path, doc)

    def start(self) -> "FakeBridge":
        if os.path.exists(self.control_path):
            os.unlink(self.control_path)
        self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._sock.bind(self.control_path)
        self._sock.listen(8)
        self._sock.settimeout(0.2)
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(2)
        if self._sock:
            self._sock.close()
        for p in (self.control_path,):
            try:
                os.unlink(p)
            except OSError:
                pass

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with conn:
                conn.settimeout(2)
                buf = b""
                try:
                    while b"\n" not in buf:
                        chunk = conn.recv(4096)
                        if not chunk:
                            break
                        buf += chunk
                    reply = self.handle(buf.split(b"\n", 1)[0])
                    conn.sendall((json.dumps(reply) + "\n").encode())
                except OSError:
                    pass

    def handle(self, line: bytes) -> dict:
        try:
            req = json.loads(line.decode())
            cmd = req["cmd"]
        except (ValueError, KeyError, TypeError):
            return {"ok": False, "error": "bad request"}
        self.commands.append(cmd)
        if self.fail:
            return {"ok": False, "error": self.fail}
        now = time.time()
        if cmd == "new_pairing_code":
            code = new_code()
            self.set(sample("pairing", now, code=code, clients=self.doc.get("clients", 0)))
            return {"ok": True, "code": code}
        if cmd == "revoke_all":
            self.set(sample("unpaired", now))
            return {"ok": True, "revoked": 2}
        if cmd == "clients":
            return {
                "ok": True,
                "state": self.doc.get("paired_clients_state", "ok"),
                "clients": self.doc.get("paired_clients") or [],
            }
        if cmd == "revoke":
            grant = req.get("grant")
            left = [c for c in self.doc.get("paired_clients") or [] if c.get("id") != grant]
            if len(left) == len(self.doc.get("paired_clients") or []):
                return {"ok": False, "error": "no paired client with that id"}
            self.set(dict(self.doc, paired_clients=left, updated_at=int(now)))
            return {"ok": True, "revoked": grant}
        if cmd == "identify":
            return {"ok": True, "players": len(self.doc.get("players") or [])}
        if cmd in ("matter_pair", "matter_reset"):
            m = self.doc.get("matter")
            if not isinstance(m, dict):
                return {"ok": False, "error": "the Matter bridge is off (SPLANC_MATTER=0)"}
            m = sample_matter(commissioned=cmd == "matter_pair" and m.get("commissioned") is True)
            m["commissionable"] = True
            self.set(dict(self.doc, matter=m, updated_at=int(now)))
            return {"ok": True, "matter": m}
        if cmd in ("mesh", "mesh_join", "mesh_leave"):
            # The agent's answer (agent/src/bridge/lanBridge.ts meshCommand).
            phase = {"mesh": "member", "mesh_join": "joining", "mesh_leave": "off"}[cmd]
            text = {
                "member": "Mesh: member, 2 radio neighbours",
                "joining": "Mesh: waiting for approval in the app",
                "off": "Mesh: not joined (add the bridge from the app)",
            }[phase]
            m = {
                "available": True,
                "node": 0x2E5A,
                "phase": phase,
                "mesh_id": 0x5E1F00D1,
                "channel": 6,
                "text": text,
            }
            nb = [{"node": 0x3A41, "rssi": -52, "tx_ok_pct": 100}, {"node": 0x7C02, "rssi": -64}]
            return {"ok": True, "mesh": m, "neighbours": nb if phase == "member" else []}
        return {"ok": False, "error": f"unknown command {cmd!r}"}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dir", default="/tmp/splanc-fake-bridge")
    ap.add_argument(
        "--cycle", type=float, default=6.0, help="seconds per state (0 = stay in --state)"
    )
    ap.add_argument("--state", default="pairing")
    a = ap.parse_args(argv)
    os.makedirs(a.dir, exist_ok=True)
    fb = FakeBridge(os.path.join(a.dir, "status.json"), os.path.join(a.dir, "control.sock")).start()
    order = ["starting", "offline", "unpaired", "pairing", "paired", "error"]
    i = order.index(a.state) if a.state in order else 3
    try:
        while True:
            fb.set(sample(order[i], time.time()))
            print("state:", order[i], flush=True)
            if a.cycle <= 0:
                while True:
                    time.sleep(3600)
            time.sleep(a.cycle)
            i = (i + 1) % len(order)
    except KeyboardInterrupt:
        pass
    finally:
        fb.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
