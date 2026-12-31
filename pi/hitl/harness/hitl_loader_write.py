#!/usr/bin/env python3
"""HITL: the proven app writes a new loader (#1989, docs/design/ota.md "While the app writes a
new loader"). One C6 per hold, each phase its own hold, back on the release at the end.

  write  a loader write cut by restarts at blocks spread over the image, one damaged block
         (refused, then sent right), another loader begun mid-write (back to block 0, never a
         mix); then an update the user starts proves it by a short visit (the dark time is
         measured), and an update installed through the written loader proves it works.
  crash  a loader that crashes after its start count: a visit while the lamp is dark ends
         back in the app with ldr_fail; app updates are refused (loader_unproven), the same
         loader again too (loader_failed_here); a good loader written again, proven by a
         dark visit, and an update through it: the way back, without a cable.
  stay   a user's "restart into the updater" with a written loader not started here yet: the
         visit proves it and the lamp stays in the loader; idle, it gives the lamp back, and the
         app reports the stay proved the loader.
  return a lamp whose loader came by cable with an older release: a new loader that fails, the
         1.19.5 loader without the published flag refused, the return package (published) taken
         with no visit, then an app update through it (the published 1.19.5 app).
  handover the start after a proven record (no head read), an update through the proven
         loader, a loader changed by cable refused before the hand-over, the effect's frame
         rate while a loader offer checks the partition.
  plain  ota_reboot to the app on a running lamp: refused in the first 20 s of a start, then
         3 plain restarts in a row (never through the loader), each start counted good and
         the effect resumed; refused while a loader write runs.
  full   the settings store full (an NVS image built on the host, flashed over USB): the
         write does not begin (store_full), nothing is erased, the old loader still answers.

Every restart is a console CLOCK RESTART (esp_restart, never counted as a crash). Secrets: the
rig's Wi-Fi details go only into the 0600 NVS image, never into a log.

    bazel run //pi/hitl/harness:loader_write -- --phases write crash full stay --bundle B.tar \\
        --app-ota A.ota --loader L.bin --loader-other L2.bin --loader-crash LC.bin \\
        --ota-sign ota_sign --key keys/test.key --restore-bundle R.tar --restore-version 1.19.5
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack

import safe_start_gate_core as core
from hitl_safe_start import Console, Gate, _runfile

HERE = os.path.dirname(os.path.abspath(__file__))
RECORD = 4096 + 32
LED_BACK = re.compile(r"\[led\] ws2812 backend=|\[fx\] t=")  # the app drives the LEDs again


def _log(s: str) -> None:
    print(f"[loader-write] {s}", flush=True)


def signed(
    ota_sign: str, key: str, image: str, version: str, out_dir: str, extra: tuple[str, ...] = ()
) -> tuple[bytes, bytes]:
    """The loader manifest (signed with `key`) and the stream the client sends."""
    base = os.path.join(out_dir, os.path.basename(image) + "".join(extra).replace("-", "_"))
    subprocess.run(
        [
            ota_sign,
            "sign",
            "--loader",
            "--version",
            version,
            "--in",
            image,
            "--out",
            base + ".manifest",
            "--key-file",
            key,
            *extra,
        ],
        check=True,
        capture_output=True,
    )
    subprocess.run(
        [ota_sign, "stream", "--in", image, "--out", base + ".stream"],
        check=True,
        capture_output=True,
    )
    return open(base + ".manifest", "rb").read(), open(base + ".stream", "rb").read()


class Hold(Gate):
    """One reservation's lamp: console, wss through the tunnel, the loader write."""

    restarts = 0

    def restart(self) -> None:
        Hold.restarts += 1
        super().restart()

    def link(self):
        import hitl_ota

        return hitl_ota.WssLink(self.tunnel)

    async def _rpc(self, frame: bytes, want: str = "ota_status", timeout: float = 90):
        import ota_core as oc

        link = self.link()
        try:
            await link.open(time.monotonic() + timeout)
            return await oc.rpc(link, frame, want)
        finally:
            await link.close()

    def status(self):
        import ota_core as oc

        return asyncio.run(self._rpc(oc.client(get_ota_status=oc.pb.GetOtaStatus())))

    def power(self, on: bool) -> None:
        import ota_core as oc

        asyncio.run(
            self._rpc(oc.client(set_power=oc.pb.SetPower(on=on, instant=True)), "power_state")
        )

    def write(self, manifest: bytes, stream: bytes, *, stop_at=(), damage_at=None):
        """Stream until done, a restart at each record index in `stop_at` (then resume and
        check it resumed there), one damaged chunk at record `damage_at`."""
        import ota_core as oc

        stops = sorted(stop_at)
        damaged = []

        def damage(off: int, data: bytes) -> bytes:
            if damage_at is not None and not damaged and off // RECORD == damage_at:
                damaged.append(off)
                return bytes([data[0] ^ 0x5A]) + data[1:]
            return data

        while True:

            async def go():
                link = self.link()
                try:
                    await link.open(time.monotonic() + 120)

                    async def interrupt(offset: int) -> bool:
                        return bool(stops) and offset // RECORD >= stops[0]

                    return await oc.push_loader(
                        link, manifest, stream, damage=damage, interrupt=interrupt
                    )
                finally:
                    await link.close()

            st = asyncio.run(go())
            if st.state == oc.INSTALLED:
                return st, damaged
            block = st.offset // RECORD
            if not stops:
                # Bounded: one more pass per planned stop, never a loop without an end.
                raise oc.OtaError(
                    "not_installed", f"stopped at block {block} with no stop planned there"
                )
            _log(f"restart at block {block} (offset {st.offset})")
            stops.pop(0)
            t0 = time.monotonic()
            self.restart()
            self.con.ask("SAFE", r"\[safe\] active=", 60, since=t0)
            again = asyncio.run(self._begin(manifest))
            self.check(
                again.offset // RECORD == block,
                f"resumes at block {block} after the restart (got {again.offset // RECORD})",
            )

    async def _begin(self, manifest: bytes):
        import ota_core as oc

        link = self.link()
        try:
            await link.open(time.monotonic() + 120)
            return await oc.rpc(link, oc.client(ota_begin=oc.pb.OtaBegin(manifest=manifest)))
        finally:
            await link.close()

    def begin_expect(self, manifest: bytes, error: str, what: str) -> None:
        import ota_core as oc

        st = asyncio.run(self._begin(manifest))
        self.check(
            st.state == oc.FAILED and st.error == error, f"{what} ({st.error or 'accepted'})"
        )

    def update(self, pkg: str, what: str) -> bool:
        """An app update the user starts, through whatever loader is in place."""
        import ota_core as oc

        t0 = time.monotonic()
        try:
            r = asyncio.run(oc.push(self.link(), open(pkg, "rb").read(), allow_downgrade=True))
            ok = r.healthy_s is not None
            _log(
                f"{what}: {r.version} in {time.monotonic() - t0:.0f} s, healthy after {r.healthy_s} s"
            )
        except oc.OtaError as e:
            _log(f"{what}: refused: {e.code}")
            return self.check(False, f"{what} (refused: {e.code})")
        return self.check(ok, what)

    def proven_and_counted(self, pkg: str) -> None:
        """A proven app (installed from the loader, its trial passed) with 3 good starts."""
        self.update(pkg, "the app installed from the loader proves itself")
        for i in range(2):
            time.sleep(25)
            self.restart()
            self.con.ask("SAFE", r"\[safe\] active=", 60)
        time.sleep(25)

    def dark_time(self, t0: float) -> float | None:
        """From the restart into the loader to the app's first frame after it (serial)."""
        lines = [(at, x) for at, x in self.con.lines if at >= t0]
        start = next((at for at, x in lines if "restarting into the loader" in x), None)
        if start is None:
            return None
        # Lit until the restart; lit again once the app's LED output is up (the meshdev image
        # logs no frames, so the output's start line marks it).
        back = next((at for at, x in lines if at > start and LED_BACK.search(x)), None)
        if back is None:
            return None
        _log(f"dark from the restart into the loader to the app's LED output: {back - start:.1f} s")
        return back - start


def older_first(h: Hold, a, r) -> None:
    """The bundle's loader is the one these phases write: put an older published one on by
    cable first, so a write really replaces the lamp's own loader (writing the own loader back
    drops its record once the partition reads back whole, wherever the write stopped, and
    needs no visit)."""
    if not a.old_loader:
        return
    cable_loader(h, r, a.old_loader, os.path.getsize(a.loader))
    h.con.ask("SAFE", r"\[safe\] active=0", 90)
    h.con.ask("", core.LEASE.pattern, 90, since=0)
    time.sleep(10)


def phase_write(h: Hold, a, r) -> None:
    good_m, good_s = a.signed_good
    other_m, other_s = a.signed_other
    blocks = len(good_s) // RECORD + 1
    import ota_core as oc

    older_first(h, a, r)

    # Another loader begun, cut after 5 blocks, then this one: back to block 0.

    async def five():
        link = h.link()
        try:
            await link.open(time.monotonic() + 120)

            async def stop(off: int) -> bool:
                return off // RECORD >= 5

            return await oc.push_loader(link, other_m, other_s, interrupt=stop)
        finally:
            await link.close()

    asyncio.run(five())
    t0 = time.monotonic()
    h.restart()
    h.con.ask("SAFE", r"\[safe\] active=", 60, since=t0)
    st = asyncio.run(h._begin(good_m))
    h.check(st.offset == 0, "another loader mid-write starts again at block 0, never a mix")
    # This one, cut 12 times over its length, one damaged block.
    stops = sorted({max(1, blocks * k // 13) for k in range(1, 13)})
    st, damaged = h.write(good_m, good_s, stop_at=stops, damage_at=blocks // 2)
    h.check(bool(damaged), "a damaged block was refused and sent again")
    h.check(
        h.con.ask("", r"\[ldrw\] loader v\d+ written and verified", 30) is not None,
        "the loader is written and verified",
    )
    # An update the user starts proves it first: a short visit, the lamp on.
    t0 = time.monotonic()
    h.update(a.app_ota, "an update proves the written loader first, then installs through it")
    dark = h.dark_time(t0)
    _log(f"DARK the proving visit within an update: {dark if dark is None else f'{dark:.1f} s'}")
    h.check(
        h.con.ask("", r"\[ldrw\] loader v\d+ started here and reported back: proven", 5, since=t0)
        is not None,
        "the written loader is proven",
    )


def phase_crash(h: Hold, a, r) -> None:
    older_first(h, a, r)
    crash_m, crash_s = a.signed_crash
    good_m, good_s = a.signed_good
    st, _ = h.write(crash_m, crash_s, stop_at=[3])
    # Dark and nobody connected: the visit comes by itself.
    h.power(False)
    t0 = time.monotonic()
    got = h.con.ask("", r"\[ldrw\] proving visit 1 to loader", 300, since=t0)
    h.check(got is not None, "a dark lamp with no app visits the written loader by itself")
    back = h.con.ask("", r"\[ldrw\] loader v\d+ gave up after failed starts", 600, since=t0)
    h.check(back is not None, "the loader that crashes after its count ends back in the app")
    h.power(True)
    h.begin_expect(crash_m, "loader_failed_here", "the same loader again is refused")
    import ota_core as oc

    try:
        asyncio.run(refused_push(h, a.app_ota))
        h.check(False, "an app update with no loader in place is refused")
    except oc.OtaError as e:
        h.check(
            e.code == "loader_unproven",
            f"an app update with no loader in place is refused ({e.code})",
        )
    # The way back: a good loader written again, a dark visit proves it, an update through it.
    h.write(good_m, good_s, stop_at=[2, 40])
    h.power(False)
    t0 = time.monotonic()
    h.check(
        h.con.ask("", r"started here and reported back: proven", 300, since=t0) is not None,
        "the good loader written again is proven by a dark visit",
    )
    h.power(True)
    h.update(a.app_ota, "an update through the loader written again")


LOADER_OFF = 0x10000  # the factory (loader) partition, partitions_ota.csv


def cable_loader(h: Hold, r, image: str, pad_to: int) -> None:
    """Put a loader on by cable, as a web flasher install of an older release does: only the
    factory partition, NVS and otadata kept. Padded with 0xFF over the old loader's length so
    nothing of it is left behind."""
    data = open(image, "rb").read()
    blk = 4096
    data += b"\xff" * (max(pad_to, len(data)) - len(data))
    data += b"\xff" * (-len(data) % blk)
    with tempfile.TemporaryDirectory() as d:
        f = os.path.join(d, "cable_loader.bin")
        open(f, "wb").write(data)
        (remote,) = r.scp_to([f])
    h.con.close()
    p = r.ssh_serialized(
        f'esptool --chip esp32c6 -p "$HITL_TTY" --before {r.esptool_before} --after hard_reset '
        f"write_flash {LOADER_OFF:#x} {remote} && rm -f {remote}",
        capture=True,
        timeout=180,
    )
    if p.returncode != 0:
        raise RuntimeError(f"cable loader write rc={p.returncode}")
    h.con = Console(r, None)
    h.ip = ""
    Hold.restarts += 1


def phase_return(h: Hold, a, r) -> None:
    """The real case: a lamp whose loader came by cable with an older release (not 1.19.5's),
    a new loader written over the air that fails here, then the return package (the published
    1.19.5 loader, signed FLAG_PUBLISHED) over the air, then an app update through it."""
    import ota_core as oc

    crash_m, crash_s = a.signed_crash
    plain_m, plain_s = a.signed_return_plain
    ret_m, ret_s = a.signed_return
    cable_loader(h, r, a.old_loader, os.path.getsize(a.loader))
    h.check(
        h.con.ask("SAFE", r"\[safe\] active=0", 90) is not None,
        "the app starts over the older loader",
    )
    h.check(h.con.ask("", core.LEASE.pattern, 90, since=0) is not None, "and gets its address")
    time.sleep(25)
    # A new loader that fails here: written, visited while dark, gives up.
    h.write(crash_m, crash_s)
    h.power(False)
    t0 = time.monotonic()
    h.check(
        h.con.ask("", r"\[ldrw\] loader v\d+ gave up after failed starts", 900, since=t0)
        is not None,
        "the new loader fails here and the lamp is back in the app",
    )
    h.power(True)
    h.begin_expect(crash_m, "loader_failed_here", "the same failed loader is refused")
    # The 1.19.5 loader without the flag: not this lamp's own, no marker: refused at block 0.
    try:
        h.write(plain_m, plain_s)
        h.check(False, "the 1.19.5 loader without the published flag is refused")
    except oc.OtaError as e:
        h.check(
            e.code == "no_marker",
            f"the 1.19.5 loader without the published flag is refused ({e.code})",
        )
    # The return package: taken, read back whole, in place with no visit.
    t0 = time.monotonic()
    h.write(ret_m, ret_s, stop_at=[7])
    # Straight on, no pause (the order a client uses): an app update through the returned
    # loader, the published 1.19.5 app (release-signed; the 1.19.5 loader trusts the release
    # key), allow_downgrade over the test build. The write's own judge runs first.
    h.update(a.app_1195_ota, "an app update through the returned 1.19.5 loader, offered at once")
    h.check(
        any(
            "written back and read back whole: in place, no visit needed" in x
            for at, x in h.con.lines
            if at >= t0
        ),
        "the return package was in place after a whole read-back, with no visit",
    )
    times = [
        int(x)
        for x in re.findall(
            r"\[ldrw\] judged: [^\n]*? (\d+) ms", "\n".join(x for _, x in h.con.lines)
        )
    ]
    _log(f"JUDGE ms: {times}")


FT = re.compile(r"\[ft\] r(\d+):.*? fps=(\d+) .*?ach=(\d+) .*?lp=(\d+)")
JUDGED_START = re.compile(r"\[ldrw\] judged at start: state \d+, stage (\d+), (\d+) ms")


def ft_window(h: Hold, t_from: float, t_to: float) -> list[tuple[int, int, int]]:
    """(frames, achieved fps, longest loop gap ms) of every 1 s [ft] line in the window."""
    out = []
    for at, x in h.con.lines:
        m = FT.search(x) if t_from <= at <= t_to else None
        if m:
            out.append((int(m.group(1)), int(m.group(3)), int(m.group(4))))
    return out


WALK = re.compile(r"\[ldrw\] head walk of (\d+) B (begins|done|failed)")


async def refused_push(h: Hold, pkg: str) -> None:
    """An update expected to be refused: its link is closed after the refusal. The lamp's
    server serves one session; one left open holds the next client off until it times out
    (a status right after a refusal failed its handshake that way)."""
    import ota_core as oc

    link = h.link()
    try:
        await oc.push(link, open(pkg, "rb").read(), allow_downgrade=True)
    finally:
        await link.close()


def ft_timed(h: Hold, t_from: float, t_to: float) -> list[tuple[float, int, int, int]]:
    """(time, frames, achieved fps, longest loop gap ms) of every 1 s [ft] line in the window."""
    out = []
    for at, x in h.con.lines:
        m = FT.search(x) if t_from <= at <= t_to else None
        if m:
            out.append((at, int(m.group(1)), int(m.group(3)), int(m.group(4))))
    return out


def walk_window(
    h: Hold,
    since: float,
    what: str,
    ref: tuple[float, float] | None = None,
    ref_start: list[tuple[float, int, int, int]] | None = None,
    timeout: float = 60,
) -> None:
    """The head walk that follows `since` (a start, or the end of a write): it ends, and the
    effect keeps its frames and control its loop while it runs. An [ft] line sums up the
    second before it, so only lines a whole second after the walk began count as its own.
    Frame reference: the window `ref` (a write: the seconds before it), or for a start the
    lines of a start without a walk at the same time after the restart (`ref_start`, offsets
    from that restart: a start's frames climb for its first seconds whatever runs). The
    longest loop gap of the same window outside the walk is logged too."""
    end = time.monotonic() + timeout
    t_begin = t_done = None
    while time.monotonic() < end and t_done is None:
        for at, x in h.con.lines:
            m = WALK.search(x) if at >= since else None
            if not m:
                continue
            if m.group(2) == "begins" and t_begin is None:
                t_begin = at
            elif m.group(2) != "begins" and t_begin is not None and at >= t_begin:
                t_done = at
        time.sleep(1)
    h.check(t_begin is not None and t_done is not None, f"the head walk after {what} ends")
    if t_begin is None or t_done is None:
        return
    w_from, w_to = t_begin + 1.0, max(t_done, t_begin + 1.0) + 1.0
    time.sleep(max(2.0, w_to - time.monotonic() + 1.5))
    if ref is not None:
        time.sleep(max(0.0, ref[1] - time.monotonic() + 1.5))
    during = ft_timed(h, w_from, w_to)
    # A gap longer than the time from the walk's begin line to the line that reports it began
    # before the walk: the write's last step (the whole-partition check) ends just before the
    # walk begins, and its gap is reported in the walk's first line. It counts as outside.
    before = [x for x in during if x[3] / 1000.0 > x[0] - t_begin]
    during = [x for x in during if x not in before]
    outside = [x for x in ft_timed(h, since, t_done + 15) if not w_from <= x[0] <= w_to] + before
    pairs = []  # (frames during, reference frames)
    if ref_start is not None:
        for at, fr, _, _ in during:
            near = min(ref_start, key=lambda y: abs(y[0] - (at - since)), default=None)
            if near is not None and abs(near[0] - (at - since)) <= 0.6:
                pairs.append((fr, near[1]))
    elif ref is not None:
        base = ft_timed(h, ref[0], ref[1])
        if base:
            rf = sorted(x[1] for x in base)[len(base) // 2]
            pairs = [(x[1], rf) for x in during]
    _log(
        f"WALK after {what}: {t_done - t_begin:.1f} s; [ft] during (s from begin, frames, ach, lp) "
        f"{[(round(x[0] - t_begin, 1), *x[1:]) for x in during]}; frames vs reference {pairs}; "
        f"longest loop gap of the same window outside the walk {max((x[3] for x in outside), default=None)} ms"
        f" (begun before the walk and reported in its lines: {[x[3] for x in before]})"
    )
    gap = max((x[3] for x in during), default=None)
    h.check(
        gap is not None and gap <= 500,
        f"control waits at most 500 ms during the walk after {what} ({gap} ms)",
    )
    if pairs:
        worst = min(pairs, key=lambda p: p[0] / max(p[1], 1))
        h.check(
            all(f >= rf * 0.9 for f, rf in pairs),
            f"the effect keeps its frame rate during the walk after {what} ({worst[0]} vs {worst[1]})",
        )
    else:
        h.check(
            False,
            f"frame rate during the walk after {what} measured ([ft] lines during: {len(during)})",
        )


def start_gap(h: Hold, since: float, what: str) -> list[tuple[float, int, int, int]]:
    """The longest loop gap in the first 30 s of a start (join, TLS), for comparison; its
    [ft] lines, as offsets from `since`."""
    time.sleep(max(0.0, since + 31 - time.monotonic()))
    w = ft_timed(h, since, since + 30)
    _log(
        f"START gaps {what}: longest {max((x[3] for x in w), default=None)} ms over {len(w)} [ft] lines"
    )
    return [(at - since, fr, ach, lp) for at, fr, ach, lp in w]


def phase_handover(h: Hold, a, r) -> None:
    """What the start and hand-over check changes: the start after a proven record reads no
    head (at most 50 ms more than with no record); the head walk after a write and after a
    start keeps the effect's frames and the control loop; an offer checks without stopping
    the loop; an update through the proven loader; after a cable install of a verifying
    loader the update goes on in the same request; with a damaged loader it is refused."""
    import ota_core as oc
    from hitl_led_timing import _setup

    good_m, good_s = a.signed_good
    base = [
        int(m.group(2))
        for _, x in h.con.lines
        for m in [JUDGED_START.search(x)]
        if m and m.group(1) == "0"
    ]
    older_first(h, a, r)
    # The effect running for everything that follows (it resumes at each start).
    port = h.tunnel()
    asyncio.run(
        _setup(
            f"wss://localhost:{port}/ws", base64.b64encode(open(a.fxb, "rb").read()).decode(), 64, 0
        )
    )
    time.sleep(8)
    # A start with no record, for comparison (join and TLS stalls without a record's walk;
    # if the lamp has an own-loader note, its walk is logged and kept apart).
    tn = time.monotonic()
    h.restart()
    h.con.ask("", core.LEASE.pattern, 90, since=tn)
    plain = start_gap(h, tn, "with no record")
    walks = [(at, x) for at, x in h.con.lines if at >= tn and WALK.search(x)]
    _log(f"START with no record: walk lines {[x for _, x in walks]}")
    h.check(not walks, "the start with no record walks no head (the frame reference for a start)")
    time.sleep(5)
    t0 = time.monotonic()
    h.write(good_m, good_s)
    walk_window(h, t0, "a write", ref=(t0 - 6, t0 - 0.5))
    h.update(a.app_ota, "an update proves the written loader, then installs through it")
    h.check(
        any("started here and reported back: proven" in x for _, x in h.con.lines),
        "the written loader is proven",
    )
    t1 = time.monotonic()
    h.restart()
    h.con.ask("SAFE", r"\[safe\] active=", 60, since=t1)
    m = h.con.ask("", JUDGED_START.pattern, 5, since=t1)
    ms = int(m.group(2)) if m else None
    b = min(base) if base else 0
    _log(
        f"START judge with a proven record: {ms} ms (stage {m.group(1) if m else '?'}); no record: {base} ms"
    )
    h.check(
        m is not None and m.group(1) == "3" and ms <= b + 50,
        f"a start with a proven record reads no head ({ms} ms, no record {b} ms)",
    )
    h.con.ask("", core.LEASE.pattern, 90, since=t1)
    walk_window(h, t1, "a start", ref_start=plain)
    start_gap(h, t1, "with a proven record")
    # An offer (the proven loader again: checked, "written already"), the loop measured.
    t2 = time.monotonic()
    st = asyncio.run(h._begin(good_m))
    t3 = time.monotonic()
    time.sleep(4)
    stat = h.status()
    before = ft_window(h, t2 - 6, t2 - 0.5)
    during = ft_window(h, t2 - 0.5, t3 + 1.5)
    _log(
        f"OFFER reply {t3 - t2:.2f} s ({st.state}/{st.error or '-'}); [ft] before {before}; during {during}"
    )
    h.check(stat is not None, "the control link answers right after the offer")
    gap = max((x[2] for x in during), default=None)
    h.check(
        gap is not None and gap <= 500,
        f"control waits at most 500 ms during the offer (longest loop gap {gap} ms)",
    )
    if before and during:
        ref = sorted(x[0] for x in before)[len(before) // 2]
        low = min(x[0] for x in during)
        h.check(
            low >= ref * 0.9,
            f"the effect keeps its frame rate during the offer ({low} vs {ref} fps)",
        )
    else:
        h.check(
            False,
            f"frame rate during the offer measured ([ft] lines: {len(before)} before, {len(during)} during)",
        )
    # An app update through the proven loader.
    h.update(a.app_ota, "an app update through the proven loader")
    # A damaged loader by cable: refused before the hand-over, the app keeps running.
    data = bytearray(open(a.old_loader, "rb").read())
    data[0x2000] ^= 0x5A
    with tempfile.TemporaryDirectory() as d:
        bad = os.path.join(d, "damaged_loader.bin")
        open(bad, "wb").write(bytes(data))
        cable_loader(h, r, bad, os.path.getsize(a.loader))
    h.con.ask("SAFE", r"\[safe\] active=0", 90)
    h.con.ask("", core.LEASE.pattern, 90, since=0)
    time.sleep(20)
    t4 = time.monotonic()
    try:
        asyncio.run(refused_push(h, a.app_ota))
        h.check(False, "an update over a damaged loader is refused before the hand-over")
    except oc.OtaError as e:
        h.check(
            e.code == "loader_unproven",
            f"an update over a damaged loader is refused before the hand-over ({e.code})",
        )
    h.check(
        not any("restarting into the loader" in x for at, x in h.con.lines if at >= t4),
        "no hand-over",
    )
    h.check(h.status() is not None, "the app keeps running")
    # A verifying loader by cable (the published 1.18.1, release key only): over the proven
    # record of the written one, the update goes on in the same request (the published,
    # release-signed 1.19.5 app; the lamp ends on it, the clean-up follows).
    cable_loader(h, r, a.old_loader, os.path.getsize(a.loader))
    h.con.ask("SAFE", r"\[safe\] active=0", 90)
    h.con.ask("", core.LEASE.pattern, 90, since=0)
    time.sleep(20)
    h.update(
        a.app_1195_ota, "after a cable install of a verifying loader the update goes on at once"
    )


def phase_stay(h: Hold, a, r) -> None:
    """A user's "restart into the updater" with a written loader not started here yet: the visit
    proves it and the lamp stays in the loader; nothing going on, it comes back by itself."""
    older_first(h, a, r)
    good_m, good_s = a.signed_good
    import ota_core as oc

    h.write(good_m, good_s)
    h.check(
        h.con.ask("", r"\[ldrw\] loader v\d+ written and verified", 30) is not None,
        "the loader is written and verified",
    )
    t0 = time.monotonic()
    st = asyncio.run(h._rpc(oc.client(ota_reboot=oc.pb.OtaReboot(target=1))))
    h.check(
        st.state == oc.REBOOTING and st.error == "proving_loader",
        f"restart into the updater with the loader unproven is taken ({st.error or 'no reason'})",
    )
    h.check(
        h.con.ask("", r"serving: .*ble=1 wifi=1", 120, since=t0) is not None,
        "the written loader starts with both radios",
    )
    h.check(
        h.con.ask("", r"returning to the app", 420, since=t0) is not None,
        "nothing going on, the loader gives the lamp back by itself",
    )
    h.check(
        h.con.ask("", r"\[ldrw\] restart into the updater with loader v\d+: proven", 120, since=t0)
        is not None,
        "back in the app: the stay proved the loader",
    )
    h.update(a.app_ota, "an update through the loader the stay proved")


PLAIN_FX = """uniform float level : 0.0 .. 1.0 = 0.5;
void update() {}
vec3 shade(Led led) { return vec3(level, led.pos.x, 0.2); }
"""
GOOD = re.compile(r"\[ldrw\] start counted good \((\d+) in a row\)")


def phase_plain(h: Hold, a, r) -> None:
    """ota_reboot target=APP on a running, proven lamp: a plain restart, a clean start."""
    import ota_core as oc
    from hitl_led_timing import _setup

    reboot = oc.client(ota_reboot=oc.pb.OtaReboot(target=oc.pb.OtaReboot.TARGET_APP))
    tp = time.monotonic()
    port = h.tunnel()
    # An effect with a uniform (the saved / live checks below need one).
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, "e.fx"), os.path.join(d, "e.fxb")
        with open(src, "w") as f:
            f.write(PLAIN_FX)
        subprocess.run([a.fx_compile, src, out], check=True, capture_output=True)
        with open(out, "rb") as f:
            fxb = base64.b64encode(f.read()).decode()
    asyncio.run(_setup(f"wss://localhost:{port}/ws", fxb, 64, 0))
    time.sleep(8)
    # Right after a start: not yet counted good, so no restart.
    t0 = time.monotonic()
    h.restart()
    h.con.ask("", core.LEASE.pattern, 90, since=t0)
    st = asyncio.run(h._rpc(reboot))
    early = time.monotonic() - t0
    h.check(
        st.state != oc.REBOOTING and st.error == "not_settled",
        f"refused {early:.0f} s into a start ({st.error or 'no reason'})",
    )
    time.sleep(3)
    h.check(
        not any("restarting (asked for)" in x for at, x in h.con.lines if at >= t0),
        "no restart when refused",
    )

    def uniform() -> tuple[int, float]:
        u = asyncio.run(
            h._rpc(oc.client(get_effect_uniforms=oc.pb.GetEffectUniforms()), "effect_uniforms")
        )
        v = next((x for x in u.current if x.value), None)
        if v is None:
            raise AssertionError(f"the effect reports no uniform value ({u})")
        return v.slot, v.value[0]

    def set_uniform(slot: int, value: float, commit: bool) -> None:
        sv = oc.pb.SetUniforms(values=[oc.pb.UniformValue(slot=slot, value=[value])], commit=commit)
        asyncio.run(h._rpc(oc.client(set_uniforms=sv), "playback_state"))

    slot, base = uniform()
    kept = None  # the value the look must come back with after each restart
    for i in range(3):
        t1 = time.monotonic()
        h.con.ask("", GOOD.pattern, 60, since=t0)
        m = [GOOD.search(x) for at, x in h.con.lines if at >= t0 and GOOD.search(x)]
        n = int(m[-1].group(1)) if m else None
        if i == 0:
            # A saved change, then a live one (commit=false): the restart keeps the saved one.
            kept = base + 0.125
            set_uniform(slot, kept, True)
            time.sleep(3)
            set_uniform(slot, base + 0.375, False)
        elif i == 1:
            # A saved change right before the restart (inside the 1.5 s the save waits): kept.
            kept = base + 0.25
            set_uniform(slot, kept, True)
        else:
            time.sleep(2)
        st = asyncio.run(h._rpc(reboot))
        h.check(
            st.state == oc.REBOOTING and not st.error,
            f"plain restart {i + 1} taken (good starts {n}; {st.error or 'no error'})",
        )
        t0 = time.monotonic()
        h.check(
            h.con.ask("", r"\[ota\] restarting \(asked for\)", 10, since=t1) is not None,
            f"plain restart {i + 1}: the app restarts",
        )
        h.check(
            h.con.ask("", r"reset_reason=\S*SW", 30, since=t1) is not None,
            f"plain restart {i + 1}: a software reset",
        )
        h.check(
            h.con.ask("", r"littlefs: restored /lfs/fx\.pb", 30, since=t1) is not None,
            f"plain restart {i + 1}: the effect resumes",
        )
        g = h.con.ask("", GOOD.pattern, 60, since=t0)
        h.check(
            g is not None and n is not None and int(g.group(1)) == n + 1,
            f"plain restart {i + 1}: the start counted good ({n} -> {g.group(1) if g else None})",
        )
        got = uniform()[1]
        h.check(
            abs(got - kept) < 1e-3,
            f"plain restart {i + 1}: the saved uniform is back, a live one is not ({got} want {kept})",
        )
    loader = [
        x
        for at, x in h.con.lines
        if at >= tp and ("restarting into the loader" in x or "serving:" in x)
    ]
    h.check(not loader, f"never through the loader ({loader[:2]})")
    good_m, good_s = a.signed_good
    # A loader write begun right after a plain restart was taken: the restart is dropped.
    time.sleep(2)
    t3 = time.monotonic()

    async def reboot_then_write():
        link = h.link()
        try:
            await link.open(time.monotonic() + 120)
            first = await oc.rpc(link, reboot)
            await oc.rpc(link, oc.client(ota_begin=oc.pb.OtaBegin(manifest=good_m)))
            return first
        finally:
            await link.close()

    st = asyncio.run(reboot_then_write())
    h.check(
        st.state == oc.REBOOTING, f"plain restart taken before a write ({st.error or 'no error'})"
    )
    h.check(
        h.con.ask("", r"\[ota\] restart dropped: a loader write began", 10, since=t3) is not None,
        "a loader write begun within the restart's 400 ms drops the restart",
    )
    asyncio.run(h._rpc(oc.client(ota_abort=oc.pb.OtaAbort())))
    # A loader write running: refused, then the write is called off.
    good_m, good_s = a.signed_good

    async def three():
        link = h.link()
        try:
            await link.open(time.monotonic() + 120)

            async def stop(off: int) -> bool:
                return off // RECORD >= 3

            return await oc.push_loader(link, good_m, good_s, interrupt=stop)
        finally:
            await link.close()

    time.sleep(2)
    asyncio.run(three())
    t2 = time.monotonic()
    st = asyncio.run(h._rpc(reboot))
    h.check(
        st.state != oc.REBOOTING and st.error == "loader_writing",
        f"refused while a loader write runs ({st.error or 'no reason'})",
    )
    asyncio.run(h._rpc(oc.client(ota_abort=oc.pb.OtaAbort())))
    time.sleep(3)
    h.check(
        not any("restarting" in x for at, x in h.con.lines if at >= t2),
        "no restart while the write ran",
    )


FACTORY_OFF = 0x10000  # firmware/loader/partitions_ota.csv: the loader (factory) partition
FACTORY_PROBE = 0x1000  # its first sector: block 0, the first one a write erases


def factory_digest(r, tag: str) -> str:
    """sha256 of the loader partition's first sector, read over USB (the console must be
    closed; esptool resets the board after it). "" if the read failed."""
    f = f"{r.tmp}/factory-{tag}.bin"
    p = r.ssh_serialized(
        f'esptool --chip esp32c6 -p "$HITL_TTY" --before {r.esptool_before} --after hard_reset '
        f"read_flash {FACTORY_OFF:#x} {FACTORY_PROBE:#x} {f} && sha256sum {f} && rm -f {f}",
        capture=True,
        timeout=120,
    )
    m = re.search(r"\b([0-9a-f]{64})\b", p.stdout or "")
    return m.group(1) if p.returncode == 0 and m else ""


def nothing_erased(before: str, after: str) -> tuple[bool, str]:
    """The loader's first sector is the same after a refused write as before it."""
    if not before or not after:
        return (
            False,
            f"factory sector not read (before {before[:12] or '?'}, after {after[:12] or '?'})",
        )
    return before == after, f"factory sector 0 {before[:12]} -> {after[:12]}"


def phase_full(h: Hold, a, r) -> None:
    good_m, _ = a.signed_good
    ssid, psk = r.wifi()
    with tempfile.TemporaryDirectory() as d:
        img = os.path.join(d, "nvs.bin")
        env = dict(os.environ, NVS_SSID=ssid, NVS_PSK=psk)
        subprocess.run(
            [sys.executable, a.nvs_full, img], check=True, env=env, capture_output=True, timeout=120
        )
        (remote,) = r.scp_to([img])
    con = h.con
    con.close()
    before = factory_digest(r, "before")
    r.ssh_serialized(
        f'esptool --chip esp32c6 -p "$HITL_TTY" --before {r.esptool_before} '
        f"--after hard_reset write_flash 0x9000 {remote} && rm -f {remote}",
        capture=True,
        timeout=120,
    )
    h.con = Console(r, None)
    h.ip = ""
    Hold.restarts += 1
    h.check(
        h.con.ask("WIFI", core.LEASE.pattern, 120) is not None, "Wi-Fi works with the store full"
    )
    time.sleep(25)
    h.begin_expect(good_m, "store_full", "a loader write with the store full does not begin")
    st = h.status()
    h.check(st is not None, "the lamp still answers")
    # Read over USB, not inferred from the console: the loader's first sector is unchanged.
    h.con.close()
    ok, why = nothing_erased(before, factory_digest(r, "after"))
    h.check(ok, f"nothing was erased ({why})")


def run(a) -> int:
    from hitl_client import Reservation
    from provision import wire_provision_dut

    os.environ["HITL_SERIAL_CAPTURE"] = "0"
    with tempfile.TemporaryDirectory() as d:
        a.signed_good = signed(a.ota_sign, a.key, a.loader, a.loader_version, d)
        a.signed_other = signed(a.ota_sign, a.key, a.loader_other, a.loader_version, d)
        a.signed_crash = signed(a.ota_sign, a.key, a.loader_crash, a.loader_version, d)
        if getattr(a, "return_loader", None):
            a.signed_return_plain = signed(a.ota_sign, a.key, a.return_loader, "1.19.5", d)
            a.signed_return = signed(
                a.ota_sign, a.key, a.return_loader, "1.19.5", d, ("--published",)
            )
    fails: list[str] = []
    stopped = False

    def _term(signum, _frame):
        raise SystemExit(f"stopped by signal {signum}")

    signal.signal(signal.SIGTERM, _term)  # a stop at the hold limit still restores the board
    for phase in a.phases:
        if stopped:
            fails.append(f"{phase}: not run (stopped)")
            continue
        with ExitStack() as stack:
            r = Reservation(
                server=a.server or None, owner=a.owner, sku="esp32c6", device=a.unit or None
            )
            try:
                r.acquire()
            except Exception as e:  # noqa: BLE001
                fails.append(f"{phase}: no board ({e!r})")
                continue
            stack.callback(r.release)
            helpers = ("mesh_serial_bridge.py",)
            try:
                r.scp_to([a.bundle, a.restore_bundle, *(os.path.join(HERE, f) for f in helpers)])
            except Exception as e:  # noqa: BLE001
                # Nothing flashed yet: the board is as it was given.
                fails.append(f"{phase}: copy to the rig failed ({e!r})")
                continue
            h = None
            try:
                fp = r.ssh_serialized(
                    f"HITL_FLASH_MONITOR=full hitl-flash {r.tmp}/{os.path.basename(a.bundle)} "
                    "--erase-fs --monitor --monitor-seconds 25",
                    capture=True,
                    timeout=300,
                )
                if fp.returncode != 0:
                    raise RuntimeError(f"flash rc={fp.returncode}")
                size = re.search(
                    r"(\d+)MB flash", (fp.stdout or "") + (getattr(fp, "stderr", None) or "")
                )
                _log(f"phase {phase} on {r._unit}, flash {size.group(1) if size else '?'} MB")
                wire_provision_dut(r, *r.wifi(), 60)
                con = Console(r, None)
                h = Hold(r, stack, con)
                stack.callback(lambda: h.con.close())
                # The console starts after the lamp got its address: restart it to see the
                # lease, or the tunnel has nowhere to go (as the safe-start gate does).
                h.restart()
                assert con.ask("SAFE", r"\[safe\] active=0", 60), "no console"
                assert con.ask("", core.LEASE.pattern, 90, since=0) is not None, "no address"
                if phase != "full":
                    h.proven_and_counted(a.app_ota)
                {
                    "write": lambda: phase_write(h, a, r),
                    "crash": lambda: phase_crash(h, a, r),
                    "full": lambda: phase_full(h, a, r),
                    "stay": lambda: phase_stay(h, a, r),
                    "return": lambda: phase_return(h, a, r),
                    "handover": lambda: phase_handover(h, a, r),
                    "plain": lambda: phase_plain(h, a, r),
                }[phase]()
            except (
                BaseException
            ) as e:  # noqa: BLE001 - a stop from outside too: the restore still runs
                (h.fails if h else fails).append(f"{phase}: {e!r}")
                stopped = stopped or not isinstance(e, Exception)
            finally:
                if h and a.out:
                    os.makedirs(a.out, exist_ok=True)
                    with open(os.path.join(a.out, f"serial-{phase}.log"), "w") as f:
                        f.write("\n".join(x for _, x in h.con.lines))
                if h:
                    try:
                        h.con.close()
                    except BaseException:  # noqa: BLE001
                        pass
                rb = os.path.basename(a.restore_bundle)
                ok = False
                for attempt in (1, 2):  # bounded: one retry, then reported, never a loop
                    try:
                        fp = r.ssh_serialized(
                            f"HITL_FLASH_MONITOR=full hitl-flash {r.tmp}/{rb} --erase-fs "
                            "--monitor --monitor-seconds 45",
                            capture=True,
                            timeout=300,
                        )
                        # 1.19.5 prints no version at boot: its identity line names the build.
                        out = (fp.stdout or "") + (getattr(fp, "stderr", None) or "")
                        ok = fp.returncode == 0 and bool(
                            re.search(rf"identity .*? build {re.escape(a.restore_build)}\b", out)
                        )
                        if not ok:
                            _log(f"[restore] output tail: {out[-600:]}")
                        _log(
                            f"[restore] {rb} (try {attempt}): rc={fp.returncode}, {a.restore_version} read back: {ok}"
                        )
                    except (
                        BaseException
                    ) as e:  # noqa: BLE001 - a stop mid-restore: the second try still runs
                        _log(f"[restore] {rb} (try {attempt}): {e!r}")
                        stopped = stopped or not isinstance(e, Exception)
                    if ok:
                        break
                if not ok:
                    fails.append(f"{phase}: restore to {a.restore_version} not confirmed")
                    _log(
                        f"CLEANUP INCOMPLETE {r._unit} phase {phase}: {a.restore_version} not read back"
                    )
                else:
                    _log(f"PUBLISHED BACK {r._unit} phase {phase}")
            fails += [f"{phase}: {x}" for x in (h.fails if h else [])]
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    _log(f"restarts over all phases: {Hold.restarts}")
    _log(f"RESULT {'FAIL ' + '; '.join(fails) if fails else 'PASS'}")
    return 1 if fails else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--phases", nargs="+", default=["write", "crash", "full", "stay"])
    ap.add_argument("--server", default=os.environ.get("HITL_SERVER"))
    ap.add_argument("--owner", default=os.environ.get("HITL_OWNER", "loader_write"))
    ap.add_argument("--unit", default=os.environ.get("HITL_DEVICE"))
    ap.add_argument("--out", default=os.environ.get("TEST_UNDECLARED_OUTPUTS_DIR"))
    for f in (
        "bundle",
        "app-ota",
        "loader",
        "loader-other",
        "loader-crash",
        "ota-sign",
        "key",
        "nvs-full",
        "restore-bundle",
    ):
        ap.add_argument(f"--{f}", required=True)
    # The return phase: an older published loader (put on by cable), the published 1.19.5 loader
    # (the return package, signed here with --published) and the published 1.19.5 app package.
    ap.add_argument("--old-loader")
    ap.add_argument("--return-loader")
    ap.add_argument("--app-1195-ota")
    ap.add_argument(
        "--fxb", default="_main/pi/hitl/harness/plasmaHueFixed.fxb"
    )  # the handover phase's effect
    ap.add_argument("--fx-compile", default="_main/fx_compiler/fx_compile")  # the plain phase
    ap.add_argument("--loader-version", default="1020000")
    ap.add_argument("--restore-version", default="1.19.5")
    ap.add_argument("--restore-build", default="5cace5a7")  # firmware-v1.19.5
    a = ap.parse_args()
    if "return" in a.phases and not (a.old_loader and a.return_loader and a.app_1195_ota):
        ap.error("the return phase needs --old-loader, --return-loader and --app-1195-ota")
    if "handover" in a.phases and not (a.old_loader and a.app_1195_ota):
        ap.error("the handover phase needs --old-loader and --app-1195-ota")
    a.fxb = _runfile(a.fxb) or a.fxb
    a.fx_compile = _runfile(a.fx_compile) or a.fx_compile
    for f in (
        "bundle",
        "app_ota",
        "loader",
        "loader_other",
        "loader_crash",
        "ota_sign",
        "key",
        "nvs_full",
        "restore_bundle",
    ):
        setattr(a, f, _runfile(getattr(a, f)) or getattr(a, f))
    return run(a)


if __name__ == "__main__":
    sys.exit(main())
