//! The IP backhaul (design §15 M10): the same Splanc 802.11 frames, carried in UDP
//! datagrams on the LAN. Using the radio framing keeps one codec, one peer table and one
//! dedup path for both; the 802.11 addresses become the nodes' link addresses (a Pi uses
//! its wlan or eth MAC, a C6 its own).
//!
//! Broadcast goes to a multicast group (or, where multicast is filtered, such as a routed
//! container network, to a fixed peer list); unicast goes to the address a peer's frames
//! came from.
//!
//! **Through a gateway fixture** ([`Fanout::Gateway`], docs/design/mesh-pi-transport.md
//! §2.6): a host that cannot reach the air (a Mac's player) sends everything to one meshed
//! fixture's IP leg, which carries it onto the air and back. The fixture is given
//! (`--mesh-gateway 10.0.0.5`) or found (`auto`: frames go to the LAN broadcast address
//! until a fixture answers, which is then the only one used while it keeps answering).

use std::collections::HashMap;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::time::{Duration, Instant};

use crate::frame;
use crate::raw::{RawRadio, RawRx};

/// Default group and port for the IP backhaul.
pub const GROUP: Ipv4Addr = Ipv4Addr::new(239, 83, 77, 1);
pub const PORT: u16 = 47_811;
/// UDP payloads stay under a 1500-byte Ethernet MTU: 1400 B mesh frames (design §5.2).
pub const MAX_DATAGRAM: usize = 1472;

pub enum Fanout {
    /// Join and send to this multicast group:port.
    Multicast(SocketAddrV4),
    /// Send each broadcast to every address listed.
    Peers(Vec<SocketAddr>),
    /// Everything to one gateway fixture's IP leg.
    Gateway(Gateway),
}

/// A gateway that has not been heard for this long is let go (`auto` looks again).
pub const GATEWAY_SILENT: Duration = Duration::from_secs(15);

/// The gateway fixture an IP-only member uses.
#[derive(Clone, Debug)]
pub struct Gateway {
    /// Given by the user (never let go), or None: found by broadcasting to `discover`.
    pub fixed: Option<SocketAddr>,
    pub discover: SocketAddr,
    /// The one in use, and when it was last heard.
    pub current: Option<SocketAddr>,
    pub heard: Option<Instant>,
    /// Datagrams dropped because they came from another address than the gateway's.
    pub foreign: u32,
}

impl Gateway {
    pub fn fixed(addr: SocketAddr) -> Gateway {
        Gateway { fixed: Some(addr), discover: addr, current: Some(addr), heard: None, foreign: 0 }
    }
    pub fn auto() -> Gateway {
        let b = SocketAddr::from((Ipv4Addr::BROADCAST, PORT));
        Gateway { fixed: None, discover: b, current: None, heard: None, foreign: 0 }
    }
    /// Where frames go now.
    fn target(&mut self) -> SocketAddr {
        if self.fixed.is_none() && self.heard.is_some_and(|t| t.elapsed() > GATEWAY_SILENT) {
            self.current = None;
            self.heard = None;
        }
        self.current.unwrap_or(self.discover)
    }
    /// A Splanc frame from `from`: true if it is the gateway's (found now, in `auto`).
    fn take(&mut self, from: SocketAddr) -> bool {
        self.target();
        match self.current {
            Some(c) if c == from => {}
            None => self.current = Some(from),
            Some(_) => {
                self.foreign += 1;
                return false;
            }
        }
        self.heard = Some(Instant::now());
        true
    }
}

/// The IP leg's hello (splanc_mesh::ip_leg::KIND_IP_HELLO): a member not yet in a mesh asks
/// the gateway for its mesh id and channel.
pub const KIND_IP_HELLO: u8 = 0x02;

pub struct UdpRadio {
    /// The mesh id and channel a gateway's hello answer gave (gateway fanout).
    pub heard_mesh: Option<(u32, u8)>,
    sock: UdpSocket,
    mac: [u8; 6],
    fanout: Fanout,
    peers: HashMap<[u8; 6], SocketAddr>,
    t0: Instant,
}

impl UdpRadio {
    pub fn new(sock: UdpSocket, mac: [u8; 6], fanout: Fanout) -> io::Result<UdpRadio> {
        sock.set_nonblocking(true)?;
        if let Fanout::Multicast(g) = &fanout {
            sock.join_multicast_v4(g.ip(), &Ipv4Addr::UNSPECIFIED)?;
            sock.set_multicast_loop_v4(false)?;
        }
        Ok(UdpRadio { heard_mesh: None, sock, mac, fanout, peers: HashMap::new(), t0: Instant::now() })
    }

    /// Bind `0.0.0.0:PORT` and use the default multicast group.
    pub fn multicast(mac: [u8; 6]) -> io::Result<UdpRadio> {
        let s = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, PORT))?;
        UdpRadio::new(s, mac, Fanout::Multicast(SocketAddrV4::new(GROUP, PORT)))
    }

    /// An IP-only member's radio: every frame to `gw` (an ephemeral local port, so several
    /// players can run on one host).
    pub fn gateway(mac: [u8; 6], gw: Gateway) -> io::Result<UdpRadio> {
        let s = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        s.set_broadcast(true)?;
        UdpRadio::new(s, mac, Fanout::Gateway(gw))
    }

    /// The gateway in use (gateway fanout only).
    pub fn current_gateway(&self) -> Option<SocketAddr> {
        match &self.fanout {
            Fanout::Gateway(g) => g.current,
            _ => None,
        }
    }

    /// Ask the gateway (or, in `auto`, every fixture on the LAN) for its mesh id: the
    /// answer lands in [`UdpRadio::heard_mesh`] (gateway fanout only).
    pub fn hello(&mut self) -> io::Result<()> {
        let Fanout::Gateway(g) = &mut self.fanout else { return Ok(()) };
        let to = g.target();
        let mut f = [0u8; 30];
        frame::encode(frame::Category::PublicVendor, frame::BROADCAST, self.mac, 0, &[], &mut f).expect("30 bytes");
        f[29] = KIND_IP_HELLO;
        self.sock.send_to(&f, to)?;
        Ok(())
    }

    pub fn fanout(&self) -> &Fanout {
        &self.fanout
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.sock.local_addr()
    }
}

impl RawRadio for UdpRadio {
    fn mac(&self) -> [u8; 6] {
        self.mac
    }

    fn send(&mut self, f: &[u8]) -> io::Result<()> {
        let da: [u8; 6] = f.get(4..10).and_then(|d| d.try_into().ok()).unwrap_or(frame::BROADCAST);
        if let Fanout::Gateway(g) = &mut self.fanout {
            // The fixture carries every frame (its link frame names the destination).
            let to = g.target();
            self.sock.send_to(f, to)?;
            return Ok(());
        }
        if let Some(a) = self.peers.get(&da) {
            self.sock.send_to(f, a)?;
            return Ok(());
        }
        match &self.fanout {
            Fanout::Multicast(g) => {
                self.sock.send_to(f, g)?;
            }
            Fanout::Peers(list) => {
                for a in list {
                    // A peer that is down must not stop the others.
                    let _ = self.sock.send_to(f, a);
                }
            }
            Fanout::Gateway(_) => unreachable!(),
        }
        Ok(())
    }

    fn recv(&mut self, buf: &mut [u8]) -> io::Result<Option<RawRx>> {
        loop {
            let (n, from) = match self.sock.recv_from(buf) {
                Ok(x) => x,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(None),
                // ICMP port unreachable from a peer that went away, reported on Linux.
                Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => continue,
                Err(e) => return Err(e),
            };
            // A hello answer: [4, 9, CID, 2] then the mesh id and channel.
            let pre = frame::Category::PublicVendor.prefix();
            if n == frame::HDR_LEN + pre.len() + 5 && buf[frame::HDR_LEN..frame::HDR_LEN + pre.len() - 1] == pre[..pre.len() - 1] && buf[frame::HDR_LEN + pre.len() - 1] == KIND_IP_HELLO {
                if let Fanout::Gateway(g) = &mut self.fanout {
                    if g.take(from) {
                        let b = &buf[frame::HDR_LEN + pre.len()..n];
                        self.heard_mesh = Some((u32::from_be_bytes([b[0], b[1], b[2], b[3]]), b[4]));
                    }
                }
                continue;
            }
            let Some(p) = frame::parse(&buf[..n]) else { continue };
            if let Fanout::Gateway(g) = &mut self.fanout {
                // Only the gateway's frames: another host on the LAN is not our link.
                if !g.take(from) {
                    continue;
                }
            }
            if p.sa != self.mac {
                self.peers.insert(p.sa, from);
            }
            return Ok(Some(RawRx { len: n, rssi_dbm: None, rx_us: self.t0.elapsed().as_micros() as i64 }));
        }
    }
}
