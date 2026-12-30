//! The bench's synthetic tracker (lh_synth.rs) is a tracker the kernel locks onto: the f32
//! kernel, configured as lh_p4.rs configures it, starts tracking within 8 s of its inputs
//! (two OOTX frames at most: a station's identity comes one bit per cycle, ~3 s a frame)
//! and then follows the circle to within 2 cm, with poses coming at the sweep rate. A P4 bench run on it (pi/hitl/harness/hitl_p4_tracker_bench.py) measures a
//! kernel at work, not one idling for lack of a lock.

use lh_kernel::kernel::{run_job, Event, Input, Kernel, KernelConfig};
use lh_synth::{Synth, TPS};

fn p4_config() -> KernelConfig {
    let mut cfg = KernelConfig { start_interval: 0.05, ..KernelConfig::default() };
    cfg.timing.stream_sweeps = true;
    cfg.catchup_per_input = 4;
    cfg
}

#[test]
fn kernel_locks_and_follows_the_synthetic_tracker() {
    let mut s = Synth::new();
    let mut k = Kernel::new(p4_config());
    let mut ev = Vec::new();
    for i in s.setup() {
        k.push(i, &mut ev);
    }
    let mut started_at = None;
    let mut poses_after_lock = 0u32;
    let mut worst_mm: f32 = 0.0;
    let mut ins = Vec::new();
    // 16 s of device time, 1 ms at a time (the P4 task's pace).
    for ms in 1..=16_000u64 {
        let ticks = ms * TPS / 1000;
        ins.clear();
        s.run_until(ticks, &mut ins);
        for i in ins.drain(..) {
            k.push(i, &mut ev);
            for e in ev.drain(..).collect::<Vec<_>>() {
                match e {
                    Event::TrackingStarted { .. } => {
                        started_at.get_or_insert(ms);
                    }
                    Event::Pose { world_from_head, speculative: false, .. } if started_at.is_some() => {
                        // Judged a second after the lock: a fresh solve may settle first.
                        if ms > started_at.unwrap() + 1000 {
                            let truth = s.truth(ticks);
                            let err = world_from_head.pos.sub(truth.pos).norm() * 1e3;
                            worst_mm = worst_mm.max(err);
                            poses_after_lock += 1;
                        }
                    }
                    Event::Solve(job) => k.push(Input::Solved(run_job(job)), &mut ev),
                    _ => {}
                }
            }
        }
    }
    let started = started_at.expect("the kernel never started tracking the synthetic tracker");
    assert!(started < 8000, "tracking started only after {started} ms");
    let secs = (16_000 - started - 1000) as f32 / 1000.0;
    assert!(poses_after_lock as f32 / secs > 50.0, "{poses_after_lock} poses in {secs} s after the lock");
    assert!(worst_mm < 20.0, "pose off the circle by {worst_mm:.1} mm");
    println!("locked at {started} ms; {poses_after_lock} poses in {secs} s, worst {worst_mm:.1} mm");
}
