//! Board power (splanc.mini, hardware/splanc.mini/bringup/notes.md): the protocol side
//! of set_board_power / get_board_power.
//!
//! The board's ELECTRICAL power (the LED supply rail's 5 / 12 V setpoint, the output
//! ports' eFuses, the Qwiic switch, the USB PD input) is owned by the C++ board driver
//! (mini_board.cpp), which runs its own task; this module only decodes the request,
//! calls the driver's two C entry points and encodes the state it reports. Boards
//! without the driver link stubs that report `supported = 0` and refuse every change.

use super::{client_arm, write_arm, CArm, PbOut};

/// ServerMessage arm of the reply (board_power_state = 78).
const ARM_BOARD_POWER_STATE: u32 = 78;

/// mini_board.h `LmBoardPower` (same layout).
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct LmBoardPower {
    pub supported: u8,
    pub rail_want_12v: u8,
    pub rail_sel_12v: u8,
    pub rail_state: u8,
    pub rail_fault: u8,
    pub pd: u8,
    pub port_want: u8,
    pub qwiic_on: u8,
    pub port_state: [u8; 2],
    pub port_en: [u8; 2],
    pub failsafe: u8,
    pub ina_ok: u8,
    pub hold_12v: u8,
    pub limit_q8: u16,
    pub contract_mv: u32,
    pub contract_ma: u32,
    pub rail_mv: u32,
    pub rail_ma: i32,
    pub port_mv: [u32; 2],
    pub port_ma: [i32; 2],
    pub port_trips: [u32; 2],
    pub budget_total_ma: u32,
    pub budget_port_ma: u32,
    pub qwiic_mv: u32,
    pub qwiic_ma: i32,
    pub temp_mdeg: i32,
    pub i2c_errors: u32,
    pub t_ms: u32,
}
const _: () = assert!(core::mem::size_of::<LmBoardPower>() == 88);

/// lm_board_power_set's refusals (mini_board.h LM_BP_*).
pub fn refusal_name(code: i32) -> &'static str {
    match code {
        0 => "",
        -1 => "unsupported",
        -2 => "bad_value",
        _ => "error",
    }
}

/// mini_board.h `Hold12`: the ports are held off, and a stored 12 V isn't driven. The rail's state
/// and fault as reported then.
pub fn hold_12v_names(h: u8) -> Option<(&'static str, &'static str)> {
    match h {
        1 => Some(("waiting", "12v_resets")),
        2 => Some(("fault", "12v_resets")),
        3 => Some(("waiting", "12v_port_not_off")),
        4 => Some(("fault", "resets")),
        _ => None,
    }
}

/// lm_mini::Rail::State.
pub fn rail_state_name(s: u8) -> &'static str {
    match s {
        0 => "boot",
        1 => "draining",
        2 => "settling",
        3 => "ready",
        4 => "fault",
        _ => "unknown",
    }
}

/// lm_mini::Rail::Fault.
pub fn rail_fault_name(f: u8) -> &'static str {
    match f {
        0 => "",
        1 => "no_settle",
        2 => "under",
        3 => "over",
        _ => "unknown",
    }
}

/// lm_mini::Port::State.
pub fn port_state_name(s: u8) -> &'static str {
    match s {
        0 => "off",
        1 => "ramping",
        2 => "on",
        3 => "backoff",
        4 => "lockout",
        _ => "unknown",
    }
}

#[cfg(not(feature = "host_store"))]
extern "C" {
    fn lm_board_power_get(out: *mut LmBoardPower);
    fn lm_board_power_set(rail_mv: i32, port_mask: i32, qwiic: i32, clear: i32) -> i32;
}

// Host builds (the player_ffi tests) have no board driver: a board without switchable
// power, like every non-Mini player.
#[cfg(feature = "host_store")]
unsafe fn lm_board_power_get(out: *mut LmBoardPower) {
    if !out.is_null() {
        *out = LmBoardPower::default();
    }
}
#[cfg(feature = "host_store")]
unsafe fn lm_board_power_set(_: i32, _: i32, _: i32, _: i32) -> i32 {
    -1
}

fn int(w: &mut PbOut, f: u32, v: i64) {
    if v != 0 {
        // int32: negative values as their 64-bit two's complement (proto varint).
        w.uint(f, v as u64)
    }
}

fn write_state(w: &mut PbOut, p: &LmBoardPower, refused: &str) {
    int(w, 1, p.supported as i64);
    if p.supported != 0 {
        int(w, 2, if p.rail_want_12v != 0 { 12000 } else { 5000 });
        int(w, 3, if p.rail_sel_12v != 0 { 12000 } else { 5000 });
        let (state, fault) = hold_12v_names(p.hold_12v)
            .unwrap_or((rail_state_name(p.rail_state), rail_fault_name(p.rail_fault)));
        w.bytes(4, state.as_bytes());
        if !fault.is_empty() {
            w.bytes(5, fault.as_bytes());
        }
        int(w, 6, p.rail_mv as i64);
        int(w, 7, p.rail_ma as i64);
        for i in 0..2 {
            let mut tmp = [0u8; 48];
            let n = {
                let mut q = PbOut { buf: Some(&mut tmp), n: 0, ok: true };
                int(&mut q, 1, ((p.port_want >> i) & 1) as i64);
                q.bytes(2, port_state_name(p.port_state[i]).as_bytes());
                int(&mut q, 3, p.port_en[i] as i64);
                int(&mut q, 4, p.port_mv[i] as i64);
                int(&mut q, 5, p.port_ma[i] as i64);
                int(&mut q, 6, p.port_trips[i] as i64);
                if !q.ok {
                    continue;
                }
                q.n
            };
            w.bytes(8, &tmp[..n]);
        }
        int(w, 9, p.pd as i64);
        int(w, 10, p.contract_mv as i64);
        int(w, 11, p.contract_ma as i64);
        int(w, 12, p.budget_total_ma as i64);
        int(w, 13, p.budget_port_ma as i64);
        int(w, 14, p.limit_q8 as i64);
        int(w, 15, p.qwiic_on as i64);
        int(w, 16, p.qwiic_mv as i64);
        int(w, 17, p.qwiic_ma as i64);
        int(w, 18, p.temp_mdeg as i64);
        int(w, 19, p.failsafe as i64);
        int(w, 21, p.i2c_errors as i64);
    }
    if !refused.is_empty() {
        w.bytes(20, refused.as_bytes());
    }
}

/// `set`: the refusal of the change just asked for; a get says whether 12 V is refused now.
unsafe fn reply(out: *mut u8, out_cap: usize, set: Option<&str>) -> i32 {
    let mut p = LmBoardPower::default();
    lm_board_power_get(&mut p);
    let refused = set.unwrap_or(if p.hold_12v == 3 { "12v_port_not_off" } else { "" });
    write_arm(out, out_cap, ARM_BOARD_POWER_STATE, |w| write_state(w, &p, refused))
}

pub(crate) unsafe fn handle_get_board_power(out: *mut u8, out_cap: usize) -> i32 {
    reply(out, out_cap, None)
}

pub(crate) unsafe fn handle_set_board_power(frame: &[u8], out: *mut u8, out_cap: usize) -> i32 {
    let mut refused = "bad_value";
    if let Some(CArm::SetBoardPower(m)) = client_arm(frame) {
        let opt = |v: Option<u32>| v.map(|x| x.min(i32::MAX as u32) as i32).unwrap_or(-1);
        let code = lm_board_power_set(
            opt(m.led_supply_mv()),
            opt(m.port_enable_mask()),
            m.qwiic_power().map(|b| b as i32).unwrap_or(-1),
            m.clear_faults() as i32,
        );
        refused = refusal_name(code);
    }
    reply(out, out_cap, Some(refused))
}
