//! What the user sets wins (clock_ffi.rs "what the user decided"), through the C ABI: a picked
//! time and zone against the app's own sync and other automatic sources, over a restart, back to
//! automatic, and decisions that come over the mesh.
//!
//! One test function: the clock is process-global state, like the firmware's.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{
    lm_clock_boot, lm_clock_mesh, lm_clock_save, lm_clock_test_reset, lm_clock_test_set_mono_us,
    lm_clock_tick, lm_clock_tz_record, lm_clock_user_get, lm_clock_user_mesh, lm_clock_wall_get,
    TZ_RECORD_MAX,
};
use ledmapper_player_ffi::lm_player_handle;
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

/// 2026-11-25T08:00:00Z, ms.
const T0_MS: i64 = 1_795_593_600_000;
/// This lamp's id in the mesh, and another's.
const ME: u16 = 0x1001;
const OTHER: u32 = 0x1002;
/// Stamps: the count, and the lamp.
const fn here(n: u32) -> u32 {
    n << 16 | ME as u32
}
const HOUR: i64 = 3_600_000;
const CET: &str = "CET-1CEST,M3.5.0,M10.5.0/3";
const EST: &str = "EST5EDT,M3.2.0,M11.1.0";

fn frame_of(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 1024>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

/// Sends at device ms `now_ms` (the fake esp_timer reads the same instant, µs)
fn send(msg: CMsg, now_ms: i64) -> pb::ClockState {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let frame = frame_of(msg);
    let mut out = vec![0u8; 1024];
    let n = unsafe {
        lm_player_handle(
            frame.as_ptr(),
            frame.len(),
            now_ms,
            now_ms,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0, "handle returned {n}");
    let mut reply = pb::ServerMessage::default();
    reply
        .decode_from_bytes(&out[..n as usize])
        .expect("reply decodes");
    match reply.r#msg {
        Some(SMsg::ClockState(s)) => s,
        other => panic!("clock_state expected, got {other:?}"),
    }
}

fn get(now_ms: i64) -> pb::ClockState {
    send(CMsg::GetClock(pb::GetClock::default()), now_ms)
}

fn set(
    unix_ms: i64,
    at: Option<i64>,
    err_ms: u32,
    by: pb::WallClockPusher,
    tz: Option<&str>,
) -> CMsg {
    let mut m = pb::SetWallClock {
        unix_ms,
        err_ms,
        r#pushed_by: by,
        ..Default::default()
    };
    if let Some(a) = at {
        m.set_at_device_ms(a);
    }
    if let Some(t) = tz {
        m.set_tz(micropb::heapless::String::try_from(t).unwrap());
    }
    CMsg::SetWallClock(m)
}

fn user() -> [u32; 4] {
    let mut u = [9u32; 4];
    unsafe { lm_clock_user_get(ME, u.as_mut_ptr()) };
    u
}

/// The error the mesh is told.
fn told_err() -> i64 {
    let (mut unix, mut at, mut err, mut source) = (0i64, 0i64, 0i64, 0u8);
    assert_eq!(unsafe { lm_clock_wall_get(&mut unix, &mut at, &mut err, &mut source) }, 1);
    err
}
const LEFT: i64 = 1 << 31;

fn automatic() -> CMsg {
    let mut m = pb::SetClockConfig::default();
    m.set_ntp_enabled(true);
    CMsg::SetClockConfig(m)
}

#[test]
fn what_the_user_sets_wins() {
    use pb::ClockSetResult as R;
    use pb::WallClockPusher as P;
    let mut carry = [0u8; 28];
    let mut now: i64 = 5_000;
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    unsafe { lm_clock_boot(carry.as_ptr(), false, core::ptr::null(), 0) };

    // The app's sync is no decision.
    let st = send(set(T0_MS, Some(now), 21, P::App, Some(EST)), now);
    assert_eq!((st.r#last_set, st.r#tz.as_str()), (R::Accepted, EST));
    assert_eq!(user(), [0; 4]);

    // The user sets both, two hours off: one decision, one stamp.
    now += 1_000;
    let picked = T0_MS + 2 * HOUR;
    let st = send(set(picked, Some(now), 40, P::Manual, Some(CET)), now);
    assert_eq!((st.r#last_set, st.r#unix_ms, st.r#tz.as_str()), (R::Accepted, picked, CET));
    let at = here(1);
    assert_eq!(user(), [1, at, 1, at]);

    // Another phone's sync, with the true time, its own zone and a smaller error: neither moves,
    // not even hours later, when the picked time's error has grown.
    for h in [0, 1, 12] {
        let t = now + 1_000 + h * HOUR;
        let st = send(set(T0_MS + t - now, Some(t), 1, P::App, Some(EST)), t);
        assert_eq!(st.r#unix_ms, picked + t - now, "{h} h");
        assert_eq!(st.r#tz.as_str(), CET);
        assert_ne!(st.r#last_set, R::Accepted);
    }
    now += 12 * HOUR + 1_000;
    let shown = picked + 12 * HOUR + 1_000;

    // An automatic time that agrees keeps it right.
    let st = send(set(shown + 300, Some(now), 1, P::App, None), now);
    assert_eq!(st.r#last_set, R::Accepted);

    // A restart keeps the time, the zone and the decision.
    unsafe { lm_clock_tick(carry.as_mut_ptr()) };
    unsafe { lm_clock_save(carry.as_mut_ptr()) };
    let mut rec = [0u8; TZ_RECORD_MAX];
    let n = unsafe { lm_clock_tz_record(rec.as_mut_ptr()) };
    unsafe { lm_clock_test_reset() };
    unsafe { lm_clock_test_set_mono_us(0) };
    assert!(unsafe { lm_clock_boot(carry.as_ptr(), true, rec.as_ptr(), n) });
    now = 1_000;
    assert_eq!(user(), [1, at, 1, at]);
    let st = send(set(T0_MS, Some(now), 1, P::App, Some(EST)), now);
    assert!((st.r#unix_ms - shown).abs() < 5_000, "{}", st.r#unix_ms - shown);
    assert_eq!(st.r#tz.as_str(), CET);

    // A round asked for with network time off changes nothing (settings can come with one).
    let mut m = pb::SetClockConfig::default();
    m.set_ntp_enabled(false);
    m.r#sync_now = true;
    send(CMsg::SetClockConfig(m), now);
    assert_eq!(user(), [1, at, 1, at]);

    // Network time switched on: back to the automatic time and zone, a later decision. The clock
    // runs on until an automatic time comes, and takes that whatever its error.
    let st = send(automatic(), now);
    assert!(st.r#valid);
    assert_eq!(user(), [2, here(2), 2, here(2)]);
    // What it runs on until then is no automatic time for the mesh either.
    assert!(told_err() >= LEFT);
    let st = send(set(T0_MS, Some(now), 900, P::App, Some(EST)), now);
    assert_eq!((st.r#last_set, st.r#unix_ms, st.r#tz.as_str()), (R::Accepted, T0_MS, EST));

    assert!(told_err() < LEFT);

    // A zone picked again.
    let st = send(set(0, None, 0, P::Manual, Some(CET)), now);
    assert_eq!((st.r#unix_ms, st.r#tz.as_str()), (T0_MS, CET));
    let at = here(3);
    assert_eq!(user(), [2, here(2), 1, at]);

    // Picked on another lamp: in force at once though less certain, and it holds.
    now += 1_000;
    let far = T0_MS + 5 * HOUR;
    let wml = (far - now) * 1000;
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    unsafe { lm_clock_user_mesh([1, 9 << 16 | OTHER, 1, at].as_ptr(), true, wml, 3_000_000) };
    assert_eq!(unsafe { lm_clock_tick(carry.as_mut_ptr()) } & 1, 1, "to be stored");
    let st = get(now);
    assert_eq!((st.r#unix_ms, st.r#source), (far, pb::ClockSource::Mesh));
    let st = send(set(T0_MS, Some(now), 1, P::App, None), now);
    assert_eq!(st.r#unix_ms, far);
    // The mesh's next records go on with it.
    now += 1_000;
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    unsafe { lm_clock_mesh(wml, 0, i64::MIN, 20_000, 3, 0x1002, false) };
    assert_eq!(get(now).r#unix_ms, far + 1_000);

    // The user sets the time back by two days: still the later decision, whatever the time says.
    let st = send(set(T0_MS - 48 * HOUR, Some(now), 40, P::Manual, None), now);
    assert_eq!(st.r#unix_ms, T0_MS - 48 * HOUR);
    assert_eq!(user(), [1, here(10), 1, at]);

    // And back by an hour again.
    now += 1_000;
    let st = send(set(T0_MS - 49 * HOUR, Some(now), 40, P::Manual, None), now);
    assert_eq!(st.r#unix_ms, T0_MS - 49 * HOUR);
    assert_eq!(user(), [1, here(11), 1, at]);

    // Automatic again, said on another lamp: this one's clock runs on, on its own time, until an
    // automatic one comes; here with the mesh's record, less certain than the picked time.
    let was = get(now).r#unix_ms;
    unsafe { lm_clock_user_mesh([2, 12 << 16 | OTHER, 1, at].as_ptr(), true, wml, 1_000) };
    assert_eq!(get(now).r#unix_ms, was);
    // The other lamp has none yet: its record is the time picked before, and moves nothing.
    // (HITL, 2026-12-28: taken for the automatic one, it kept the app's sync out.)
    now += 1_000;
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    unsafe { lm_clock_mesh(wml, 0, i64::MIN, LEFT + 40, 8, 0x1002, false) };
    assert_eq!(get(now).r#unix_ms, was + 1_000);
    assert!(told_err() >= LEFT);
    // A restart now carries it over as what it is.
    unsafe { lm_clock_tick(carry.as_mut_ptr()) };
    let n = unsafe { lm_clock_tz_record(rec.as_mut_ptr()) };
    unsafe { lm_clock_test_reset() };
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    assert!(unsafe { lm_clock_boot(carry.as_ptr(), true, rec.as_ptr(), n) });
    assert_eq!(user(), [2, 12 << 16 | OTHER, 1, at]);
    assert!(told_err() >= LEFT);
    now += 1_000;
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    unsafe { lm_clock_mesh((T0_MS - now) * 1000, 0, i64::MIN, 900_000, 9, 0x1002, false) };
    assert_eq!(get(now).r#unix_ms, T0_MS);

    assert!(told_err() < LEFT);

    // One more, and power lost: the picked time is gone, and with it the decision; the zone stays.
    send(set(T0_MS - 49 * HOUR, Some(now), 40, P::Manual, None), now);
    assert_eq!(user(), [1, here(13), 1, at]);
    let n = unsafe { lm_clock_tz_record(rec.as_mut_ptr()) };
    unsafe { lm_clock_test_reset() };
    unsafe { lm_clock_boot(carry.as_ptr(), false, rec.as_ptr(), n) };
    assert_eq!(user(), [0, here(13), 1, at]);
    let st = send(set(T0_MS, Some(now), 21, P::App, Some(EST)), now);
    assert_eq!((st.r#last_set, st.r#unix_ms, st.r#tz.as_str()), (R::Accepted, T0_MS, CET));

    // A lamp without any time takes even what was left on another, and gives it up for the app's.
    unsafe { lm_clock_test_reset() };
    unsafe { lm_clock_boot(carry.as_ptr(), false, rec.as_ptr(), n) };
    unsafe { lm_clock_mesh((far - now) * 1000, 0, i64::MIN, LEFT, 10, 0x1002, false) };
    assert_eq!(get(now).r#unix_ms, far);
    let st = send(set(T0_MS, Some(now), 900, P::App, None), now);
    assert_eq!((st.r#last_set, st.r#unix_ms), (R::Accepted, T0_MS));

    // The next choice counts on from the lost one: another lamp may still have that.
    let st = send(set(T0_MS - HOUR, Some(now), 40, P::Manual, None), now);
    assert_eq!(st.r#unix_ms, T0_MS - HOUR);
    assert_eq!(user(), [1, here(14), 1, at]);
}
