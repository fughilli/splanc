//! A member's firmware update over the mesh (docs/design/mesh-discovery-invite.md §19.1):
//! the admin's sealed handoff command. It names the member, carries the signed OTA
//! manifest (checked by the member's app as any offer, and again by its loader), and opens
//! the tunnel session: the proxy's MAC and channel, a session tag and key K (16 random
//! bytes; it travels only inside the mesh's sealed envelope, under the admin's session).

use crate::backhaul::NodeId;
use crate::codec::{R, W};

pub const T_OTA_HANDOFF: u8 = 0x17;
/// The OTA manifest (firmware/ota manifest.rs ENCODED_LEN).
pub const MANIFEST_LEN: usize = 108;
/// Encoded bytes.
pub const LEN: usize = 1 + 2 + MANIFEST_LEN + 6 + 1 + 4 + 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OtaHandoff {
    pub node: NodeId,
    pub manifest: [u8; MANIFEST_LEN],
    pub proxy: [u8; 6],
    pub channel: u8,
    pub tag: u32,
    pub key: [u8; 16],
}

impl OtaHandoff {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        W::new(out).u8(T_OTA_HANDOFF).u16(self.node).put(&self.manifest).put(&self.proxy).u8(self.channel).u32(self.tag).put(&self.key).done()
    }

    pub fn decode(b: &[u8]) -> Option<OtaHandoff> {
        let mut r = R::new(b);
        (r.u8()? == T_OTA_HANDOFF).then_some(())?;
        let h = OtaHandoff { node: r.u16()?, manifest: r.arr()?, proxy: r.arr()?, channel: r.u8()?, tag: r.u32()?, key: r.arr()? };
        r.end()?;
        (1..=13).contains(&h.channel).then_some(h)
    }

    /// The loader's tunnel record (firmware/ota/ota_ffi.h OTA_MESH_HO_LEN): 'M','H',
    /// version 1, channel, proxy MAC, tag (LE), key.
    pub fn loader_record(&self) -> [u8; 30] {
        let mut r = [0u8; 30];
        r[0] = b'M';
        r[1] = b'H';
        r[2] = 1;
        r[3] = self.channel;
        r[4..10].copy_from_slice(&self.proxy);
        r[10..14].copy_from_slice(&self.tag.to_le_bytes());
        r[14..30].copy_from_slice(&self.key);
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_record() {
        let h = OtaHandoff { node: 0x3170, manifest: [9; MANIFEST_LEN], proxy: [2, 0, 0, 0, 0x11, 0x30], channel: 6, tag: 0xA1B2C3D4, key: [7; 16] };
        let mut b = [0u8; 200];
        let n = h.encode(&mut b).unwrap();
        assert_eq!(n, LEN);
        assert_eq!(OtaHandoff::decode(&b[..n]), Some(h));
        assert_eq!(OtaHandoff::decode(&b[..n - 1]), None);
        let mut bad = b;
        bad[1 + 2 + MANIFEST_LEN + 6] = 14;
        assert_eq!(OtaHandoff::decode(&bad[..n]), None, "channel 14");
        let r = h.loader_record();
        assert_eq!(&r[..4], &[b'M', b'H', 1, 6]);
        assert_eq!(&r[10..14], &0xA1B2C3D4u32.to_le_bytes());
        assert_eq!(&r[14..], &[7; 16]);
    }
}
