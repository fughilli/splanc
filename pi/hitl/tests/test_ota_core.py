"""The OTA client (harness/ota_core.py) against a simulated device: the app's handoff
to the loader, the stop-and-wait stream, resume after a reset, verification, the
health wait, a rollback, and refusals — the same protocol the firmware speaks
(firmware/ota wire.rs, docs/design/ota.md), so the HITL gate's client logic is proven
before it ever meets a rig."""

import asyncio
import hashlib
import struct
import subprocess
import sys

import ledmapper_pb2 as pb
import ota_core as oc
import pytest

PERSIST = 64 * 1024


def package(image: bytes, version: int, good_sig: bool = True) -> bytes:
    signed = (
        struct.pack("<II", version, len(image))
        + hashlib.sha256(image).digest()
        + struct.pack("<I", 0)
    )
    sig = (b"\x01" if good_sig else b"\xee") * 64
    return signed + sig + image


class Reset(Exception):
    pass


class FakeDevice:
    """App + loader + one slot, with the loader's resume record and rollback."""

    def __init__(self, slot_size: int = 600_000, legacy: bool = False) -> None:
        self.mode = "app"
        self.slot = bytearray(slot_size)
        self.slot_size = slot_size
        self.app_version = 0
        self.last = ""
        self.pending = None  # (version, image) installed, not yet proven
        self.job = None  # (manifest bytes, persisted offset)
        self.session = None  # [manifest, next]
        self.health_polls = 0
        self.legacy = legacy
        self.reason = ""
        self.boots = 0
        self.lingers = 0  # reconnects that still find the loader after an install
        self.prove_first = 0  # app offers answered "proving_loader" (#1989), then as usual

    # -- what a reconnect finds --------------------------------------------------
    def boot(self) -> None:
        self.boots += 1
        if self.mode == "handoff":
            self.mode, self.reason = "loader", "update"
        elif self.mode == "probe":
            self.mode = "app"  # the proving visit returns to the app by itself
        elif self.mode == "installed" and self.lingers:
            self.lingers -= 1
        elif self.mode == "installed":
            version, image = self.pending
            if b"CRASH" in image:
                self.mode, self.reason, self.last = "loader", "rolled_back", "rolled_back"
                self.pending = None
            else:
                self.mode, self.app_version, self.health_polls = "app", version, 0
        elif self.mode == "loader" and self.job:
            self.reason = "incomplete"
        self.session = None

    def welcome(self) -> bytes:
        w = pb.Welcome(fw_version="1.0", mac="AA:BB")
        if self.mode == "loader":
            w.ota.CopyFrom(pb.OtaStatus(mode=oc.MODE_LOADER, loader_reason=self.reason))
            w.features.extend(["ota", "loader"])
        return pb.ServerMessage(welcome=w).SerializeToString()

    def status(self, state=oc.IDLE, error="") -> bytes:
        st = pb.OtaStatus(state=state, error=error, max_chunk=4096, slot_size=self.slot_size)
        in_loader = self.mode in ("loader", "installed")
        st.mode = oc.MODE_LOADER if in_loader else oc.MODE_APP
        if self.legacy:
            st.error = "legacy_layout"
        st.last_result = self.last
        st.app_version = self.app_version
        st.loader_reason = self.reason if in_loader else ""
        if self.session:
            st.version = struct.unpack_from("<I", self.session[0])[0]
            st.size = struct.unpack_from("<I", self.session[0], 4)[0]
            st.offset = self.session[1]
        return pb.ServerMessage(ota_status=st).SerializeToString()

    def handle(self, raw: bytes) -> bytes:
        m = pb.ClientMessage.FromString(raw)
        arm = m.WhichOneof("msg")
        if arm == "get_ota_status":
            if self.mode == "app" and self.pending and self.health_polls >= 1:
                self.last, self.pending = "ok", None
            self.health_polls += 1
            return self.status()
        if arm == "ota_begin":
            man = m.ota_begin.manifest
            if self.mode == "app" and self.prove_first:
                self.prove_first -= 1
                self.mode = "probe"
                return self.status(oc.REBOOTING, "proving_loader")
            if self.mode == "app":
                self.mode = "handoff"
                return self.status(oc.REBOOTING)
            if man[44] == 0xEE:
                return self.status(oc.FAILED, "bad_signature")
            off = 0
            if self.job and self.job[0] == man:
                off = self.job[1] // 4096 * 4096
            self.session = [man, off]
            self.job = (man, off)
            return self.status(oc.RECEIVING)
        if arm == "ota_chunk":
            c = m.ota_chunk
            if self.session is None:
                return self.status(oc.FAILED, "no_session")
            if c.offset != self.session[1]:
                return self.status(oc.FAILED, "out_of_order")
            self.slot[c.offset : c.offset + len(c.data)] = c.data
            self.session[1] += len(c.data)
            size = struct.unpack_from("<I", self.session[0], 4)[0]
            if self.session[1] // PERSIST > self.job[1] // PERSIST or self.session[1] == size:
                self.job = (self.session[0], self.session[1])
            return self.status(oc.RECEIVING)
        if arm == "ota_finish":
            man = self.session[0]
            version, size = struct.unpack_from("<II", man)
            if self.session[1] != size:
                return self.status(oc.FAILED, "incomplete")
            image = bytes(self.slot[:size])
            if hashlib.sha256(image).digest() != man[8:40]:
                self.job = None
                return self.status(oc.FAILED, "verify_failed")
            self.pending = (version, image)
            self.job = None
            self.last = "installed"
            self.mode = "installed"
            return self.status(oc.INSTALLED)
        return pb.ServerMessage(error=pb.Error(code="unsupported")).SerializeToString()


class FakeLink:
    def __init__(self, dev: FakeDevice) -> None:
        self.dev = dev
        self.inbox: list[bytes] = []
        self.up = False
        self.opens = 0

    async def open(self, deadline: float) -> pb.Welcome:
        self.dev.boot() if not self.up and self.opens else None
        self.opens += 1
        self.up = True
        return pb.ServerMessage.FromString(self.dev.welcome()).welcome

    async def send(self, frame: bytes) -> None:
        if not self.up:
            raise oc.LinkDropped("down")
        self.inbox.append(self.dev.handle(frame))

    async def recv(self, timeout: float) -> bytes:
        if not self.inbox:
            raise TimeoutError()
        return self.inbox.pop(0)

    async def close(self) -> None:
        self.up = False
        self.inbox.clear()


def run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def fast_sleep(monkeypatch):
    async def nosleep(_s):
        return None

    monkeypatch.setattr(oc.asyncio, "sleep", nosleep)


def test_split_package_checks_the_image_against_its_manifest():
    img = bytes(range(256)) * 40
    man, image, m = oc.split_package(package(img, 7))
    assert (m.version, m.size, image) == (7, len(img), img)
    bad = bytearray(package(img, 7))
    bad[-1] ^= 1
    with pytest.raises(oc.OtaError):
        oc.split_package(bytes(bad))


def test_update_from_the_app_hands_over_streams_and_waits_for_health():
    dev = FakeDevice()
    img = bytes(i % 251 for i in range(300_000))
    seen = []
    r = run(oc.push(FakeLink(dev), package(img, 1_009_000), progress=lambda p, i: seen.append(p)))
    assert r.outcome == "ok"
    assert bytes(dev.slot[: len(img)]) == img
    assert dev.app_version == 1_009_000 and dev.last == "ok"
    assert r.handoff_s is not None and r.bytes_sent == len(img) and r.resumes == 0
    assert seen[0] == "handoff" and "installed" in seen and seen[-1] == "healthy"


def test_a_written_loader_proven_first_then_the_update_goes_on():
    dev = FakeDevice()
    dev.prove_first = 1
    img = bytes(i % 241 for i in range(200_000))
    seen = []
    r = run(oc.push(FakeLink(dev), package(img, 1_009_000), progress=lambda p, i: seen.append(p)))
    assert r.outcome == "ok" and dev.app_version == 1_009_000
    assert "proving_loader" in seen


def test_an_app_that_keeps_proving_ends_the_push():
    dev = FakeDevice()
    dev.prove_first = 5
    with pytest.raises(oc.OtaError) as e:
        run(oc.push(FakeLink(dev), package(bytes(1000), 1_009_000)))
    assert e.value.code == "back_in_app"


def test_a_reset_mid_transfer_resumes_from_the_persisted_offset():
    dev = FakeDevice()
    img = bytes((i * 7) % 253 for i in range(400_000))
    cut = {"done": False}

    async def interrupt(offset):
        if not cut["done"] and offset >= 200_000:
            cut["done"] = True
            dev.mode = "loader"  # a reset lands back in the loader (job record kept)
            return True
        return False

    r = run(oc.push(FakeLink(dev), package(img, 5), interrupt=interrupt))
    assert r.outcome == "ok" and r.resumes == 1
    assert r.resumed_from == [196608], "the last 64 KiB boundary at or below the cut"
    assert bytes(dev.slot[: len(img)]) == img


@pytest.mark.parametrize("lingers", [1, 2])
def test_the_loader_still_up_after_an_install_is_not_an_incomplete_update(lingers):
    dev = FakeDevice()
    dev.mode, dev.reason, dev.lingers = "loader", "incomplete", lingers
    r = run(oc.push(FakeLink(dev), package(bytes(50_000), 1_009_000)))
    assert r.outcome == "ok" and dev.app_version == 1_009_000


def test_a_loader_that_never_leaves_after_an_install_still_fails():
    dev = FakeDevice()
    dev.mode, dev.reason, dev.lingers = "loader", "incomplete", 10**9
    with pytest.raises(oc.OtaError) as e:
        run(oc.push(FakeLink(dev), package(bytes(50_000), 1_009_000), health_s=0.05))
    assert e.value.code == "timeout"


def test_a_rolled_back_image_is_reported_not_retried():
    dev = FakeDevice()
    img = b"CRASH" + bytes(100_000)
    r = run(oc.push(FakeLink(dev), package(img, 9), expect_healthy=False))
    assert r.outcome == "rolled_back"
    assert r.final["mode"] == "MODE_LOADER" and r.final["last_result"] == "rolled_back"
    with pytest.raises(oc.OtaError) as e:
        run(oc.push(FakeLink(FakeDevice()), package(img, 9)))
    assert e.value.code == "rolled_back"


def test_the_loader_refuses_a_bad_signature():
    dev = FakeDevice()
    with pytest.raises(oc.OtaError) as e:
        run(oc.push(FakeLink(dev), package(bytes(50_000), 3, good_sig=False)))
    assert e.value.code == "bad_signature"
    assert dev.slot == bytearray(dev.slot_size), "nothing written"


def test_a_legacy_layout_needs_the_usb_migration():
    with pytest.raises(oc.OtaError) as e:
        run(oc.push(FakeLink(FakeDevice(legacy=True)), package(bytes(1000), 1)))
    assert e.value.code == "legacy_layout"


def test_gate_verdicts():
    C = oc.Check
    assert oc.verdict([C("a", True), C("b", True)]) == "PASS"
    assert oc.verdict([C("a", True), C("b", False)]) == "FAIL"
    assert oc.verdict([C("infra", None)]) == "FAIL"  # nothing checked (D-648)
    assert oc.verdict([C("a", True), C("n/a", None)]) == "PASS"
    before = {"cert_sha256": "ab" * 32, "map_leds": 120, "map_sha": "x"}
    good = {
        "leased": True,
        "ip": "10.0.0.2",
        "cert_sha256": "ab" * 32,
        "map_leds": 120,
        "map_sha": "x",
        "migrated_files": 4,
    }
    assert oc.verdict(oc.migration_checks(before, good)) == "PASS"
    for broken in (
        {**good, "leased": False},
        {**good, "cert_sha256": "cd" * 32},
        {**good, "map_sha": "y"},
        {**good, "migrated_files": 0},
    ):
        assert oc.verdict(oc.migration_checks(before, broken)) == "FAIL", broken


def test_copied_files_come_from_the_flash_not_from_the_console():
    before = {"cert_sha256": "ab" * 32, "map_leds": 120, "map_sha": "x"}
    kept = {**before, "leased": True}

    def gate(found, earlier=oc.AREA_READ):
        n, how = oc.files_copied(found, earlier)
        return oc.verdict(
            oc.migration_checks(before, {**kept, "migrated_files": n, "migrated_how": how})
        )

    rec = "legacy=1 copied=5 failed=0\n"
    assert gate(f"{oc.AREA_READ}\n{rec}") == "PASS"
    assert gate(f"{oc.AREA_READ}\n{rec}{rec}") == "PASS"  # both copies of the metadata
    # Nothing copied, although everything else looks kept: a formatted area without a record,
    # nothing found to copy, an older record of a copy that moved nothing, an unread area.
    assert gate(f"{oc.AREA_READ}\n") == "FAIL"
    assert gate(f"{oc.AREA_READ}\nlegacy=0 copied=0 failed=0\n") == "FAIL"
    assert gate(f"{oc.AREA_READ}\nlegacy=1 copied=0 failed=5\n") == "FAIL"
    assert gate(f"{oc.AREA_READ}\n{rec}legacy=1 copied=0 failed=5\n") == "FAIL"
    assert gate("") == "FAIL"
    assert gate(rec) == "FAIL"
    assert gate(f"{oc.AREA_READ}\n{rec}", earlier=rec) == "FAIL"  # left from before the move
    assert gate(f"{oc.AREA_READ}\n{rec}", earlier="") == "FAIL"  # not read before the move


def test_the_search_on_the_rig_finds_the_record_in_raw_flash(tmp_path):
    def search(data):
        area = tmp_path / "area.bin"
        if data is None:
            area.unlink()
        else:
            area.write_bytes(data)
        p = subprocess.run(
            [sys.executable, "-c", oc.FIND_RECORDS, str(area)], capture_output=True, text=True
        )
        return p.stdout

    raw = b"\x00\x01littlefs/\xe0\x00\x10" + b"legacy=1 copied=5 failed=0\n" + b"\xff" * 4096
    blank = search(b"\xff" * 4096)
    assert oc.files_copied(blank, blank) == (0, "no record of a copy in the storage area")
    assert oc.files_copied(search(raw), blank) == (5, "legacy=1 copied=5 failed=0")
    # A search that breaks says "not read", never "no record".
    assert oc.files_copied(search(None), blank) == (0, "the storage area could not be read")


def test_boot_marks_parse_from_the_serial_log():
    log = (
        "12:43:25.752Z [t=345] [loader] boot 0.0.0-dev (3f8dfdec) flash=4096K app=2\n"
        "12:43:25.752Z [t=345] [loader] app boot died at step 5 (ota_boot) reset=5 "
        "pc=0x40800128 exc=0 boots=3 fw=3f8dfdec pc_from=rom\n"
        "12:43:25.752Z [t=346] [loader] recovery: reason=rolled_back last=ok\n"
        "12:46:01.100Z [boot] previous boot died at step 5 (ota_boot) reset=5 pc=0x40800128 "
        "exc=0 boots=3 fw=3f8dfdec pc_from=rom (rolled back; seen by the loader)\n"
    )
    marks = oc.parse_boot_marks(log)
    assert [(m.who, m.step, m.name, m.reset, m.pc, m.pc_from) for m in marks] == [
        ("loader", 5, "ota_boot", 5, 0x40800128, "rom"),
        ("app", 5, "ota_boot", 5, 0x40800128, "rom"),
    ]
    assert oc.parse_boot_marks("[loader] recovery: reason=rolled_back last=ok\n") == []
