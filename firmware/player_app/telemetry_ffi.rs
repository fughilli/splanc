//! Telemetry pushes (proto SubscribeTelemetry): instead of polling get_sensors / get_audio /
//! get_board_power, the wss session asks for those replies at set rates and the loop task
//! pushes them over the same socket.
//!
//! - **Subscribe:** [`handle_subscribe`] (dispatch, under the player mutex) stores the
//!   clamped rates and answers telemetry_subscription with them. Only the wss session
//!   subscribes (BLE is too slow for it); all-zero rates end it.
//! - **Push:** every loop pass main.cpp asks [`lm_telemetry_build`] for each kind in turn
//!   (under the mutex), sends what it built outside the mutex with the best-effort
//!   `netstack_ws_send` (dropped, not queued, on a full send window), and reports the
//!   outcome to [`lm_telemetry_sent`]. A dropped push is retried on the next pass; an
//!   audio push advances its `since` only once sent, so no hop is lost to a drop (up to the
//!   64-hop history).
//! - **Raw audio:** with `pcm`, a fourth kind streams the microphone's samples (audio_pcm,
//!   up to 50 ms of samples each, as many per loop pass as are buffered). A dropped push is retried; samples the
//!   0.5 s ring loses meanwhile show as a gap in `first_sample`.
//! - **End:** [`lm_telemetry_tick`] clears the subscription when the wss session closes.
//!
//! All state is the loop task's (dispatch and the pump both run there).

use core::ptr::{addr_of, addr_of_mut};

use super::{client_arm, write_arm, CArm};

/// ServerMessage.telemetry_subscription / .beat_debug.
const ARM_TELEMETRY_SUBSCRIPTION: u32 = 87;
const ARM_BEAT_DEBUG: u32 = 89;

pub const KIND_SENSORS: u32 = 0;
pub const KIND_AUDIO: u32 = 1;
pub const KIND_POWER: u32 = 2;
pub const KIND_PCM: u32 = 3;
pub const KIND_BEAT: u32 = 4;
const KINDS: usize = 5;
/// Max pushes per second per kind (raw audio: on = 50).
const MAX_HZ: [u32; KINDS] = [30, 20, 10, 50, 10];

struct State {
    hz: [u32; KINDS],
    /// When each kind is next due (loop ms).
    due: [u32; KINDS],
    /// The audio push's since_seq, and the seq the last built push would advance it to.
    audio_since: u32,
    audio_pending: u32,
    /// The raw-audio tail the last built push would commit.
    pcm_pending: u32,
    wss_was_open: bool,
}

static mut S: State =
    State { hz: [0; KINDS], due: [0; KINDS], audio_since: 0, audio_pending: 0, pcm_pending: 0, wss_was_open: false };

/// Set the rates, starting or stopping the raw-sample stream to match. The rates set: raw
/// audio is 0 if the heap can't spare its ring.
fn set_rates(s: &mut State, mut g: [u32; KINDS]) -> [u32; KINDS] {
    let pcm = g[KIND_PCM as usize] > 0;
    if pcm != (s.hz[KIND_PCM as usize] > 0) {
        if !super::audio_ffi::pcm_enable(pcm) {
            g[KIND_PCM as usize] = 0;
        }
    }
    s.hz = g;
    g
}

fn period_ms(hz: u32) -> u32 {
    if hz == 0 {
        u32::MAX
    } else {
        1000 / hz
    }
}

/// The rates a request is granted: clamped, audio 0 without a microphone.
pub fn grant(req: [u32; KINDS], has_mic: bool) -> [u32; KINDS] {
    let mut g = [0u32; KINDS];
    for i in 0..KINDS {
        g[i] = req[i].min(MAX_HZ[i]);
    }
    if !has_mic {
        g[KIND_AUDIO as usize] = 0;
        g[KIND_PCM as usize] = 0;
    }
    g
}

/// subscribe_telemetry -> telemetry_subscription (the rates granted).
///
/// # Safety
/// Loop task (dispatch), player mutex held; `out` writable for `out_cap`.
pub(crate) unsafe fn handle_subscribe(frame: &[u8], now_ms: u32, out: *mut u8, out_cap: usize) -> i32 {
    let req = match client_arm(frame) {
        Some(CArm::SubscribeTelemetry(m)) => {
            [m.sensor_hz(), m.audio_hz(), m.power_hz(), if m.pcm() { 50 } else { 0 }, m.beat_hz()]
        }
        _ => [0; KINDS],
    };
    let wss = super::kiosk_ffi::current_src() == super::kiosk_ffi::SRC_WSS;
    let mut g = if wss { grant(req, super::audio_ffi::has_mic()) } else { [0; KINDS] };
    if !super::audio_ffi::MIC {
        g[KIND_BEAT as usize] = 0; // the beat's debug view is in the microphone boards' images
    }
    let s = &mut *addr_of_mut!(S);
    let g = set_rates(s, g);
    s.due = [now_ms; KINDS];
    s.audio_since = 0;
    s.audio_pending = 0;
    write_arm(out, out_cap, ARM_TELEMETRY_SUBSCRIPTION, |w| {
        w.uint(1, g[0] as u64);
        w.uint(2, g[1] as u64);
        w.uint(3, g[2] as u64);
        if g[3] > 0 {
            w.uint(4, 1);
        }
        w.uint(5, g[4] as u64);
    })
}

/// beat_debug from the node's published view (0 with no node yet).
///
/// # Safety
/// `out` writable for `cap`.
unsafe fn write_beat_debug(out: *mut u8, cap: usize) -> i32 {
    let Some((d, off)) = super::beat_ffi::debug_peek() else { return 0 };
    let (_, dropped) = super::beat_ffi::status();
    write_arm(out, cap, ARM_BEAT_DEBUG, |w| {
        let f = |w: &mut super::PbOut, field: u32, v: f32| {
            if v != 0.0 {
                w.fixed32(field, v.to_bits());
            }
        };
        w.uint(1, d.t as u64);
        w.uint(2, d.me as u64);
        w.uint(3, d.mesh as u64);
        w.uint(4, d.solo as u64);
        w.uint(5, d.mic as u64);
        w.uint(6, d.live_peers as u64);
        f(w, 7, d.consensus_bpm);
        f(w, 8, d.coherence);
        f(w, 9, d.own_bpm);
        f(w, 10, d.own_conf);
        f(w, 11, d.own_tc);
        f(w, 12, d.own_pc);
        f(w, 13, d.pool_bpm);
        f(w, 14, d.pool_conf);
        w.uint(15, d.pool_streams as u64);
        f(w, 16, d.ev_bpm);
        f(w, 17, d.ev_conf);
        f(w, 18, d.osc_bpm);
        f(w, 19, d.osc_conf);
        f(w, 20, d.out_bpm);
        f(w, 21, d.out_phase);
        w.uint(22, d.out_count as u64);
        f(w, 23, d.out_conf);
        w.uint(24, off as u64);
        w.uint(25, dropped as u64);
        let st = d.stats;
        for (field, v) in [
            (26, st.tx_onsets),
            (27, st.tx_models),
            (28, st.rx_models),
            (29, st.rx_onsets),
            (30, st.tx_dropped),
            (31, st.counter_jumps),
            (32, st.adoptions),
            (33, st.octave_switches),
            (34, st.clock_steps),
        ] {
            w.uint(field, v as u64);
        }
        for p in &d.peers[..d.n_peers as usize] {
            let mut tmp = [0u8; 64];
            let mut s = super::PbOut { buf: Some(&mut tmp), n: 0, ok: true };
            s.uint(1, p.node as u64);
            s.uint(2, p.age_ms as u64);
            f(&mut s, 3, p.osc_bpm);
            f(&mut s, 4, p.osc_conf);
            f(&mut s, 5, p.ev_bpm);
            f(&mut s, 6, p.ev_conf);
            // NaN (no phase to compare) is written as NaN: "unknown", not "in sync".
            s.fixed32(7, p.phase_diff.to_bits());
            s.uint(8, p.count_diff as i64 as u64);
            let n = s.n;
            w.bytes(35, &tmp[..n]);
        }
    })
}

/// Whether any push may be due (cheap, before taking the mutex).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_telemetry_active() -> bool {
    (*addr_of!(S)).hz.iter().any(|&h| h > 0)
}

/// Every loop pass: the subscription ends when the wss session closes.
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_telemetry_tick(wss_open: bool) {
    let s = &mut *addr_of_mut!(S);
    super::audio_ffi::pcm_reap();
    if s.wss_was_open && !wss_open {
        set_rates(s, [0; KINDS]);
    }
    s.wss_was_open = wss_open;
}

/// Build the push of `kind` into `out` if it is due: its length, 0 when nothing is due.
/// Report the send with [`lm_telemetry_sent`].
///
/// # Safety
/// Loop task, under the player mutex; `out` writable for `cap`.
#[no_mangle]
pub unsafe extern "C" fn lm_telemetry_build(kind: u32, now_ms: u32, out: *mut u8, cap: usize) -> i32 {
    let s = &mut *addr_of_mut!(S);
    let k = kind as usize;
    // Raw audio isn't paced: whatever is buffered goes (a loop pass can take 80 ms, longer
    // than one push holds); the pump calls it again while it builds.
    let paced = kind != KIND_PCM;
    if k >= KINDS || s.hz[k] == 0 || (paced && (now_ms.wrapping_sub(s.due[k]) as i32) < 0) {
        return 0;
    }
    let n = match kind {
        KIND_SENSORS => super::sensor_ffi::handle_get_sensors(out, cap),
        KIND_POWER => super::board_power_ffi::handle_get_board_power(out, cap),
        KIND_AUDIO => {
            let (n, seq) = super::audio_ffi::push_audio(s.audio_since, super::clock_ffi::raw_mono_us(), out, cap);
            s.audio_pending = seq;
            n
        }
        KIND_BEAT if super::audio_ffi::MIC => write_beat_debug(out, cap),
        KIND_PCM => {
            let (n, end) = super::audio_ffi::push_pcm(out, cap);
            s.pcm_pending = end;
            if n <= 0 {
                super::audio_ffi::pcm_commit(end);
            }
            n
        }
        _ => 0,
    };
    if n <= 0 {
        // Nothing to send (no new hop): look again next period.
        s.due[k] = now_ms.wrapping_add(period_ms(s.hz[k]));
        return 0;
    }
    n
}

/// The push of `kind` built last was sent (`ok`) or dropped on a full send window
/// (retried next pass).
///
/// # Safety
/// Loop task.
#[no_mangle]
pub unsafe extern "C" fn lm_telemetry_sent(kind: u32, now_ms: u32, ok: bool) {
    let s = &mut *addr_of_mut!(S);
    let k = kind as usize;
    if k >= KINDS || !ok {
        return;
    }
    if kind == KIND_AUDIO {
        s.audio_since = s.audio_pending;
    }
    if kind == KIND_PCM {
        super::audio_ffi::pcm_commit(s.pcm_pending);
    }
    // Next due one period after this one was due (catching up at most one period).
    let p = period_ms(s.hz[k]);
    let next = s.due[k].wrapping_add(p);
    s.due[k] = if (now_ms.wrapping_sub(next) as i32) > p as i32 { now_ms } else { next };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grant_clamps_and_drops_audio_without_a_mic() {
        assert_eq!(grant([100, 100, 100, 50, 99], true), [30, 20, 10, 50, 10]);
        assert_eq!(grant([20, 10, 4, 0, 4], true), [20, 10, 4, 0, 4]);
        assert_eq!(grant([20, 10, 4, 50, 4], false), [20, 0, 4, 0, 4]);
        assert_eq!(grant([0, 0, 0, 0, 0], true), [0, 0, 0, 0, 0]);
    }
}
