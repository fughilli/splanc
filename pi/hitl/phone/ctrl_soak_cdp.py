"""A small, persistent Chrome DevTools Protocol client for the control-link soak.

The soak (ctrl_soak_env.py) drives the app in the REAL Chrome on a real Android phone.
android_ble_provision opens a fresh DevTools socket per query; the soak instead holds one
for the whole run, because it is also the link monitor: every WebSocket the page opens,
every frame it sends or gets, every close and every console line arrives here as an
event, stamped on this host's clock the moment it arrives, and written to a jsonl file.

Gestures go through `Input.dispatchTouchEvent`: Chrome's own input pipeline (trusted
events, `isTrusted === true`, the compositor's scroll/drag handling), at the rate a
finger moves. Navigation taps that must be OS-level (system dialogs, the cert
interstitial, Chrome's own UI) stay `adb input tap` (android_ble_provision).

Stdlib + websockets (sync client) only: it runs in the Mac bench's darwin session.
"""

from __future__ import annotations

import json
import queue
import threading
import time
import urllib.request
from typing import Any, Callable


class CdpError(RuntimeError):
    pass


class CdpClosed(CdpError):
    """The DevTools socket went away (Chrome killed, tab closed, adb forward lost)."""


def list_targets(port: int) -> list[dict]:
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as r:
        return json.load(r)


def pick_app_page(targets: list[dict], origin: str) -> dict | None:
    """The app's tab: a page on `origin` (the adb-reversed localhost app), newest first."""
    pages = [
        t
        for t in targets
        if t.get("type") == "page"
        and t.get("webSocketDebuggerUrl")
        and t.get("url", "").startswith(origin)
    ]
    return pages[0] if pages else None


class Cdp:
    """One page's DevTools session. `on_event(method, params, t_wall)` sees every event."""

    def __init__(self, ws_url: str, on_event: Callable[[str, dict, float], None] | None = None):
        from websockets.sync.client import connect

        self.ws = connect(ws_url, open_timeout=10, max_size=None, ping_interval=None)
        self._id = 0
        self._lock = threading.Lock()
        self._waiters: dict[int, queue.Queue] = {}
        self.on_event = on_event
        self.closed = threading.Event()
        self._reader = threading.Thread(target=self._read, name="cdp-reader", daemon=True)
        self._reader.start()

    def _read(self) -> None:
        try:
            while True:
                raw = self.ws.recv()
                t = time.time()
                msg = json.loads(raw)
                if "id" in msg:
                    q = self._waiters.pop(msg["id"], None)
                    if q is not None:
                        q.put(msg)
                elif self.on_event is not None:
                    try:
                        self.on_event(msg.get("method", ""), msg.get("params") or {}, t)
                    except Exception:  # noqa: BLE001  (a monitor bug must not kill the socket)
                        pass
        except Exception:  # noqa: BLE001  (closed / reset: wake every waiter)
            self.closed.set()
            for q in list(self._waiters.values()):
                q.put({"error": {"message": "devtools socket closed"}})
            self._waiters.clear()

    def call(self, method: str, params: dict | None = None, timeout: float = 15.0) -> dict:
        if self.closed.is_set():
            raise CdpClosed(method)
        with self._lock:
            self._id += 1
            mid = self._id
            q: queue.Queue = queue.Queue(1)
            self._waiters[mid] = q
            self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        try:
            msg = q.get(timeout=timeout)
        except queue.Empty as e:
            self._waiters.pop(mid, None)
            raise CdpError(f"{method}: no reply in {timeout}s") from e
        if "error" in msg:
            if self.closed.is_set():
                raise CdpClosed(f"{method}: {msg['error']}")
            raise CdpError(f"{method}: {msg['error']}")
        return msg.get("result") or {}

    def eval(self, expression: str, timeout: float = 15.0, await_promise: bool = False) -> Any:
        r = self.call(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": await_promise},
            timeout=timeout,
        )
        if r.get("exceptionDetails"):
            d = r["exceptionDetails"]
            raise CdpError(
                f"eval: {d.get('text')} {(d.get('exception') or {}).get('description', '')[:300]}"
            )
        return (r.get("result") or {}).get("value")

    def enable_monitoring(self) -> None:
        for m in ("Runtime.enable", "Log.enable", "Network.enable", "Page.enable"):
            self.call(m)

    # -- gestures (CSS px, the page's viewport) ---------------------------------------

    def touch(self, kind: str, x: float, y: float) -> None:
        pts = [] if kind == "touchEnd" else [{"x": x, "y": y, "id": 1, "radiusX": 6, "radiusY": 6}]
        self.call("Input.dispatchTouchEvent", {"type": kind, "touchPoints": pts}, timeout=5)

    def tap(self, x: float, y: float, hold_s: float = 0.06) -> None:
        self.touch("touchStart", x, y)
        time.sleep(hold_s)
        self.touch("touchEnd", x, y)

    def drag(
        self,
        pts: list[tuple[float, float]],
        step_s: float = 1 / 60,
        on_move: Callable[[int], None] | None = None,
    ) -> None:
        """A finger down at pts[0], moving through every point at `step_s`, up at the end."""
        if not pts:
            return
        self.touch("touchStart", *pts[0])
        try:
            for i, (x, y) in enumerate(pts[1:], 1):
                time.sleep(step_s)
                self.touch("touchMove", x, y)
                if on_move:
                    on_move(i)
        finally:
            self.touch("touchEnd", *pts[-1])

    def screenshot(self, path: str) -> bool:
        import base64

        try:
            r = self.call("Page.captureScreenshot", {"format": "png"}, timeout=20)
        except CdpError:
            return False
        with open(path, "wb") as f:
            f.write(base64.b64decode(r.get("data", "")))
        return True

    def close(self) -> None:
        """Drop the session at once. The raw socket is shut down first: a send blocked on
        a frozen page (Chrome in the background stops reading its DevTools socket) holds
        the connection's lock, and a polite close would wait on it forever."""
        self.closed.set()
        import socket as _socket

        try:
            self.ws.socket.shutdown(_socket.SHUT_RDWR)
        except Exception:  # noqa: BLE001
            pass
        try:
            self.ws.socket.close()
        except Exception:  # noqa: BLE001
            pass


# -- the link monitor: what the app's WebSockets did, as jsonl ---------------------------


class LinkLog:
    """Writes every CDP event the soak cares about to `path` (one JSON object per line,
    `t` = this host's wall clock on arrival) and keeps the live state the scenario loop
    asks about: the open sockets per URL, the last frame times, the recent console."""

    KEEP = (
        "Network.webSocketCreated",
        "Network.webSocketClosed",
        "Network.webSocketHandshakeResponseReceived",
        "Network.webSocketFrameError",
        "Runtime.consoleAPICalled",
        "Runtime.exceptionThrown",
        "Log.entryAdded",
        "Page.frameNavigated",
        "Page.loadEventFired",
        "Inspector.detached",
        "Inspector.targetCrashed",
    )

    def __init__(self, path: str) -> None:
        self.f = open(path, "a", encoding="utf-8")
        self.lock = threading.Lock()
        self.sockets: dict[str, dict] = {}  # requestId -> {url, opened, closed, tx, rx, ...}
        self.console: list[tuple[float, str]] = []
        self.frames_tx: list[tuple[float, str, int]] = []  # (t, url, size)
        self.frames_rx: list[tuple[float, str, int]] = []
        self.listeners: list[Callable[[str, dict, float], None]] = []

    def write(self, rec: dict) -> None:
        with self.lock:
            self.f.write(json.dumps(rec, default=str) + "\n")
            self.f.flush()

    def __call__(self, method: str, p: dict, t: float) -> None:
        if method == "Network.webSocketCreated":
            self.sockets[p["requestId"]] = {
                "url": p.get("url", ""),
                "created": t,
                "open": None,
                "closed": None,
                "tx": 0,
                "rx": 0,
                "last_rx": None,
                "last_tx": None,
            }
        elif method == "Network.webSocketHandshakeResponseReceived":
            s = self.sockets.get(p["requestId"])
            if s:
                s["open"] = t
        elif method == "Network.webSocketClosed":
            s = self.sockets.get(p["requestId"])
            if s:
                s["closed"] = t
        elif method in ("Network.webSocketFrameSent", "Network.webSocketFrameReceived"):
            s = self.sockets.get(p["requestId"])
            payload = (p.get("response") or {}).get("payloadData", "")
            n = len(payload)
            if s:
                if method.endswith("Sent"):
                    s["tx"] += 1
                    s["last_tx"] = t
                    # The oldest frame sent since the gateway last said anything.
                    if s.get("unanswered_since") is None:
                        s["unanswered_since"] = t
                    self.frames_tx.append((t, s["url"], n))
                else:
                    s["rx"] += 1
                    s["last_rx"] = t
                    s["unanswered_since"] = None
                    self.frames_rx.append((t, s["url"], n))
            # Frames are too many to log one per line; the per-second roll-up is
            # written by the scenario loop (frame_rollup).
            for cb in self.listeners:
                cb(method, p, t)
            return
        elif method == "Runtime.consoleAPICalled":
            text = " ".join(
                str(a.get("value", a.get("description", "")))[:400] for a in p.get("args", [])
            )
            self.console.append((t, f"{p.get('type')}: {text}"))
            del self.console[:-4000]
            self.write({"t": t, "ev": "console", "level": p.get("type"), "text": text})
            for cb in self.listeners:
                cb(method, p, t)
            return
        elif method == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails") or {}
            text = f"{d.get('text')} {(d.get('exception') or {}).get('description', '')[:600]}"
            self.console.append((t, "EXCEPTION " + text))
            self.write({"t": t, "ev": "exception", "text": text})
            return
        elif method == "Log.entryAdded":
            e = p.get("entry") or {}
            self.console.append((t, f"log {e.get('level')}: {e.get('text', '')[:400]}"))
            self.write(
                {"t": t, "ev": "log", "level": e.get("level"), "text": e.get("text", "")[:600]}
            )
            return
        if method in self.KEEP:
            self.write({"t": t, "ev": method, "p": p})
        for cb in self.listeners:
            cb(method, p, t)

    def prune(self, before: float) -> None:
        """Drop frame stamps older than `before` (a 5-min hammer makes tens of thousands)."""
        with self.lock:
            self.frames_tx = [f for f in self.frames_tx if f[0] >= before]
            self.frames_rx = [f for f in self.frames_rx if f[0] >= before]
