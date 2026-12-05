//! The UDP control surfaces of `player_host`: the ones the ESP32 player
//! firmware listens on that make sense on a host (the inventory, with what is
//! left out and why, is in docs/host-player.md "UDP control: OSC and the
//! console").
//!
//! * **OSC on udp/9000** ([`OscServer`]). The firmware's native OSC input
//!   (FUG-121): `main.cpp` `osc_task` on the lwIP builds, `netstack_transport.cpp`
//!   and `lm_netstack_osc_rx` on the netstack build. Every datagram goes to an
//!   [`OscSink`] as it arrives. The firmware engine's sink is ffi.rs
//!   `lm_osc_ingest` under the engine lock, which is exactly what the lwIP
//!   build's `osc_task` does under `player_mutex`; the host engine (`fx.rs`)
//!   runs the same `ledmapper_osc::ingest` against its own VM. An empty
//!   datagram, or one over one Ethernet-MTU payload (1472 B, the firmware's
//!   `kOscRxCap`), is dropped. The sender is remembered (the last one wins) and
//!   [`OscServer::send`] answers it from udp/9000, as `netstack_osc_send` /
//!   `lm_module_osc_send` do.
//! * **The console on udp/9001** ([`Console`]). Any datagram to it subscribes
//!   its sender (address and source port) to the log for two minutes; the
//!   sender re-sends to stay subscribed. Log lines go out as plain datagrams
//!   from udp/9001 (`netstack_log_send`). [`log`] / [`hlog!`](crate::hlog)
//!   print a line to stderr and copy it to the subscriber.
//!
//! Each listener runs on its own OS thread with a blocking socket, so a slow
//! frame never delays a datagram's receipt, and the sink's lock is the only
//! point the two meet (the same contention the firmware has on `player_mutex`).

use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// The OSC port (firmware `kOscPort` / `kOscUdpPort`).
pub const OSC_PORT: u16 = 9000;
/// The console port (firmware `kLogUdpPort`).
pub const CONSOLE_PORT: u16 = 9001;
/// The largest OSC datagram taken: one Ethernet-MTU UDP payload (firmware
/// `kOscRxCap`).
pub const OSC_RX_CAP: usize = 1472;
/// How long one datagram to the console port keeps its sender subscribed
/// (firmware `kLogLeaseMs`).
pub const CONSOLE_LEASE: Duration = Duration::from_secs(120);

/// Where OSC datagrams are applied: the active effect's uniforms.
pub trait OscSink: Send + Sync {
    /// Apply one OSC datagram (one message, or a bundle of them). Returns the
    /// uniform writes made (0: no effect active, not OSC, or nothing matched).
    fn osc(&self, datagram: &[u8]) -> u32;
}

/// Counters of an [`OscServer`].
#[derive(Default, Debug)]
pub struct OscStats {
    /// Datagrams handed to the sink.
    pub datagrams: AtomicU64,
    /// Uniform writes the sink reported.
    pub writes: AtomicU64,
    /// Datagrams dropped before the sink (empty, or over [`OSC_RX_CAP`]).
    pub dropped: AtomicU64,
    /// Datagrams sent back to the last sender.
    pub replies: AtomicU64,
    /// Replies with nobody to send to, or that failed.
    pub unsent: AtomicU64,
}

/// The OSC listener (udp/9000). See the module docs.
pub struct OscServer {
    sock: UdpSocket,
    peer: Mutex<Option<SocketAddr>>,
    pub stats: OscStats,
}

impl OscServer {
    /// Bind the listener's socket (`0.0.0.0:9000` on a player).
    pub fn bind(addr: SocketAddr) -> io::Result<Arc<Self>> {
        Ok(Arc::new(Self { sock: UdpSocket::bind(addr)?, peer: Mutex::new(None), stats: OscStats::default() }))
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.sock.local_addr()
    }

    /// The last OSC sender (where [`OscServer::send`] goes), if any.
    pub fn peer(&self) -> Option<SocketAddr> {
        *self.peer.lock().unwrap()
    }

    /// Receive forever on a thread of its own, applying each datagram to `sink`
    /// as it arrives.
    pub fn spawn(self: &Arc<Self>, sink: Arc<dyn OscSink>) -> io::Result<JoinHandle<()>> {
        let me = self.clone();
        // The sink runs on this thread (an engine's uniform write): give it the
        // room a render thread has, not the 2 MiB default.
        std::thread::Builder::new().name("osc".into()).stack_size(8 << 20).spawn(move || {
            // Room for any datagram, so an oversized one is seen whole and dropped
            // rather than parsed truncated.
            let mut buf = vec![0u8; 65536];
            loop {
                match me.sock.recv_from(&mut buf) {
                    Ok((n, from)) => {
                        me.handle(&buf[..n], from, sink.as_ref());
                    }
                    // A transient error (e.g. an ICMP port unreachable reported on
                    // the socket after a reply): back off briefly, like osc_task.
                    Err(_) => std::thread::sleep(Duration::from_millis(10)),
                }
            }
        })
    }

    /// One received datagram: remember its sender, then apply it.
    pub fn handle(&self, datagram: &[u8], from: SocketAddr, sink: &dyn OscSink) -> u32 {
        // The sender is where OSC we send goes: the last one wins.
        *self.peer.lock().unwrap() = Some(from);
        if datagram.is_empty() || datagram.len() > OSC_RX_CAP {
            self.stats.dropped.fetch_add(1, Ordering::Relaxed);
            return 0;
        }
        let writes = sink.osc(datagram);
        self.stats.datagrams.fetch_add(1, Ordering::Relaxed);
        self.stats.writes.fetch_add(u64::from(writes), Ordering::Relaxed);
        writes
    }

    /// Send one OSC datagram to the last sender, from the OSC port. False when
    /// nobody has sent OSC yet, the datagram is too large, or the send failed.
    pub fn send(&self, datagram: &[u8]) -> bool {
        let sent = match self.peer() {
            Some(to) if datagram.len() <= OSC_RX_CAP => self.sock.send_to(datagram, to).is_ok(),
            _ => false,
        };
        let c = if sent { &self.stats.replies } else { &self.stats.unsent };
        c.fetch_add(1, Ordering::Relaxed);
        sent
    }
}

/// The console (udp/9001). See the module docs.
pub struct Console {
    sock: UdpSocket,
    sub: Mutex<Option<(SocketAddr, Instant)>>,
}

impl Console {
    /// Bind the console's socket (`0.0.0.0:9001` on a player).
    pub fn bind(addr: SocketAddr) -> io::Result<Arc<Self>> {
        Ok(Arc::new(Self { sock: UdpSocket::bind(addr)?, sub: Mutex::new(None) }))
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.sock.local_addr()
    }

    /// Take subscriptions forever on a thread of its own.
    pub fn spawn(self: &Arc<Self>) -> io::Result<JoinHandle<()>> {
        let me = self.clone();
        std::thread::Builder::new().name("console".into()).spawn(move || {
            let mut buf = [0u8; 1500];
            loop {
                match me.sock.recv_from(&mut buf) {
                    Ok((_, from)) => me.subscribe(from, Instant::now()),
                    Err(_) => std::thread::sleep(Duration::from_millis(10)),
                }
            }
        })
    }

    /// `from` gets the log until `now` + [`CONSOLE_LEASE`] (it replaces any
    /// earlier subscriber, as on the device).
    pub fn subscribe(&self, from: SocketAddr, now: Instant) {
        *self.sub.lock().unwrap() = Some((from, now + CONSOLE_LEASE));
    }

    /// Send one log line to the subscriber, if its lease holds at `now`.
    pub fn send_at(&self, line: &str, now: Instant) -> bool {
        let to = match *self.sub.lock().unwrap() {
            Some((to, until)) if now <= until => to,
            _ => return false,
        };
        let mut b = Vec::with_capacity(line.len() + 1);
        b.extend_from_slice(line.as_bytes());
        b.push(b'\n');
        b.truncate(OSC_RX_CAP);
        self.sock.send_to(&b, to).is_ok()
    }

    pub fn send(&self, line: &str) -> bool {
        self.send_at(line, Instant::now())
    }
}

static CONSOLE: OnceLock<Arc<Console>> = OnceLock::new();

/// Make `c` the process's console: [`log`] copies every line to it.
pub fn install_console(c: Arc<Console>) {
    let _ = CONSOLE.set(c);
}

/// Print a log line to stderr and copy it to the console subscriber, if any.
pub fn log(line: &str) {
    eprintln!("{line}");
    if let Some(c) = CONSOLE.get() {
        c.send(line);
    }
}

/// `eprintln!`, also copied to the UDP console ([`log`]).
#[macro_export]
macro_rules! hlog {
    ($($t:tt)*) => {
        $crate::udp_control::log(&format!($($t)*))
    };
}

/// Encode one OSC message: `addr`, then `,f…` with `vals` as big-endian floats.
/// (The listener's tests and tools send these; the firmware's parser reads them.)
pub fn osc_message(addr: &str, vals: &[f32]) -> Vec<u8> {
    fn pad(out: &mut Vec<u8>, s: &[u8]) {
        out.extend_from_slice(s);
        out.push(0);
        while out.len() % 4 != 0 {
            out.push(0);
        }
    }
    let mut m = Vec::with_capacity(addr.len() + vals.len() * 5 + 8);
    pad(&mut m, addr.as_bytes());
    let mut tags = String::with_capacity(vals.len() + 1);
    tags.push(',');
    tags.extend(std::iter::repeat('f').take(vals.len()));
    pad(&mut m, tags.as_bytes());
    for v in vals {
        m.extend_from_slice(&v.to_be_bytes());
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    /// Counts datagrams; reports one write per datagram that starts with '/'.
    #[derive(Default)]
    struct Count(AtomicU32);
    impl OscSink for Count {
        fn osc(&self, d: &[u8]) -> u32 {
            self.0.fetch_add(1, Ordering::SeqCst);
            u32::from(d.first() == Some(&b'/'))
        }
    }

    fn local() -> SocketAddr {
        "127.0.0.1:0".parse().unwrap()
    }

    #[test]
    fn osc_message_encoding() {
        // "/mode" + NUL pad to 8, ",f" + pad to 4, one BE float.
        let m = osc_message("/mode", &[1.0]);
        assert_eq!(&m[..12], b"/mode\0\0\0,f\0\0");
        assert_eq!(&m[12..], &1.0f32.to_be_bytes());
        assert_eq!(osc_message("/p1g", &[0.0; 16]).len(), 8 + 20 + 64);
    }

    #[test]
    fn drops_empty_and_oversized_and_remembers_the_sender() {
        let srv = OscServer::bind(local()).unwrap();
        let sink = Count::default();
        let a: SocketAddr = "10.0.0.1:5000".parse().unwrap();
        let b: SocketAddr = "10.0.0.2:6000".parse().unwrap();
        assert_eq!(srv.handle(&[], a, &sink), 0);
        assert_eq!(srv.handle(&vec![b'/'; OSC_RX_CAP + 1], a, &sink), 0);
        assert_eq!(sink.0.load(Ordering::SeqCst), 0, "never reached the sink");
        assert_eq!(srv.stats.dropped.load(Ordering::SeqCst), 2);
        assert_eq!(srv.handle(&osc_message("/x", &[1.0]), b, &sink), 1);
        assert_eq!(srv.peer(), Some(b), "the last sender wins");
        assert_eq!(srv.stats.datagrams.load(Ordering::SeqCst), 1);
        assert_eq!(srv.stats.writes.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn listens_and_replies_to_the_last_sender() {
        let srv = OscServer::bind(local()).unwrap();
        assert!(!srv.send(b"/lh/pose\0\0\0\0,\0\0\0"), "nobody to reply to yet");
        let sink = Arc::new(Count::default());
        srv.spawn(sink.clone()).unwrap();
        let to = srv.local_addr().unwrap();
        let client = UdpSocket::bind(local()).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        client.send_to(&osc_message("/speed", &[0.5]), to).unwrap();
        let t0 = Instant::now();
        while srv.stats.datagrams.load(Ordering::SeqCst) < 1 {
            assert!(t0.elapsed() < Duration::from_secs(5), "datagram never arrived");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(srv.peer(), Some(client.local_addr().unwrap()));
        // A reply goes back to that sender, from the OSC port.
        assert!(srv.send(&osc_message("/lh/pose", &[1.0, 2.0])));
        let mut buf = [0u8; 256];
        let (n, from) = client.recv_from(&mut buf).unwrap();
        assert_eq!(&buf[..n], &osc_message("/lh/pose", &[1.0, 2.0])[..]);
        assert_eq!(from.port(), to.port());
    }

    #[test]
    fn console_subscription_and_lease() {
        let c = Console::bind(local()).unwrap();
        assert!(!c.send("nobody"), "no subscriber yet");
        c.spawn().unwrap();
        let sub = UdpSocket::bind(local()).unwrap();
        sub.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        sub.send_to(b"", c.local_addr().unwrap()).unwrap();
        let t0 = Instant::now();
        while !c.send("hello") {
            assert!(t0.elapsed() < Duration::from_secs(5), "subscription never arrived");
            std::thread::sleep(Duration::from_millis(1));
        }
        let mut buf = [0u8; 256];
        let (n, from) = sub.recv_from(&mut buf).unwrap();
        assert_eq!(&buf[..n], b"hello\n");
        assert_eq!(from.port(), c.local_addr().unwrap().port(), "sent from the console port");
        // The lease runs out two minutes after the last datagram.
        assert!(c.send_at("late", Instant::now() + CONSOLE_LEASE - Duration::from_secs(1)));
        assert!(!c.send_at("expired", Instant::now() + CONSOLE_LEASE + Duration::from_secs(1)));
    }
}
