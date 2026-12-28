import os
import re

import p4_tracker_bench_core
from p4_tracker_bench_core import read, verdict


def boot(placement, taken, pose_quiet, pose_loaded, fps_quiet, fps_loaded, locked=True, extra=""):
    before = 60000
    lines = [
        f"[tracker] task started on the synthetic tracker, stack 32768 B in {placement} "
        f"(internal RAM {before} -> {before - taken} B free)",
    ]
    if locked:
        lines.append("lh: tracking started (rms 120 urad)")

    def cpu(pose):
        return (
            f"[tracker] cpu 21.3% of a core: decode 0 x 0 us (max 0), imu 5000 x 40 (90), "
            f"light 1200 x 12.5 (60), pose 600 x {pose} ({pose * 3}); light 0.00 ms late (max 0.00); "
            "600 sweeps in 600 parts (streamed)"
        )

    def ft(fps):
        return f"[ft] r{fps}:9000/10000/12000 w{fps}:9000/10000/12000 dt20 fps=100 sl=0-0 ach=0 rl=0 st=0/0 lp=3"

    for _ in range(5):
        lines += [cpu(pose_quiet), ft(fps_quiet)]
    lines.append("[fs] console: saving to flash for 30 s")
    for _ in range(5):
        lines += [cpu(pose_loaded), ft(fps_loaded)]
    lines.append("[fs] flash load done: 590 saves queued")
    return "\n".join(lines) + extra


def test_the_firmwares_start_line_is_the_one_read_here():
    root = os.path.join(os.path.dirname(p4_tracker_bench_core.__file__), "../../..")
    with open(os.path.join(root, "firmware/p4/tracker/tracker_service.cpp"), encoding="utf-8") as f:
        fmt = re.search(r'printf\("(\[tracker\] task started[^"]*)\\n"', f.read())[1]
    values = iter([" on the synthetic tracker", "12288", "internal RAM", "73000", "60668"])
    r = read(re.sub(r"%[su]", lambda _: next(values), fmt))
    assert (r.stack, r.placement, r.internal_taken) == (12288, "internal RAM", 73000 - 60668)


def test_psram_as_fast_as_internal_passes():
    a = read(boot("internal RAM", 33200, 900, 950, 96, 95))
    b = read(boot("PSRAM", 400, 940, 1000, 96, 95))
    assert verdict(a, b) == []
    assert b.internal_taken == 400 and a.internal_taken == 33200
    assert b.quiet.pose == 940 and b.loaded.pose == 1000
    assert len(b.quiet.pose_us) == 3  # the first two lines of each window are left out
    assert b.loaded.frames == 95


def test_psram_clearly_slower_fails():
    a = read(boot("internal RAM", 33200, 900, 950, 96, 95))
    b = read(boot("PSRAM", 400, 1200, 1300, 96, 95))
    why = verdict(a, b)
    assert len(why) == 2 and "pose step takes 1200 us on PSRAM" in why[0]


def test_fewer_frames_fails():
    a = read(boot("internal RAM", 33200, 900, 950, 96, 95))
    b = read(boot("PSRAM", 400, 900, 950, 96, 90))
    assert verdict(a, b) == [
        "saving to flash: 90.0 frames/s with the stack in PSRAM, 95.0 in internal RAM"
    ]


def test_a_run_that_never_locked_or_crashed_fails():
    a = read(boot("internal RAM", 33200, 900, 950, 96, 95))
    b = read(
        boot(
            "PSRAM", 400, 900, 950, 96, 95, locked=False, extra="\nassert failed: spi_flash_disable"
        )
    )
    why = verdict(a, b)
    assert any("crashed" in w for w in why) and any("never locked" in w for w in why)


def test_the_wrong_placement_fails():
    a = read(boot("PSRAM", 400, 900, 950, 96, 95))
    b = read(boot("PSRAM", 400, 900, 950, 96, 95))
    assert verdict(a, b) == ["the internal RAM run: the task did not start there (PSRAM)"]


def test_a_boot_cut_at_its_start_line_still_reads():
    """The harness cuts the serial log at "task started on ...": the piece starts there,
    without the line's timestamp and "[tracker] " prefix (the run of 2026-12-26 read none)."""
    piece = boot("PSRAM", 372, 3800, 3700, 31, 7).split("[tracker] ", 1)[1]
    r = read(piece)
    assert r.placement == "PSRAM" and r.internal_taken == 372


def test_the_next_boot_is_not_counted():
    """Lines after the load (the next boot: no tracker, faster frames) stay out of the run."""
    after = "\n" + "\n".join(
        "[ft] r63:9000/10000/12000 w63:9000/10000/12000 dt20 fps=100 sl=0-0 ach=0 rl=0 st=0/0 lp=3"
        for _ in range(20)
    )
    r = read(boot("PSRAM", 372, 3800, 3700, 31, 7, extra=after))
    assert max(r.quiet.fps) == 31


def test_pairs_verdict():
    from p4_tracker_bench_core import verdict_pairs

    def run(stack, fps):
        return read(
            boot("internal RAM", stack, 3800, 3700, fps, 6).replace(
                "stack 32768 B", f"stack {stack} B"
            )
        )

    same = [(run(12288, f), run(32768, f + d)) for f, d in [(39, 0), (36, 1), (35, -1), (38, 0)]]
    v = verdict_pairs(same)
    assert v.why == [] and "4 pairs" in v.summary
    worse = [(run(12288, f - 3), run(32768, f)) for f in (39, 36, 35, 38)]
    assert any("may cost" in w for w in verdict_pairs(worse).why)
    noisy = [(run(12288, 30), run(32768, 39)), (run(12288, 39), run(32768, 30))]
    assert any("may cost" in w for w in verdict_pairs(noisy).why)


def test_pair_order_alternates_the_first_mode():
    from p4_tracker_bench_core import pair_order

    assert pair_order(3) == [
        *("INTERNAL", "INTERNAL32"),
        *("INTERNAL32", "INTERNAL"),
        *("INTERNAL", "INTERNAL32"),
    ]


def test_the_start_check():
    from p4_tracker_bench_core import verdict_start

    def run(stack, **kw):
        log = boot("internal RAM", 13176, 3800, 3700, 28, 6, **kw)
        return read(log.replace("stack 32768 B", f"stack {stack} B"))

    assert verdict_start(run(12288)) == []
    assert "not started in internal RAM" in verdict_start(run(32768))[0]
    assert "not started" in verdict_start(read("[tracker] internal RAM short: tracker off"))[0]
    assert "never locked" in verdict_start(run(12288, locked=False))[0]
    crashed = run(12288).__class__(**{**vars(run(12288)), "panic": "abort() was called"})
    assert "crashed" in verdict_start(crashed)[0]
