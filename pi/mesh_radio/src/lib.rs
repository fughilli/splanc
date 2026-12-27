//! Splanc mesh on a Linux radio (docs/design/mesh-pi-transport.md): a Raspberry Pi (or any
//! Linux host) as a full mesh node.
//!
//! - [`frame`]: the Splanc 802.11 action frame (design §4.1), byte-identical to the C6's.
//! - [`radio`]: raw radios — monitor-mode injection ([`radio::Monitor`], mac80211 USB
//!   adapters), nl80211 management frames ([`radio::Nl80211Mgmt`]) and brcmfmac's firmware
//!   `actframe` through its vendor command ([`radio::BrcmActframe`], the Pi's own radio:
//!   the primary Pi transport).
//! - [`ktap`]: RSSI, receive time and ACK status from brcmfmac via tracefs kprobes.
//! - [`udp`]: the IP backhaul (M10) with the same frames in UDP datagrams.
//! - [`serial`]: a USB-attached ESP32-C6 as the radio coprocessor.
//! - [`WifiBackhaul`]: the mesh's `Backhaul` over any of them.
//! - [`bridge`]: the Pi bridge as a mesh member (`pimesh serve`, the image's `splanc-mesh`
//!   service): the full mesh stack, its device key and state on disk, a control socket.
//!
//! std. The radios ([`radio`], [`ktap`], [`nl80211`], [`sys`]) are Linux; the rest (the
//! frame, the IP radio, the backhaul and the member) builds on any host, macOS included, for
//! the host player's membership through a gateway fixture. No dependencies beyond the mesh crates (libc calls are declared in [`sys`]).

pub mod bridge;
pub mod frame;
#[cfg(target_os = "linux")]
pub mod ktap;
#[cfg(target_os = "linux")]
pub mod nl80211;
#[cfg(target_os = "linux")]
pub mod radio;
pub mod radiotap;
pub mod raw;
pub mod serial;
#[cfg(target_os = "linux")]
pub mod sys;
pub mod udp;
pub mod wifi;

pub use raw::{RawRadio, RawRx};
pub use wifi::{WifiBackhaul, WifiConfig, WifiStats};

/// `aa:bb:cc:dd:ee:ff`. Here, not in `sys`: the bridge prints addresses on any host.
pub fn fmt_mac(m: &[u8; 6]) -> String {
    m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

#[cfg(test)]
mod host_gateway_tests;
pub mod sim_gateway;
#[cfg(test)]
mod tests;
