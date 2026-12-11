//! The host player as a mesh member (docs/host-player.md "Mesh", docs/design/mesh-pi-transport.md
//! §2.6). A Mac cannot send or receive 802.11 action frames, so its player reaches the mesh
//! over IP through one meshed fixture on the same LAN (a C6 netstack lamp or a P4 + C6 lamp):
//! the fixture's IP leg carries this member's frames onto the air and the mesh's back.
//!
//! The member is the Pi bridge's node (`splanc_mesh_linux::bridge`: the full `MeshStack`,
//! a P-256 device key in a file, the persisted mesh state) over the IP radio
//! (`udp::Fanout::Gateway`), with the player attached as its [`Fixture`]:
//!
//! - **Joining** is the mesh's own: with no mesh state yet it asks the gateway for the mesh
//!   id (the IP leg's hello) and asks to join by approval; the admin admits it in the app
//!   (it is listed as pending like a new lamp). Nothing on the LAN can make it a member.
//! - **Relayed control** (the allow-list) and **shared scenes** (effects at their show-clock
//!   time, uniform/brightness state) go into the player's engine through the same entry
//!   the wss session uses ([`FrameHandler::handle`]: either engine, the session core or
//!   `--engine firmware`), so they behave exactly as if the app had sent them.
//! - **Time**: the mesh's show epoch is mapped onto the player clock (the render loop's)
//!   and set as the player's time base, so effects run on the same effect clock as every
//!   fixture in the mesh.
//!
//! The node runs on its own thread, never the render thread's: a slow gateway or a lost
//! datagram never holds a frame back.

use std::net::{SocketAddr, ToSocketAddrs};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ledmapper_player::apply_queue::apply_due;
use ledmapper_player_rs::server::{self, FrameHandler};
use std::sync::Arc;
use splanc_mesh_linux::bridge::{load_or_create_key, Fixture, IpMember, OsRng};
use splanc_mesh_linux::udp::Gateway;

/// Stack for the node's thread: control frames run through `Player::handle` (see
/// host_main.rs: the host protobuf profile's handler frame alone is ~8 MiB).
const STACK: usize = 32 * 1024 * 1024;
/// How often the node is driven.
const PASS: Duration = Duration::from_millis(2);
/// How often an unprovisioned member asks the gateway for its mesh.
const HELLO_EVERY: Duration = Duration::from_secs(1);

/// What `--mesh-gateway` says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GatewaySpec {
    /// Find a meshed fixture on the LAN (broadcast to UDP 47811).
    Auto,
    Addr(SocketAddr),
}

/// Parse `auto` or `HOST[:PORT]` (default port 47811).
pub fn parse_gateway(s: &str) -> Result<GatewaySpec, String> {
    if s == "auto" {
        return Ok(GatewaySpec::Auto);
    }
    let with_port = if s.contains(':') { s.to_string() } else { format!("{s}:{}", splanc_mesh_linux::udp::PORT) };
    with_port
        .to_socket_addrs()
        .map_err(|e| format!("--mesh-gateway {s}: {e}"))?
        .find(SocketAddr::is_ipv4)
        .map(GatewaySpec::Addr)
        .ok_or_else(|| format!("--mesh-gateway {s}: no IPv4 address"))
}

/// Parse a MAC `02:AB:...`.
pub fn parse_mac(s: &str) -> Option<[u8; 6]> {
    let v: Vec<u8> = s.split(':').filter_map(|x| u8::from_str_radix(x, 16).ok()).collect();
    v.try_into().ok()
}

/// The player's effects engine, as the member's [`Fixture`]. Any engine behind the
/// wss socket ([`FrameHandler`]: the shared session core `Mutex<Player>`, or
/// `--engine firmware`'s `FxEngine`): everything goes in as client frames, exactly as
/// the app's would.
///
/// - Control: [`FrameHandler::handle`] now.
/// - A shared effect at `apply_at` on the show clock: queued on [`server::SCHEDULE`]
///   for time base + `apply_at` on the player clock, applied by the render loop at
///   that frame boundary ([`server::apply_due`] / [`server::apply_due_on`]), as a C6
///   stages it for its frame. Passed (a late member), or no time base yet: now.
/// - The show epoch: a `set_time_base` frame on the player clock.
pub struct HostFixture<H: FrameHandler + ?Sized> {
    pub engine: Arc<H>,
    /// The player clock (ms): the one the render loop and the wss session stamp with.
    clock: Clock,
    pub fps: u16,
    /// The time base this fixture last set (ms, player clock).
    time_base: Option<i64>,
}

/// A player clock in ms.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

impl<H: FrameHandler + ?Sized> HostFixture<H> {
    /// On the player clock of `epoch` ([`server::now_ms`]).
    pub fn new(engine: Arc<H>, epoch: Instant, fps: u16) -> Self {
        Self::with_clock(engine, Arc::new(move || server::now_ms(epoch)), fps)
    }

    /// On another clock (a simulated one, in tests).
    pub fn with_clock(engine: Arc<H>, clock: Clock, fps: u16) -> Self {
        Self { engine, clock, fps, time_base: None }
    }

    fn now_ms(&self) -> i64 {
        (self.clock)()
    }
}

impl<H: FrameHandler + ?Sized> Fixture for HostFixture<H> {
    fn control(&mut self, inner: &[u8]) -> Result<(), u16> {
        let t = self.now_ms();
        self.engine.handle(inner, t, t).map(|_| ()).map_err(|_| 0xb001)
    }

    fn effect(&mut self, frame: &[u8], apply_at_ms: Option<u32>) -> Result<(), u16> {
        let t = self.now_ms();
        match apply_due(apply_at_ms, self.time_base, t) {
            Some(due) => {
                server::SCHEDULE.lock().map_err(|_| 0xb002u16)?.push(due, frame.to_vec());
                Ok(())
            }
            None => self.engine.handle(frame, t, t).map(|_| ()).map_err(|_| 0xb010),
        }
    }

    fn time_base(&mut self, epoch_ms: Option<i64>) {
        let t = self.now_ms();
        if self.engine.handle(&set_time_base_frame(epoch_ms), t, t).is_ok() {
            self.time_base = epoch_ms;
        }
    }

    fn status(&self) -> (u16, u8) {
        let b = self.engine.brightness().unwrap_or(1.0);
        (self.fps, (b.clamp(0.0, 1.0) * 255.0).round() as u8)
    }
}

/// `ClientMessage{set_time_base{epoch_ms}}` (arm 38), or `{clear: true}` for None.
pub fn set_time_base_frame(epoch_ms: Option<i64>) -> Vec<u8> {
    let mut body = Vec::with_capacity(12);
    match epoch_ms {
        Some(e) => {
            body.push(1 << 3);
            varint(&mut body, e as u64);
        }
        None => body.extend_from_slice(&[2 << 3, 1]),
    }
    let mut f = Vec::with_capacity(body.len() + 3);
    varint(&mut f, 38 << 3 | 2);
    varint(&mut f, body.len() as u64);
    f.extend_from_slice(&body);
    f
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// What the member needs from the player's command line.
pub struct MeshOpts {
    pub gateway: GatewaySpec,
    /// The device key and the mesh state (None: in memory only, a new identity per run).
    pub state_dir: Option<PathBuf>,
    /// The member's link address: the player's welcome MAC, so the app can tie the member
    /// to the player it added over wss.
    pub mac: [u8; 6],
    pub fps: u16,
}

/// The member over the IP radio, the player attached.
pub type Member = IpMember;

/// Build the member (the device key made or loaded, the mesh state restored).
pub fn member<H: FrameHandler + ?Sized>(o: &MeshOpts, engine: Arc<H>, epoch: Instant) -> std::io::Result<Member> {
    let key = match &o.state_dir {
        Some(d) => {
            std::fs::create_dir_all(d)?;
            load_or_create_key(&d.join("device.key"), &mut OsRng)?
        }
        None => load_or_create_key(&std::env::temp_dir().join(format!("splanc-host-mesh-{}.key", std::process::id())), &mut OsRng)?,
    };
    let gw = match o.gateway {
        GatewaySpec::Auto => Gateway::auto(),
        GatewaySpec::Addr(a) => Gateway::fixed(a),
    };
    let now = epoch.elapsed().as_micros() as i64;
    let mut m = Member::ip_member(o.mac, gw, key, o.state_dir.clone(), now)?;
    m.fixture = Some(Box::new(HostFixture::new(engine, epoch, o.fps)));
    Ok(m)
}

/// One pass: the clock, the hello while not in a mesh, the node.
pub fn pass(m: &mut Member, now_us: i64, last_hello: &mut Option<Instant>) {
    m.stack.node.backhaul.set_now(now_us);
    let due = last_hello.is_none_or(|t| t.elapsed() >= HELLO_EVERY);
    if due && !m.stack.membership.is_member() {
        *last_hello = Some(Instant::now());
    }
    match m.ip_join_step(now_us, due) {
        Some(Ok(id)) => eprintln!("player_host: mesh {id:08x} found through {}: asked to join. Admit this player in the app (Devices > Mesh: pending)", radio_gateway(m)),
        Some(Err(e)) => eprintln!("player_host: mesh join refused: {e}"),
        None => {}
    }
    m.step(now_us);
}

fn radio_gateway(m: &Member) -> String {
    m.stack.node.backhaul.radio.current_gateway().map_or_else(|| "a fixture".into(), |a| a.to_string())
}

/// Run the member on its own thread for the life of the process.
pub fn spawn<H: FrameHandler + ?Sized>(o: MeshOpts, engine: Arc<H>, epoch: Instant) -> std::io::Result<()> {
    let mut m = member(&o, engine, epoch)?;
    eprintln!(
        "player_host: mesh member node {:04x} via {} ({}); state in {}",
        m.stack.me(),
        match o.gateway {
            GatewaySpec::Auto => "auto (any meshed fixture on this LAN)".to_string(),
            GatewaySpec::Addr(a) => a.to_string(),
        },
        m.phase_name(),
        o.state_dir.as_ref().map_or("memory".into(), |d| d.display().to_string())
    );
    std::thread::Builder::new().name("mesh".into()).stack_size(STACK).spawn(move || {
        let mut hello = None;
        let mut gw_seen = None;
        loop {
            let now = epoch.elapsed().as_micros() as i64;
            pass(&mut m, now, &mut hello);
            let g = m.stack.node.backhaul.radio.current_gateway();
            if g != gw_seen {
                gw_seen = g;
                match g {
                    Some(a) => eprintln!("player_host: mesh gateway {a}"),
                    None => eprintln!("player_host: mesh gateway lost; looking again"),
                }
            }
            std::thread::sleep(PASS);
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_flag() {
        assert_eq!(parse_gateway("auto"), Ok(GatewaySpec::Auto));
        assert_eq!(parse_gateway("10.0.0.5"), Ok(GatewaySpec::Addr("10.0.0.5:47811".parse().unwrap())));
        assert_eq!(parse_gateway("10.0.0.5:5000"), Ok(GatewaySpec::Addr("10.0.0.5:5000".parse().unwrap())));
        assert!(parse_gateway("").is_err());
        assert_eq!(parse_mac("02:AB:00:01:02:03"), Some([2, 0xab, 0, 1, 2, 3]));
        assert_eq!(parse_mac("02:AB"), None);
    }
}
