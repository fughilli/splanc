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
