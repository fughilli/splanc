//! `player_host` — the Splanc player on a desktop host (macOS or Linux), driving
//! LEDs through network controllers instead of a Pi's SPI bus.
//!
//! The same player as `//pi/player_rs:player` — the shared session core behind
//! the WSS server, so the app maps and controls it like any fixture — with two
//! host pieces: the effects layer (`fx.rs`, the device's fx_vm) and swappable
//! output drivers (`output.rs`: DDP, Art-Net, null). The controllers are treated
//! as dumb pixel sinks (e.g. WLED in realtime mode); every mapping pattern and
//! effect frame is computed here.
//!
//! ```text
//! player_host --output ddp://wled-desk.local --leds 300 --name "Desk"
//! player_host --output artnet://10.0.0.40?universe=1 --output ddp://10.0.0.41#150 --leds 450
//! ```
//!
//! Flags:
//!   --output SPEC     a driver (repeatable; see output.rs). Default: null.
//!   --leds N          strip length. Default: the outputs' `#N` counts summed.
//!   --fps F           output frame rate (default 40).
//!   --name NAME       the device name the app shows (default "Splanc Host").
//!   --serve-port P    WSS port (default 8443).
//!   --state-dir DIR   where the map + effect persist ("" = memory only).
//!   --start N         self-drive an N-LED mapping pattern at boot (bring-up).
//!   --output-latency-ms MS
//!                     render ahead of the shared time base by MS (the network +
//!                     controller latency to the LEDs; see docs/host-player.md).
//!                     Default 0. Reported in the welcome as output_latency_ms=MS.
//!   --web-root DIR    also serve DIR's files over HTTPS on the WSS port (the
//!                     virtual LED wall: `bazel run //pi/player_rs:wall`).
//!
//! Voxel cubes over Art-Net (artnet_cube.rs; docs/host-player.md "Voxel cubes"):
//!   --artnet-layout FILE  an Art-Net output laid out by a cube layout file (the
//!                     world voxel grid is the strip). `--output artnet` (bare)
//!                     names where it sits among other outputs.
//!   --artnet-bind IP  send the layout's Art-Net from this local address.
//!   --fx-fps F        the same as --fps.
//!   --engine E        `host` (fx.rs: one deck, map + effect persisted) or
//!                     `firmware` (firmware_fx.rs: the device's own effects layer,
//!                     with decks, crossfade, keypoints, textures, the stored map
//!                     and the agent manifest). Default: `firmware` with a layout,
//!                     else `host`.
//!   --voxel-pitch-m M voxel spacing for the seeded map (default 0.05).
//!   --no-mdns         don't advertise `_splanc._tcp` (firmware engine, macOS).
//!
//! Mesh (src/host_mesh.rs; docs/host-player.md "Mesh"), either engine:
//!   --mesh-gateway auto|HOST[:PORT]
//!                     join the lamps' mesh through a meshed fixture's IP leg (UDP
//!                     47811; src/host_mesh.rs). `auto` finds one on the LAN.
//!   --mesh-state-dir DIR
//!                     the mesh device key + state (default: <state-dir>/mesh).
//!
//! The firmware's UDP control surfaces (udp_control.rs; docs/host-player.md
//! "UDP control"), on with either engine:
//!   --osc-port P      OSC to the active effect's uniforms (default 9000; 0 = off).
//!   --console-port P  the log to whoever last sent a datagram here, for 2 min
//!                     (default 9001; 0 = off).
//!   --udp-bind IP     the address both listen on (default 0.0.0.0).
//!
//! With `--engine firmware` the defaults follow the device: port 443, name
//! "splanc-player", and a persisted TLS identity (cert + device id) in
//! `--state-dir`, default `~/.splanc-player`, so the app's trust survives restarts.

use ledmapper_player::{color_order_index, Player};
use ledmapper_player_rs::artnet_cube::{ArtNetCubeOutput, Layout};
use ledmapper_player_rs::clock::{self, FrameTime};
use ledmapper_player_rs::fx::{self, HostFx};
use ledmapper_player_rs::kept;
use ledmapper_player_rs::output::{self, Outputs};
use ledmapper_player_rs::render::render_colors;
use ledmapper_player_rs::server::{self, SharedPlayer};
use ledmapper_player_rs::session;
use ledmapper_player_rs::udp_control::{self, Console, OscServer, OscSink};
use ledmapper_player_rs::wire::to_wire;
use ledmapper_player_rs_firmware_fx::{FxEngine, Identity};
use ledmapper_player_rs::hlog;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Stack for every thread that runs `Player::handle` (see main.rs: the host
/// protobuf profile's handler frame alone is ~8 MiB).
const HANDLER_STACK: usize = 32 * 1024 * 1024;

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    std::thread::Builder::new()
        .name("main".into())
        .stack_size(HANDLER_STACK)
        .spawn(real_main)?
        .join()
        .map_err(|_| "player main thread panicked")?
}

fn usage(msg: &str) -> ! {
    hlog!("player_host: {msg}");
    hlog!(
        "usage: player_host --output ddp://HOST[:PORT][#N] | artnet://HOST[:PORT][?universe=U&sync=1][#N] | null \
         [--output ...] [--leds N] [--fps F] [--name NAME] [--serve-port P] [--state-dir DIR] [--start N] \
         [--output-latency-ms MS] [--web-root DIR] \
         [--artnet-layout FILE [--output artnet] [--artnet-bind IP]] [--fx-fps F] [--engine host|firmware] \
         [--voxel-pitch-m M] [--no-mdns] [--mesh-gateway auto|HOST[:PORT]] [--mesh-state-dir DIR] \
         [--osc-port P] [--console-port P] [--udp-bind IP]"
    );
    std::process::exit(2);
}

/// One `--output`: a spec'd driver, or the Art-Net cube layout's place.
enum OutArg {
    Spec(output::Spec, Option<usize>),
    Cube,
}

/// Which effects layer runs.
#[derive(Clone, Copy, PartialEq)]
enum Engine {
    /// fx.rs (`HostFx`).
    Host,
    /// firmware_fx.rs: the device's ffi.rs effects layer.
    Firmware,
}

fn default_state_dir(port: u16) -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let base = if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Splanc/player_host")
    } else {
        home.join(".local/state/splanc/player_host")
    };
    Some(base.join(port.to_string()))
}

/// A stable, locally administered MAC-like id from the device name, for the
/// welcome's `mac` (the app de-duplicates devices on it).
fn pseudo_mac(name: &str, port: u16) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in name.bytes().chain(port.to_le_bytes()) {
        h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
    }
    let b = h.to_be_bytes();
    format!("02:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}", b[0], b[1], b[2], b[3], b[4])
}

/// This host's address on the LAN the default route leads to (no packet is
/// sent: connecting a UDP socket only picks the source address), for the log
/// line that tells the user what to type into the app.
fn lan_ip() -> Option<std::net::IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?; // TEST-NET-1: routed like any public address
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then_some(ip)
}

fn real_main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut specs = Vec::new();
    let mut flags = std::collections::HashMap::new();
    let mut no_mdns = false;
    let mut it = argv.iter();
    while let Some(a) = it.next() {
        if a == "--no-mdns" {
            no_mdns = true;
            continue;
        }
        let Some(v) = it.next() else { usage(&format!("{a} needs a value")) };
        match a.as_str() {
            // Bare `artnet` (no `://`): the --artnet-layout output, as the earlier
            // `player --output artnet --artnet-layout FILE` spelled it.
            "--output" if v == "artnet" => specs.push(OutArg::Cube),
            "--output" => {
                let (spec, n) = output::parse_spec(v).unwrap_or_else(|e| usage(&e));
                specs.push(OutArg::Spec(spec, n));
            }
            "--leds" | "--fps" | "--name" | "--serve-port" | "--state-dir" | "--start" | "--output-latency-ms"
            | "--web-root" | "--artnet-layout" | "--artnet-bind" | "--engine" | "--voxel-pitch-m"
            | "--mesh-gateway" | "--mesh-state-dir" | "--osc-port" | "--console-port" | "--udp-bind" => {
                flags.insert(a.as_str(), v.clone());
            }
            "--fx-fps" => {
                flags.insert("--fps", v.clone());
            }
            _ => usage(&format!("unknown flag {a}")),
        }
    }
    let num = |k: &str, def: &str| -> f64 {
        let v = flags.get(k).map_or(def, String::as_str);
        v.parse().unwrap_or_else(|_| usage(&format!("{k}: not a number: {v}")))
    };

    // The Art-Net cube layout, if any: one output, placed at `--output artnet`.
    let cube = match flags.get("--artnet-layout") {
        Some(path) => {
            let text = std::fs::read_to_string(path).unwrap_or_else(|e| usage(&format!("--artnet-layout {path}: {e}")));
            Some(Layout::parse(&text).unwrap_or_else(|e| usage(&format!("--artnet-layout {path}: {e}"))))
        }
        None => None,
    };
    let cube_outs = specs.iter().filter(|o| matches!(o, OutArg::Cube)).count();
    match (&cube, cube_outs) {
        (None, 0) | (Some(_), 1) => {}
        (Some(_), 0) => specs.push(OutArg::Cube),
        (None, _) => usage("--output artnet needs --artnet-layout FILE (or give artnet://HOST)"),
        (Some(_), _) => usage("--output artnet given more than once"),
    }
    let artnet_bind: Option<std::net::IpAddr> = flags
        .get("--artnet-bind")
        .map(|ip| ip.parse().unwrap_or_else(|_| usage(&format!("--artnet-bind {ip}: not an IP address"))));
    let engine = match flags.get("--engine").map(String::as_str) {
        None if cube.is_some() => Engine::Firmware,
        None | Some("host") => Engine::Host,
        Some("firmware") => Engine::Firmware,
        Some(e) => usage(&format!("--engine {e}: expected host or firmware")),
    };
    let firmware = engine == Engine::Firmware;
    let udp = UdpRun {
        bind: flags
            .get("--udp-bind")
            .map_or(Ok([0, 0, 0, 0].into()), |ip| ip.parse())
            .unwrap_or_else(|_| usage("--udp-bind: not an IP address")),
        osc_port: num("--osc-port", "9000") as u16,
        console_port: num("--console-port", "9001") as u16,
    };

    if specs.is_empty() {
        specs.push(OutArg::Spec(output::Spec::Null, None));
    }
    let counts: Vec<Option<usize>> = specs
        .iter()
        .map(|o| match o {
            OutArg::Spec(_, n) => *n,
            OutArg::Cube => cube.as_ref().map(Layout::led_count),
        })
        .collect();
    let counted: usize = counts.iter().flatten().sum();
    let leds = match flags.get("--leds") {
        Some(_) => num("--leds", "0") as usize,
        None => counted,
    };
    if leds == 0 {
        usage("give --leds N (or a #N pixel count on each --output)");
    }
    let fps = num("--fps", "40").clamp(1.0, 240.0);
    let port = num("--serve-port", if firmware { "443" } else { "8443" }) as u16;
    let start_leds = num("--start", "0") as u32;
    let latency_ms = num("--output-latency-ms", "0").round() as i64;
    let pitch_m = num("--voxel-pitch-m", "0.05") as f32;
    let default_name = if firmware { "splanc-player" } else { "Splanc Host" };
    let name = flags.get("--name").cloned().unwrap_or_else(|| default_name.into());
    let state_dir = match flags.get("--state-dir") {
        Some(d) if d.is_empty() => None,
        Some(d) => Some(PathBuf::from(d)),
        None if firmware => std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".splanc-player")),
        None => default_state_dir(port),
    };

    // Mesh membership through a gateway fixture (docs/host-player.md "Mesh"), either
    // engine: the key + mesh state default to <state-dir>/mesh.
    let mesh = flags.get("--mesh-gateway").map(|g| MeshArgs {
        gateway: ledmapper_host_mesh::parse_gateway(g).unwrap_or_else(|e| usage(&e)),
        state_dir: flags.get("--mesh-state-dir").map(PathBuf::from).or_else(|| state_dir.as_ref().map(|d| d.join("mesh"))),
    });

    let ranges = output::layout(&counts, leds);
    let mut outs: Vec<(Box<dyn output::Output>, _)> = Vec::new();
    let mut cube_layout = cube.clone();
    for (o, r) in specs.iter().zip(ranges) {
        let out: Box<dyn output::Output> = match o {
            OutArg::Spec(spec, _) => output::open(spec)?,
            OutArg::Cube => {
                let layout = cube_layout.take().expect("one cube output");
                Box::new(ArtNetCubeOutput::open(layout, artnet_bind).map_err(|e| format!("Art-Net socket: {e}"))?)
            }
        };
        outs.push((out, r));
    }
    let mut outputs = Outputs::new(outs);
    for d in outputs.describe() {
        hlog!("player_host: output {d}");
    }

    if firmware {
        let fw = FirmwareRun { leds, fps, port, start_leds, name, state_dir, cube, pitch_m, mdns: !no_mdns, mesh, udp };
        return run_firmware(fw, outputs, flags.get("--web-root").cloned());
    }

    let epoch = Instant::now();
    let mut core = Player::new("host-player-0001", leds as u32);
    core.set_identity(&pseudo_mac(&name, port), &name);
    // The effects features (incl. time_base) + the output latency report.
    let features: Vec<&'static str> = fx::FEATURES.iter().copied().chain([clock::latency_feature(latency_ms)]).collect();
    core.set_features(Vec::leak(features), u32::from(ledmapper_fx_vm::FORMAT_VERSION));
    hlog!("player_host: output latency offset {latency_ms} ms (renders ahead of the shared time base)");
    // One logical channel carrying the whole strip; the controllers do their
    // own colour order, so the default here is RGB (pass-through).
    core.set_output_caps(1, leds.max(8192) as u32);
    core.seed_led_count(0, leds as u32);
    core.set_hw_defaults(0, -1, color_order_index("RGB").unwrap_or(0));
    let player: SharedPlayer = Arc::new(Mutex::new(core));

    let fx = Arc::new(Mutex::new(HostFx::new(state_dir.clone())));
    fx.lock().unwrap().restore(&mut player.lock().unwrap());
    let _ = server::HOST_FX.set(fx.clone());
    start_udp(&udp, fx.clone());
    if let Some(d) = &state_dir {
        player.lock().unwrap().restore_brightness(kept::load(d));
        let p = player.clone();
        kept::spawn(d.clone(), move || {
            let mut p = p.lock().unwrap();
            let v = p.kept_brightness.due(server::now_ms(epoch))?;
            p.kept_brightness.wrote(v);
            Some(v)
        })?;
    }
    match &state_dir {
        Some(d) => hlog!("player_host: state in {}", d.display()),
        None => hlog!("player_host: no state dir; map + effect are memory-only"),
    }

    if start_leds > 0 {
        session::start_mapping(&mut player.lock().unwrap(), start_leds, 1000.0 / fps, 1.0, 0)
            .ok_or("core rejected start_mapping")?;
    }

    // Render on its own OS thread, paced to absolute deadlines. The player lock
    // is held only to compute the mapping/counting frame; the effects lock only
    // to shade (never both: see fx.rs).
    {
        let player = player.clone();
        let period = Duration::from_secs_f64(1.0 / fps);
        std::thread::Builder::new()
            .name("render".into())
            .stack_size(4 * 1024 * 1024)
            .spawn(move || {
                hlog!("player_host: rendering {leds} LEDs @ {fps} fps");
                let mut next = Instant::now();
                let mut err_logged = false;
                loop {
                    // The player clock: the SAME epoch the WS task stamps
                    // TimeSyncPong with (server::now_ms), so a time base the
                    // bridge set is on this clock.
                    let now_us = epoch.elapsed().as_micros() as i64;
                    // Frame boundary: scheduled commands (apply_at) due by the
                    // time this frame lights, i.e. now + the output latency.
                    server::apply_due(&player, now_us / 1000 + latency_ms);
                    let (pattern, n, order, brightness, time_base) = {
                        let mut p = player.lock().unwrap();
                        let pattern = render_colors(&p, now_us);
                        if let Some((_, Some(seq))) = &pattern {
                            p.record_frame_shown(*seq, now_us as u32);
                        }
                        let n = p.led_count(0).map_or(leds, |c| c as usize).min(leds);
                        (pattern, n, p.hw_color_order_perm(0), p.output_brightness(), p.time_base_ms())
                    };
                    let t = FrameTime::sample(now_us, time_base, latency_ms);
                    let frame = match pattern {
                        Some((px, _)) => px,
                        None => match fx.lock().unwrap().render(t, n, brightness) {
                            Some(px) => px.into_iter().map(|c| to_wire(c, order)).collect(),
                            None => Vec::new(), // idle: dark
                        },
                    };
                    match outputs.send(&frame) {
                        Ok(()) => err_logged = false,
                        Err(e) if !err_logged => {
                            err_logged = true;
                            hlog!("player_host: output send failed ({e}); retrying each frame");
                        }
                        Err(_) => {}
                    }
                    next += period;
                    let now = Instant::now();
                    if next > now {
                        std::thread::sleep(next - now);
                    } else {
                        next = now; // fell behind: don't burst to catch up
                    }
                }
            })?;
    }

    // The mesh member, its link address the welcome's MAC (the app ties the two).
    if let Some(m) = mesh {
        m.spawn(&pseudo_mac(&name, port), fps, player.clone(), epoch)?;
    }

    if let Some(root) = flags.get("--web-root") {
        let root = std::fs::canonicalize(root).unwrap_or_else(|e| usage(&format!("--web-root {root}: {e}")));
        hlog!("player_host: serving {} over https", root.display());
        let _ = server::WEB_ROOT.set(root);
    }

    let addr = std::net::SocketAddr::from(([0, 0, 0, 0], port));
    let config = server::self_signed_config()?;
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(HANDLER_STACK)
        .build()?;
    let host = lan_ip().map_or_else(|| "<this host>".to_string(), |ip| ip.to_string());
    hlog!("player_host: \"{name}\" — add it in the app at wss://{host}:{port}");
    rt.block_on(server::serve(player, addr, config, epoch))?;
    Ok(())
}

/// `--engine firmware`'s settings.
struct FirmwareRun {
    leds: usize,
    fps: f64,
    port: u16,
    start_leds: u32,
    name: String,
    state_dir: Option<PathBuf>,
    cube: Option<Layout>,
    pitch_m: f32,
    mdns: bool,
    mesh: Option<MeshArgs>,
    udp: UdpRun,
}

/// `--mesh-gateway` / `--mesh-state-dir`.
struct MeshArgs {
    gateway: ledmapper_host_mesh::GatewaySpec,
    state_dir: Option<PathBuf>,
}

impl MeshArgs {
    /// Start the mesh member on `engine` (src/host_mesh.rs), link address `mac`.
    fn spawn<H: server::FrameHandler + ?Sized>(
        self,
        mac: &str,
        fps: f64,
        engine: Arc<H>,
        epoch: Instant,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mac = ledmapper_host_mesh::parse_mac(mac).ok_or_else(|| format!("mesh: bad MAC {mac}"))?;
        let o = ledmapper_host_mesh::MeshOpts { gateway: self.gateway, state_dir: self.state_dir, mac, fps: fps.round() as u16 };
        ledmapper_host_mesh::spawn(o, engine, epoch)?;
        Ok(())
    }
}

/// The UDP listeners' settings (`--udp-bind`, `--osc-port`, `--console-port`).
struct UdpRun {
    bind: std::net::IpAddr,
    osc_port: u16,
    console_port: u16,
}

/// Start the firmware's UDP control surfaces (udp_control.rs): the console on
/// udp/9001, then OSC on udp/9000 into `sink`. A port that won't bind (another
/// player on this host has it) is logged and skipped, as the firmware's
/// osc_task does; the player runs on without it.
fn start_udp(udp: &UdpRun, sink: Arc<dyn OscSink>) -> Option<Arc<OscServer>> {
    let UdpRun { bind, osc_port, console_port } = *udp;
    if console_port != 0 {
        match Console::bind(SocketAddr::new(bind, console_port)).and_then(|c| c.spawn().map(|_| c)) {
            Ok(c) => {
                udp_control::install_console(c);
                hlog!("player_host: console on udp/{console_port}: any datagram there subscribes its sender for 2 min");
            }
            Err(e) => hlog!("player_host: console bind {bind}:{console_port} failed ({e}); UDP console disabled"),
        }
    }
    if osc_port == 0 {
        return None;
    }
    match OscServer::bind(SocketAddr::new(bind, osc_port)).and_then(|s| s.spawn(sink).map(|_| s)) {
        Ok(s) => {
            hlog!("player_host: listening for OSC on udp/{osc_port} (the active effect's uniforms, by name)");
            Some(s)
        }
        Err(e) => {
            hlog!("player_host: OSC bind {bind}:{osc_port} failed ({e}); OSC input disabled");
            None
        }
    }
}

/// The player on the firmware's own effects layer (firmware_fx.rs): every
/// client frame goes to it, and it renders every frame.
fn run_firmware(
    run: FirmwareRun,
    mut outputs: Outputs,
    web_root: Option<String>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let FirmwareRun { leds, fps, port, start_leds, name, state_dir, cube, pitch_m, mdns, mesh, udp } = run;
    // The TLS identity persists (cert + device id), so the app's trust and its
    // per-device state survive restarts, as on a device.
    let tls = match &state_dir {
        Some(d) => {
            let t = server::TlsIdentity::load_or_create(d)?;
            if !t.persisted {
                hlog!("player_host: {} not writable: TLS identity is ephemeral (re-trust after restart)", d.display());
            }
            t
        }
        None => server::TlsIdentity::ephemeral()?,
    };
    let fx = FxEngine::new(
        leds as u32,
        &Identity {
            mac: tls.mac.clone(),
            name: name.clone(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            cert_sha256: tls.cert_sha256.clone(),
            cert_persisted: tls.persisted,
        },
    )?;
    if let Some(l) = &cube {
        // Effects run with no capture: the cube's voxels are the map.
        let id = l.map_id(pitch_m);
        fx.seed_map(&id, &l.positions(pitch_m))?;
        hlog!("player_host: seeded map {id}: {} LEDs, {pitch_m} m pitch", l.led_count());
    }
    if start_leds > 0 {
        let frame = session::start_mapping_frame(start_leds, 1000.0 / fps, 1.0).ok_or("start_mapping encodes")?;
        fx.handle(&frame, 0, 0).map_err(|e| format!("start_mapping: {e}"))?;
    }
    let fx = Arc::new(fx);
    let osc = start_udp(&udp, fx.clone());
    let epoch = Instant::now();
    if let Some(d) = &state_dir {
        fx.restore_brightness(kept::load(d));
        let f = fx.clone();
        kept::spawn(d.clone(), move || f.take_kept_brightness(server::now_ms(epoch)))?;
    }

    {
        let fx = fx.clone();
        let period = Duration::from_secs_f64(1.0 / fps);
        std::thread::Builder::new()
            .name("render".into())
            // An unoptimized fx update() runs deep (see HANDLER_STACK).
            .stack_size(HANDLER_STACK)
            .spawn(move || {
                hlog!("player_host: rendering {leds} LEDs @ {fps} fps (firmware effects engine)");
                let mut stats = FrameStats::new(osc);
                let mut next = Instant::now();
                let mut err_logged = false;
                loop {
                    let t0 = Instant::now();
                    let now_ms = server::now_ms(epoch);
                    // Frames the mesh member scheduled (a shared effect at its show-clock
                    // time) land at this frame boundary, before it renders.
                    server::apply_due_on(&*fx, now_ms);
                    let frame = fx.render(now_ms, leds);
                    let t_render = t0.elapsed();
                    match outputs.send(&frame.px) {
                        Ok(()) => err_logged = false,
                        Err(e) if !err_logged => {
                            err_logged = true;
                            hlog!("player_host: output send failed ({e}); retrying each frame");
                        }
                        Err(_) => {}
                    }
                    stats.frame(t0, t_render, t0.elapsed() - t_render, period);
                    next += period;
                    let now = Instant::now();
                    if next > now {
                        std::thread::sleep(next - now);
                    } else {
                        next = now; // fell behind: don't burst to catch up
                    }
                }
            })?;
    }

    // The mesh member on the firmware engine, its link address the TLS identity's
    // device id (the welcome's MAC, so the app ties the two).
    if let Some(m) = mesh {
        m.spawn(&tls.mac, fps, fx.clone(), epoch)?;
    }

    if let Some(root) = web_root {
        let root = std::fs::canonicalize(&root).unwrap_or_else(|e| usage(&format!("--web-root {root}: {e}")));
        let _ = server::WEB_ROOT.set(root);
    }
    let addr = std::net::SocketAddr::from(([0, 0, 0, 0], port));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(HANDLER_STACK)
        .build()?;
    let host = lan_ip().map_or_else(|| "<this host>".to_string(), |ip| ip.to_string());
    hlog!(
        "player_host: \"{name}\" id {} cert sha256 {}: add it in the app at wss://{host}:{port}",
        tls.mac, tls.cert_sha256
    );
    // Advertise like the firmware (`_splanc._tcp`, TXT id/name/fw/path/tls), so the
    // agent and app find the player without an address. Held for the process's life.
    let _advert = if mdns { advertise(&name, port, &tls.mac, env!("CARGO_PKG_VERSION")) } else { None };
    rt.block_on(server::serve(fx, addr, tls.config, epoch))?;
    Ok(())
}

/// Render-loop timing, logged every few seconds: the achieved frame rate (from
/// frame starts), render (engine) and send (output) times, and the frames whose
/// work overran the period.
struct FrameStats {
    since: Instant,
    last_start: Option<Instant>,
    frames: u32,
    render: (Duration, Duration),
    send: (Duration, Duration),
    overruns: u32,
    /// The OSC listener, for its datagram / write counts per window.
    osc: Option<Arc<OscServer>>,
    osc_seen: (u64, u64),
}

impl FrameStats {
    const EVERY: Duration = Duration::from_secs(5);

    fn new(osc: Option<Arc<OscServer>>) -> Self {
        let osc_seen = osc.as_deref().map_or((0, 0), osc_counts);
        Self {
            since: Instant::now(),
            last_start: None,
            frames: 0,
            render: (Duration::ZERO, Duration::ZERO),
            send: (Duration::ZERO, Duration::ZERO),
            overruns: 0,
            osc,
            osc_seen,
        }
    }

    fn frame(&mut self, start: Instant, render: Duration, send: Duration, period: Duration) {
        if self.last_start.is_none() {
            self.since = start;
        }
        self.last_start = Some(start);
        self.frames += 1;
        self.render = (self.render.0 + render, self.render.1.max(render));
        self.send = (self.send.0 + send, self.send.1.max(send));
        self.overruns += u32::from(render + send > period);
        let span = start - self.since;
        if span >= Self::EVERY && self.frames > 1 {
            let n = f64::from(self.frames);
            let ms = |d: Duration| d.as_secs_f64() * 1000.0;
            let osc = match self.osc.as_deref().map(osc_counts) {
                Some((d, w)) => format!(" | osc {} datagrams {} writes", d - self.osc_seen.0, w - self.osc_seen.1),
                None => String::new(),
            };
            hlog!(
                "player_host: {:.1} fps | render {:.2} ms avg {:.2} max | send {:.2} ms avg {:.2} max | {} overruns{osc}",
                f64::from(self.frames - 1) / span.as_secs_f64(),
                ms(self.render.0) / n,
                ms(self.render.1),
                ms(self.send.0) / n,
                ms(self.send.1),
                self.overruns
            );
            *self = Self::new(self.osc.take());
        }
    }
}

fn osc_counts(s: &OscServer) -> (u64, u64) {
    (s.stats.datagrams.load(Ordering::Relaxed), s.stats.writes.load(Ordering::Relaxed))
}

/// Register `_splanc._tcp` with the system's mDNS daemon (macOS `dns-sd`), so
/// nothing competes with mDNSResponder for udp/5353. The registration lives
/// while the returned child does: it runs under `sh` holding our stdin pipe, so
/// when this process exits (however it exits) the pipe closes, `read` returns
/// and the advert is withdrawn instead of lingering.
fn advertise(name: &str, port: u16, mac: &str, fw: &str) -> Option<std::process::Child> {
    if !cfg!(target_os = "macos") {
        hlog!("player_host: mDNS advert only on macOS; add the player by address");
        return None;
    }
    let child = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            r#"dns-sd -R "$0" _splanc._tcp local "$1" "id=$2" "name=$0" "fw=$3" "path=/.well-known/splanc.json" "tls=ready" >/dev/null & p=$!; read _; kill $p"#,
            name,
            &port.to_string(),
            mac,
            fw,
        ])
        .stdin(std::process::Stdio::piped())
        .spawn();
    match child {
        Ok(c) => {
            hlog!("player_host: advertising {name} as _splanc._tcp on port {port}");
            Some(c)
        }
        Err(e) => {
            hlog!("player_host: mDNS advert failed ({e}); add the player by address");
            None
        }
    }
}
