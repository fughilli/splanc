//! The brightness a lamp comes back with after a restart (#2256) through the C ABI, playing
//! main.cpp's part: a loop pass asks what is due and writes it (one NVS byte), a start hands
//! it back before anything renders. Counts the flash writes. (A kiosk visitor's change:
//! kiosk_visitor.rs; a schedule's: schedule.rs.)

use std::sync::{Mutex, MutexGuard};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_brightness_due, lm_brightness_restore, lm_brightness_stored, lm_brightness_u8, lm_fx_scene_frames,
    lm_player_handle, lm_player_init, lm_sched_apply,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;

/// The player is process-global: one lamp at a time.
static ONE: Mutex<()> = Mutex::new(());

struct Lamp {
    now: i64,
    /// NVS: outlives a power cut.
    nvs: u8,
    writes: u32,
    _one: MutexGuard<'static, ()>,
}

fn frame(level: f64, commit: Option<bool>, apply_at: Option<u32>) -> Vec<u8> {
    let mut b = pb::SetBrightness { r#brightness: level, ..Default::default() };
    if let Some(c) = commit {
        b.set_commit(c);
    }
    if let Some(at) = apply_at {
        b.set_apply_at_ms(at);
    }
    let env = pb::ClientMessage { r#msg: Some(CMsg::SetBrightness(b)) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 256>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

impl Lamp {
    fn new() -> Self {
        let one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut l = Lamp { now: 1_000, nvs: 0, writes: 0, _one: one };
        l.power_cut();
        l
    }

    /// Off and on again, with no chance to save: what a first frame would show.
    fn power_cut(&mut self) -> u8 {
        self.now = 1_000;
        lm_player_init(8);
        unsafe {
            assert_eq!(lm_brightness_restore(self.nvs), self.nvs != 0);
            lm_brightness_u8()
        }
    }

    fn handle(&mut self, f: &[u8]) {
        let mut out = vec![0u8; 4096];
        let n = unsafe { lm_player_handle(f.as_ptr(), f.len(), self.now, self.now, out.as_mut_ptr(), out.len()) };
        assert!(n > 0, "answered");
    }

    fn set(&mut self, level: f64) {
        self.handle(&frame(level, None, None));
    }

    fn for_now(&mut self, level: f64) {
        self.handle(&frame(level, Some(false), None));
    }

    /// Loop passes and frames for `ms`.
    fn run(&mut self, ms: i64) {
        let end = self.now + ms;
        while self.now < end {
            self.now += 10;
            unsafe {
                lm_sched_apply(self.now);
                let v = lm_brightness_due(self.now);
                if v != 0 {
                    self.nvs = v;
                    self.writes += 1;
                    lm_brightness_stored(v);
                }
            }
        }
    }
}

#[test]
fn a_dimmed_lamp_comes_back_dimmed() {
    let mut l = Lamp::new();
    assert_eq!(l.power_cut(), 255, "nothing stored: as before");
    l.set(0.4);
    l.run(6_000);
    assert_eq!((l.power_cut(), l.writes), (102, 1));
    // Left alone, and set to the same again: no more writes.
    l.run(60_000);
    l.set(0.4);
    l.run(60_000);
    assert_eq!((l.power_cut(), l.writes), (102, 1));
}

#[test]
fn a_slider_drag_is_one_write() {
    let mut l = Lamp::new();
    // 12 s of dragging down and up, a value every 60 ms, with a pause of 2 s on the way.
    for i in 0..200 {
        l.set(1.0 - f64::from(i % 100) / 110.0);
        l.run(if i == 120 { 2_000 } else { 60 });
    }
    l.set(0.3);
    assert_eq!(l.writes, 0, "not while it moves");
    l.run(60_000);
    assert_eq!((l.writes, l.nvs), (1, 77));
}

#[test]
fn a_power_cut_during_the_calibration_leaves_the_users_level() {
    let mut l = Lamp::new();
    l.set(0.5);
    l.run(6_000);
    l.for_now(0.0);
    l.run(120_000);
    assert_eq!(unsafe { lm_brightness_u8() }, 0, "dark while it measures");
    assert_eq!((l.power_cut(), l.writes), (128, 1));
    // Through to its end: the level comes back, with no write.
    l.for_now(0.0);
    l.run(120_000);
    l.for_now(0.5);
    l.run(60_000);
    assert_eq!((l.power_cut(), l.writes), (128, 1));
    // An app from before `commit` blanks it with a plain 0: never stored either.
    l.set(0.0);
    l.run(120_000);
    assert_eq!((l.power_cut(), l.writes), (128, 1));
}

#[test]
fn a_blink_is_never_stored() {
    let mut l = Lamp::new();
    l.set(0.2);
    l.run(6_000);
    for marked in [true, false] {
        for _ in 0..3 {
            for v in [0.05, 0.6] {
                if marked { l.for_now(v) } else { l.set(v) }
                l.run(350);
            }
        }
        if marked {
            // The connection drops mid-blink: the lamp shows 60 % until it restarts.
            l.run(60_000);
            assert_eq!(l.power_cut(), 51);
            l.for_now(0.2);
        } else {
            l.set(0.2);
        }
        l.run(60_000);
        assert_eq!((l.writes, l.nvs), (1, 51), "marked={marked}");
    }
}

#[test]
fn a_level_for_now_does_not_lose_the_users() {
    let mut l = Lamp::new();
    l.set(0.7);
    l.run(1_000);
    l.for_now(0.05); // "which lamp is this", a second after the user dimmed it
    l.run(350);
    l.for_now(0.7);
    l.run(6_000);
    assert_eq!((l.writes, l.nvs), (1, 179));
}

#[test]
fn never_dark_and_never_too_dim() {
    let mut l = Lamp::new();
    l.set(0.01);
    l.run(6_000);
    assert_eq!(unsafe { lm_brightness_u8() }, 3, "what the user asked for, while it runs");
    assert_eq!(l.power_cut(), 13, "5 %");
    // Dragged down to 0: neither 0 nor the dim value just before it.
    l.set(0.5);
    l.run(6_000);
    l.set(0.06);
    l.run(100);
    l.set(0.0);
    l.run(60_000);
    assert_eq!(l.power_cut(), 128);
}

#[test]
fn a_scheduled_one_counts_and_a_scheduled_blink_does_not() {
    let mut l = Lamp::new();
    // The shared time base starts at 0 here: apply_at is the lamp's own clock.
    let tb = pb::ClientMessage {
        r#msg: Some(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 0, ..Default::default() })),
    };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 256>::new());
    tb.encode(&mut enc).unwrap();
    l.handle(&enc.into_writer());
    l.handle(&frame(0.6, None, Some(2_000)));
    assert_eq!(unsafe { lm_brightness_u8() }, 255, "waits for its frame");
    l.run(10_000);
    assert_eq!((unsafe { lm_brightness_u8() }, l.nvs), (153, 153));
    let at = l.now as u32 + 500;
    l.handle(&frame(0.05, Some(false), Some(at)));
    l.run(10_000);
    assert_eq!((unsafe { lm_brightness_u8() }, l.nvs, l.writes), (13, 153, 1));
}

/// The commit flag of the set_brightness a member catching up is sent.
fn catch_up_commit() -> Option<bool> {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_fx_scene_frames(out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
    let mut o = 0;
    while o < n as usize {
        let len = usize::from(u16::from_be_bytes([out[o], out[o + 1]]));
        let mut m = pb::ClientMessage::default();
        m.decode_from_bytes(&out[o + 2..o + 2 + len]).unwrap();
        if let Some(CMsg::SetBrightness(b)) = m.r#msg {
            return b.commit().copied();
        }
        o += 2 + len;
    }
    panic!("no set_brightness");
}

#[test]
fn a_mesh_catch_up_says_whether_the_level_is_the_users() {
    let mut l = Lamp::new();
    assert_eq!(catch_up_commit(), Some(false), "nobody set one");
    l.set(0.4);
    assert_eq!(catch_up_commit(), None, "the user's");
    l.run(6_000);
    assert_eq!(catch_up_commit(), None);
    l.for_now(0.0);
    assert_eq!(catch_up_commit(), Some(false), "a calibration");
}
