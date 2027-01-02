"""The host simulator: the real service on mocked peripherals, driven like the page does."""

import json
import os
import shutil
import tempfile
import threading
import time
import urllib.request

import pytest
from PIL import Image
from splanc_display import sim, ui
from splanc_display.boot import BootFrames


def wait(pred, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return False


@pytest.fixture
def bridge():
    d = tempfile.mkdtemp(prefix="sim-", dir="/tmp")  # short: AF_UNIX path limit
    b = sim.FakeModel(os.path.join(d, "status.json"), os.path.join(d, "control.sock"))
    b.phase, b.delay = "running", 0.0
    b.start()
    yield b
    b.stop()
    shutil.rmtree(d, ignore_errors=True)


def tiny_boot():
    """A 0.3 s boot logo (3 frames at 10 fps), each frame distinct."""
    frames = []
    for i in range(3):
        img = Image.new("1", (128, 64), 0)
        img.paste(1, (i * 40, 0, i * 40 + 20, 20))
        frames.append(img)
    return BootFrames(frames, 10)


@pytest.fixture
def simulator(bridge):
    s = sim.Sim(bridge, hdmi_size=(640, 360), boot_frames=tiny_boot()).start()
    yield s
    s.stop()


class HeldTime:
    """Real monotonic time that the test can hold still.

    While it is held the service's clock stands still, so the 0.3 s boot logo cannot run
    out before the test looks at it, however late a loaded CI runner schedules the test
    thread. (main 0a13f033, 2026-12-23: the first OLED frame was seen only after the boot
    logo had already timed out, so `assert page == "boot"` read "home".) Released, it runs
    at real speed again from where it stopped, never jumping.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._held_at = time.monotonic()
        self._lost = 0.0

    def __call__(self) -> float:
        with self._lock:
            now = self._held_at if self._held_at is not None else time.monotonic()
            return now - self._lost

    def hold(self) -> None:
        with self._lock:
            if self._held_at is None:
                self._held_at = time.monotonic()

    def release(self) -> None:
        with self._lock:
            if self._held_at is not None:
                self._lost += time.monotonic() - self._held_at
                self._held_at = None

    def advance(self, seconds: float) -> None:
        with self._lock:
            self._lost -= seconds


@pytest.fixture
def held_simulator(bridge):
    """A simulator whose clock starts HELD: the boot logo stays up until the test releases it."""
    s = sim.Sim(bridge, hdmi_size=(640, 360), boot_frames=tiny_boot())
    s.held = HeldTime()
    s.clock = sim.SimClock(s.held)  # before start(): the service is built on this clock
    s.start()
    yield s
    s.stop()


def page(s):
    return s.app.ui.view().page


def test_held_time_stands_still_then_resumes_without_a_jump():
    h = HeldTime()
    a = h()
    time.sleep(0.05)
    assert h() == a
    h.release()
    time.sleep(0.05)
    b = h()
    assert a < b < a + 1.0
    h.hold()
    c = h()
    time.sleep(0.05)
    assert h() == c


def test_boot_then_keys_walk_the_menu(held_simulator):
    s = held_simulator
    assert wait(lambda: s.frames.oled_seq > 0)
    assert page(s) == "boot"  # held: no amount of CI load can time the logo out
    s.held.release()
    assert wait(lambda: page(s) == "home" and not s.app.ui.view().animating)
    home = s.frames.oled_bits()
    assert any(home)

    for _ in range(2):  # home -> qr -> players, through gpiozero-shaped buttons
        s.tap("right")
        time.sleep(0.05)
    assert wait(lambda: page(s) == "players" and not s.app.ui.view().animating)
    assert s.frames.oled_bits() != home

    s.tap("down")
    s.tap("press")
    assert wait(lambda: page(s) == "detail")
    assert s.app.ui.view().key == "02:00:5E:10:00:A2"  # the second sample fixture
    assert s.frames.hdmi_seq > 0 and s.frames.hdmi.size == (640, 360)


def test_key3_hold_is_timed_and_revokes(held_simulator, bridge):
    s = held_simulator
    bridge.act("paired", True)
    s.held.release()
    assert wait(lambda: page(s) != "boot")
    # Held again: each overlay stays until the test has seen it. (A loaded machine used to
    # miss the "hold" overlay, which was up for 1.25 s only.)
    s.held.hold()
    s.press("key3")
    assert wait(lambda: s.app.ui.view().overlay == "hold")
    s.held.advance(ui.HOLD_SECONDS - 0.5)
    time.sleep(0.2)
    assert s.app.ui.view().overlay == "hold"  # not before the whole time is up
    s.held.advance(1.0)
    assert wait(lambda: s.app.ui.view().overlay == "confirm")
    s.release("key3")
    s.tap("key3")
    assert wait(lambda: "revoke_all" in bridge.commands)
    s.held.release()
    assert wait(lambda: s.app.watcher.status.state == "unpaired")


def test_bridge_knobs_reach_the_screens(simulator, bridge):
    s = simulator
    assert wait(lambda: s.app.watcher.status.state == "unpaired")
    bridge.act("relay", False)
    assert wait(lambda: s.app.watcher.status.state == "offline")
    bridge.act("relay", True)
    bridge.act("code", 300)
    assert wait(lambda: s.app.watcher.status.state == "pairing")
    n = len(s.app.watcher.status.players)
    bridge.act("add")
    assert wait(lambda: len(s.app.watcher.status.players) == n + 1)
    key = bridge.players[0]["id"]
    bridge.act("toggle", key)
    assert wait(lambda: not s.app.watcher.status.player(key).ok)
    bridge.act("fixtures", "none")
    assert wait(lambda: s.app.watcher.status.players == ())
    bridge.act("phase", "error")
    assert wait(lambda: s.app.watcher.status.state == "error")


def test_restart_replays_the_boot(held_simulator):
    s = held_simulator
    s.held.release()
    assert wait(lambda: page(s) == "home")
    s.held.hold()  # the replayed logo must still be up when we look
    s.restart()
    assert wait(lambda: page(s) == "boot", timeout=2)
    s.held.release()
    assert wait(lambda: page(s) == "home")
    s.tap("right")  # the restarted service has its own buttons
    assert wait(lambda: page(s) == "qr")


def test_http_page_keys_and_stream(simulator):
    s = simulator
    srv = sim.serve(s, port=0)
    base = f"http://127.0.0.1:{srv.server_port}"
    try:

        def post(path, body):
            req = urllib.request.Request(
                base + path, json.dumps(body).encode(), {"content-type": "application/json"}
            )
            return json.load(urllib.request.urlopen(req, timeout=5))

        html = urllib.request.urlopen(base + "/", timeout=5).read()
        assert b'<canvas id="oled"' in html
        assert wait(lambda: page(s) == "home" and not s.app.ui.view().animating)
        before = s.frames.oled_bits()
        post("/key", {"key": "right", "action": "press"})
        post("/key", {"key": "right", "action": "release"})
        assert wait(lambda: page(s) == "qr" and not s.app.ui.view().animating)
        assert s.frames.oled_bits() != before
        assert len(urllib.request.urlopen(base + "/oled.bin", timeout=5).read()) == 1024

        assert post("/bridge", {"action": "relay", "arg": False})["ok"]
        assert wait(lambda: s.app.watcher.status.state == "offline")
        bad = urllib.request.Request(
            base + "/key", b'{"key": "nope", "action": "press"}', {"content-type": "x"}
        )
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(bad, timeout=5)

        ev = urllib.request.urlopen(base + "/events", timeout=5)
        line = ev.readline()
        while not line.startswith(b"data: "):
            line = ev.readline()
        msg = json.loads(line[6:])
        assert "bits" in msg or "view" in msg
        ev.close()
    finally:
        srv.shutdown()
        srv.server_close()


def test_sim_clock_slows_down():
    t = [100.0]
    c = sim.SimClock(lambda: t[0])
    t[0] += 1
    assert c() == pytest.approx(101.0)
    c.speed = 0.25
    t[0] += 1
    assert c() == pytest.approx(101.25)
    c.speed = 1
    t[0] += 1
    assert c() == pytest.approx(102.25)


def test_font_set_switches_live(simulator):
    from splanc_display import fonts

    s = simulator
    assert wait(lambda: page(s) == "home" and not s.app.ui.view().animating)
    before = s.frames.oled_bits()
    try:
        s.set_fonts("terminus")
        assert wait(lambda: s.frames.oled_bits() != before)
        assert s.info()["fonts"]["active"] == "terminus"
        assert s.font_sheet(scale=1)[:8] == b"\x89PNG\r\n\x1a\n"
    finally:
        fonts.set_active(fonts.DEFAULT_SET)
