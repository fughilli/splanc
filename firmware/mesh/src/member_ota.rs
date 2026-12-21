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

/// The admin's command to a relay member (§19.7, D-921): run the tunnel to `target` (a
/// member the gateway can't hear on Wi-Fi) with this session, and carry the gateway's
/// messages to it ([`crate::ota_relay`]).
pub const T_OTA_RELAY: u8 = 0x18;
pub const RELAY_LEN: usize = 1 + 2 + 2 + 4 + 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OtaRelay {
    /// The relay.
    pub node: NodeId,
    pub target: NodeId,
    pub tag: u32,
    pub key: [u8; 16],
}

impl OtaRelay {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        W::new(out).u8(T_OTA_RELAY).u16(self.node).u16(self.target).u32(self.tag).put(&self.key).done()
    }

    pub fn decode(b: &[u8]) -> Option<OtaRelay> {
        let mut r = R::new(b);
        (r.u8()? == T_OTA_RELAY).then_some(())?;
        let c = OtaRelay { node: r.u16()?, target: r.u16()?, tag: r.u32()?, key: r.arr()? };
        r.end()?;
        (c.node != c.target).then_some(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_command_round_trips() {
        let c = OtaRelay { node: 0x1130, target: 0x3170, tag: 0xA1B2C3D4, key: [7; 16] };
        let mut b = [0u8; RELAY_LEN];
        assert_eq!(c.encode(&mut b), Some(RELAY_LEN));
        assert_eq!(OtaRelay::decode(&b), Some(c));
        assert_eq!(OtaRelay::decode(&b[..RELAY_LEN - 1]), None);
        let mut own = c;
        own.target = own.node;
        own.encode(&mut b).unwrap();
        assert_eq!(OtaRelay::decode(&b), None, "a member does not relay to itself");
    }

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
