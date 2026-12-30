//! The LP-core study kernels are deterministic (the device compares the HP's
//! and the LP's results bit for bit, so a kernel that weren't would read as a
//! core mismatch) and the synthetic stream actually moves the attitude.
use lp_kernels::*;

#[test]
fn fusion_is_deterministic_and_moves() {
    assert_eq!(fusion(400), fusion(400));
    assert_ne!(fusion(400), fusion(399));
}

#[test]
fn plasma_slices_compose() {
    let mut whole = vec![0u8; 3 * 512];
    let mut split = vec![0u8; 3 * 512];
    unsafe {
        plasma(whole.as_mut_ptr(), 0, 512, 1.234);
        plasma(split.as_mut_ptr(), 0, 77, 1.234);
        plasma(split.as_mut_ptr(), 77, 512, 1.234);
    }
    assert_eq!(whole, split);
    assert!(whole.iter().any(|&b| b != whole[0]));
}

#[test]
fn spin_is_stable() {
    assert_eq!(spin(1000), spin(1000));
}
