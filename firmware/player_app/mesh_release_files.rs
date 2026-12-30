//! A mesh lamp stays in its mesh across an update: today's code on the mesh.bin and
//! mesh_look.bin the published 1.19.5 wrote (the rest of its files: tests/release_files.rs,
//! which says how they are made). Made-up keys.

extern crate std;

use crate::mesh_blob::LocalLook;
use crate::*;
use std::{vec, vec::Vec};

const MESH: u32 = 0x5350_4c37;
const MAC: [u8; 6] = [0x02, 0, 0, 0, 0x31, 0x70];
const LOOK: LocalLook = LocalLook { hash: [9; 32], local: true, at_s: 161 };

fn with_mesh(f: impl FnOnce(*mut Mesh)) {
    let mut block = vec![0u8; ns_mesh_size() as usize];
    unsafe {
        let m = ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), MAC.as_ptr(), 1, 0, 0);
        assert!(!m.is_null());
        f(m);
        ns_mesh_destroy(m);
    }
}

fn admin() -> PublicKey {
    splanc_mesh::host_keys::AdminSigner::from_secret(b"m7-admin-secret!", MESH).public()
}

fn groups() -> splanc_mesh::groups::Groups {
    splanc_mesh::groups::Groups::from_slice(&[4, 9])
}

/// The app sets a mesh up; its record goes to flash.
#[test]
fn write_the_mesh_files() {
    let mut b = [0u8; 400];
    let mut w = mesh_gw::Pb::new(&mut b);
    w.msg(101, |a| {
        a.msg(mesh_gw::op::PROVISION, |p| {
            p.u(1, MESH.into());
            p.bytes(2, &[0x51; 32]);
            p.bytes(3, &admin());
        })
    });
    let n = w.n;
    with_mesh(|m| unsafe {
        let mut out = [0u8; 1024];
        let (mut ip, mut il) = (core::ptr::null(), 0u32);
        assert!(mesh_gw::ns_mesh_app(m, 1, b.as_ptr(), n as u32, 0, out.as_mut_ptr(), 1024, &mut ip, &mut il) > 0);
        (*m).stack.membership.state.as_mut().unwrap().groups = groups();
        let mut st = vec![0u8; ns_mesh_state_len() as usize];
        let n = ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32);
        assert!(n > 0);
        if let Ok(dir) = std::env::var("TEST_UNDECLARED_OUTPUTS_DIR") {
            let dir = std::path::PathBuf::from(dir);
            std::fs::write(dir.join("mesh.bin"), &st[..n as usize]).unwrap();
            std::fs::write(dir.join("mesh_look.bin"), LOOK.encode()).unwrap();
        }
    });
}

fn file(name: &str) -> Vec<u8> {
    let one = std::path::PathBuf::from(std::env::var("RELEASE_MESH").expect("RELEASE_MESH"));
    std::fs::read(one.with_file_name(name)).unwrap()
}

#[test]
fn an_updated_lamp_is_still_in_its_mesh() {
    let st = file("mesh.bin");
    with_mesh(|m| unsafe {
        assert_eq!(ns_mesh_restore(m, st.as_ptr(), st.len() as u32, 0), 1);
        let s = (*m).stack.membership.state.unwrap();
        assert_eq!((s.mesh_id, s.admin_key, s.site_secret), (MESH, Some(admin()), Some([0x51; 32])));
        assert_eq!(s.groups, groups());
        assert!(!s.camp, "it still uses the router");
        let mut t = 0;
        while t < 6_000_000 {
            t += 5_000;
            ns_mesh_tick(m, t, 1, 1);
        }
        assert!((*m).stack.membership.is_member());
    });
    // The record of what it last showed; nothing is known of the group's look yet.
    let (look, group) = mesh_blob::decode_record(&file("mesh_look.bin"));
    assert_eq!(look, Some(LOOK));
    assert!(!group.known());
}

/// A damaged record is refused or read, never a panic (a restart loop).
#[test]
fn a_damaged_mesh_record_does_not_stop_the_start() {
    let (good, look) = (file("mesh.bin"), file("mesh_look.bin"));
    let mut x = 0x1195u32;
    let mut below = |n: usize| {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        x as usize % n
    };
    for i in 0..2000 {
        let mut bad = [good.clone(), look.clone()];
        for b in &mut bad {
            let at = below(b.len());
            match i % 3 {
                0 => b[at] ^= 1 << below(8),
                1 => b[at..].fill([0x00, 0xFF, b'Z'][below(3)]),
                _ => b.truncate(at),
            }
        }
        mesh_blob::decode_record(&bad[1]);
        with_mesh(|m| unsafe {
            ns_mesh_restore(m, bad[0].as_ptr(), bad[0].len() as u32, 0);
            for k in 1..20 {
                ns_mesh_tick(m, k * 300_000, 1, 1);
            }
        });
    }
}
