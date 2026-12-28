//! The device's deferred-log renderer (deflog.h `lm_deflog::render`: LOG TEXT, the console
//! drain, get_device_log TEXT, LOG BENCH): the one decoder's no_std core, //shared/deflog,
//! so the board prints what the host tools, the rigs and the app print.

use core::ffi::c_void;

use splanc_deflog::printf::{render_c, CLookup};

/// rec[0..n) as text into out[0..cap): the text's whole length (cut at cap). Strings it
/// can't look up show as `<?fmt @off>` / `<?str @off>`.
#[no_mangle]
pub unsafe extern "C" fn lm_deflog_render(rec: *const u8, n: usize, lk: CLookup, ctx: *mut c_void, out: *mut u8, cap: usize) -> usize {
    render_c(rec, n, lk, ctx, out, cap)
}
