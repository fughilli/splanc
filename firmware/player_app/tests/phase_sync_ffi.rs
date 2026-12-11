//! D-684 through the C ABI render loop (main.cpp: lm_fx_clock, lm_fx_update,
//! lm_fx_shade): a fixture that runs a `phase_sync()` effect from the show's
//! start and one that boots an hour in — on its own clock first, then given
//! the room's time base — light the same colour at every common instant.
//!
//! The FFI state is process-global (one player, as on the device): the two
//! fixtures run one after the other, the first one's colours recorded. Own
//! binary, one test.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_clear, lm_fx_clock, lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_handle,
    lm_player_init, time_base_ticks,
};
use micropb::{MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;

fn handle(msg: CMsg) {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
    env.encode(&mut enc).unwrap();
    let frame = enc.into_writer().to_vec();
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "handle returned {n}");
}

// The phase's top 24 bits, 8 per channel (exact: ph is k / 2^24).
const SRC: &str = "state float ph;\n\
    void update() { phase_sync(ph, 0.37); }\n\
    vec3 shade(Led led) { return vec3(fract(ph * 65536.0), fract(ph * 256.0), ph); }\n";

const EPOCH: i64 = 7_000; // device ms at the show's epoch
const JOIN: i64 = EPOCH + 3_600_000; // an hour in
const END: i64 = JOIN + 60_000;

/// Device ms of `fps` frames a second over [from, to), exact on whole seconds.
fn times(fps: i64, from: i64, to: i64) -> Vec<i64> {
    (from * fps / 1000..).map(|k| k * 1000 / fps).skip_while(|&t| t < from).take_while(|&t| t < to).collect()
}

struct Loop {
    last: Option<i64>,
    frame: u32,
}

impl Loop {
    /// One render-loop frame at device time `now`; the LED's colour.
    fn frame(&mut self, now: i64) -> [u8; 3] {
        let wall = self.last.map_or(33, |l| (now - l) as u32);
        self.last = Some(now);
        let (mut t, mut dt) = (0.0f32, wall as f32 / 1000.0);
        unsafe { lm_fx_clock(now, wall, &mut t, &mut dt) };
        assert!(unsafe { lm_fx_update(t, dt, self.frame, 1) });
        self.frame += 1;
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
        rgb
    }
}

fn load() {
    unsafe { lm_fx_clear() };
    let fxb = ledmapper_fx_compiler::compile(SRC).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
}

#[test]
fn a_fixture_that_boots_an_hour_in_lights_what_the_early_one_does() {
    lm_player_init(1);
    assert_eq!(time_base_ticks(-5), 0);
    assert_eq!(time_base_ticks(1_000), 65_536);
    // A day: past the 2^32 wrap (65536 s).
    assert_eq!(time_base_ticks(86_400_000), (86_400u64 * 65_536) as u32);

    // The early fixture: the time base is set, then the effect starts with the
    // show and runs at 30 fps for an hour and a minute.
    handle(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: EPOCH, ..Default::default() }));
    load();
    let mut early = Loop { last: None, frame: 0 };
    let mut seen = Vec::new();
    for t in times(30, EPOCH - 1_000, END + 1) {
        let c = early.frame(t);
        if t >= JOIN && (t - EPOCH) % 1_000 == 0 {
            seen.push((t, c));
        }
    }
    assert_eq!(seen.len(), 61);
    assert!(seen.windows(2).any(|w| w[0].1 != w[1].1), "the phase moves");

    // The late fixture: reboots (no time base), loads the effect from flash and
    // renders on its own clock for a few seconds, then the room's time base
    // arrives; it renders at 24 fps.
    handle(CMsg::SetTimeBase(pb::SetTimeBase { r#clear: true, ..Default::default() }));
    load();
    let mut late = Loop { last: None, frame: 0 };
    for t in times(24, JOIN - 4_000, JOIN) {
        late.frame(t);
    }
    handle(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: EPOCH, ..Default::default() }));
    let mut it = seen.iter();
    let mut matched = 0;
    for t in times(24, JOIN, END + 1) {
        let c = late.frame(t);
        if (t - EPOCH) % 1_000 == 0 {
            let &(te, ce) = it.next().unwrap();
            assert_eq!(te, t);
            assert_eq!(c, ce, "late {c:?} != early {ce:?} at {} ms into the show", t - EPOCH);
            matched += 1;
        }
    }
    assert_eq!(matched, 61);
}
