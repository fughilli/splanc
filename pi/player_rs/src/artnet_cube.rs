//! Art-Net output for voxel cubes laid out by a layout file: the host player's
//! `--artnet-layout FILE` output (`player_host`, see output.rs for the trait).
//!
//! Plain `artnet://host?universe=U` (output.rs) sends a strip as consecutive
//! universes. A volumetric display needs more: each cube is fed by one or more
//! pixel controllers (e.g. GICO-6612PRO), each carrying some of the cube's Z
//! slices, in the cube's own axis orientation. A layout file (one row per
//! controller) places each controller's cube in a shared WORLD voxel grid:
//!
//! ```text
//! Controller IP  Port  Size      Offset      Z Slices  Orientation  [Universe]
//! 2.0.99.5       6454  20,20,20  10,10,10    0:10:1    Y,X,-Z
//! ```
//!
//! The player's LED index space is that world grid, `[z][y][x]` over the
//! bounding box of every controller's cube (`i = (z * H + y) * W + x`), so a
//! voxel shared by two cubes (a physical cube mirroring a simulated one) is one
//! LED driven to both. Each controller then shows its cube's slice of the world.
//!
//! The wire format is byte-compatible with the volumetric-display sender
//! (`vd-prod/sender.py` `apply_orientation_transform` + `ArtNetController.send_dmx`),
//! and byte-identical to the earlier `player --output artnet` this replaces
//! (tests/artnet_cube.rs checks that against the old code):
//!
//! * the cube's world slice (numpy `[Z, Y, X]`) is flipped on every `-`-signed
//!   axis, then transposed so that `transpose_axes[axis(orientation[i])] = 2 - i`;
//! * the k-th Z slice the controller carries goes out as the k-th layer, row-major
//!   RGB, chunked into 510-byte (170-pixel) ArtDmx packets (sequence 0) on
//!   universes `base + k * per_layer ..` (`per_layer` = 3 for a 20×20 layer);
//! * every controller's frame ends with an ArtSync.

use crate::output::{artnet_packets, artnet_sync, Output, ARTNET_PX_PER_UNIVERSE};
use crate::wire::Rgb;
use std::io;
use std::net::{IpAddr, SocketAddr, UdpSocket};

/// A cube orientation: which numpy axes (`0 = Z, 1 = Y, 2 = X`) are flipped,
/// and the transpose applied after flipping (vd-prod's `transpose_axes`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Orientation {
    flip: [bool; 3],
    transpose: [usize; 3],
}

impl Orientation {
    /// Parse `"X,Y,Z"`, `"Y,X,-Z"`, … — each axis exactly once, `-` to flip.
    pub fn parse(s: &str) -> Result<Self, String> {
        let parts: Vec<&str> = s.split(',').map(str::trim).collect();
        if parts.len() != 3 {
            return Err(format!("orientation {s:?}: expected 3 axes"));
        }
        let mut flip = [false; 3];
        let mut transpose = [usize::MAX; 3];
        for (i, part) in parts.iter().enumerate() {
            let (neg, name) = match part.strip_prefix('-') {
                Some(n) => (true, n),
                None => (false, *part),
            };
            let axis = match name.to_ascii_uppercase().as_str() {
                "X" => 2,
                "Y" => 1,
                "Z" => 0,
                _ => return Err(format!("orientation {s:?}: bad axis {part:?}")),
            };
            if transpose[axis] != usize::MAX {
                return Err(format!("orientation {s:?}: axis {name} repeated"));
            }
            flip[axis] = neg;
            transpose[axis] = 2 - i;
        }
        Ok(Self { flip, transpose })
    }

    /// The source index (numpy `[z, y, x]` into the cube's world slice of
    /// `shape`) that lands at output index `o` after flip + transpose.
    fn source(&self, shape: [usize; 3], o: [usize; 3]) -> [usize; 3] {
        // numpy transpose: out[o] = in[p] where p[transpose[i]] = o[i].
        let mut p = [0; 3];
        for i in 0..3 {
            p[self.transpose[i]] = o[i];
        }
        for a in 0..3 {
            if self.flip[a] {
                p[a] = shape[a] - 1 - p[a];
            }
        }
        p
    }

    /// The output shape for an input `shape` (both numpy `[z, y, x]`).
    fn out_shape(&self, shape: [usize; 3]) -> [usize; 3] {
        [shape[self.transpose[0]], shape[self.transpose[1]], shape[self.transpose[2]]]
    }
}

/// One row of the layout file.
#[derive(Clone, Debug, PartialEq)]
pub struct ControllerSpec {
    pub addr: SocketAddr,
    /// Cube size in voxels, `[x, y, z]`.
    pub size: [usize; 3],
    /// Cube origin in world voxels, `[x, y, z]`.
    pub offset: [i64; 3],
    /// The Z slices this controller carries, in send order (`start:stop:step`).
    pub z_slices: Vec<usize>,
    pub orientation: Orientation,
    pub base_universe: u16,
}

fn triple<T: std::str::FromStr>(s: &str, what: &str) -> Result<[T; 3], String> {
    let v: Vec<T> = s
        .split(',')
        .map(|p| p.trim().parse::<T>())
        .collect::<Result<_, _>>()
        .map_err(|_| format!("bad {what} {s:?}"))?;
    <[T; 3]>::try_from(v).map_err(|_| format!("bad {what} {s:?}: expected 3 values"))
}

/// `start:stop:step` (Python range semantics, positive step) → the indices.
fn parse_slices(s: &str) -> Result<Vec<usize>, String> {
    let v: Vec<usize> = s
        .split(':')
        .map(|p| p.trim().parse::<usize>())
        .collect::<Result<_, _>>()
        .map_err(|_| format!("bad Z slices {s:?}"))?;
    let (start, stop, step) = match v[..] {
        [start, stop] => (start, stop, 1),
        [start, stop, step] if step > 0 => (start, stop, step),
        _ => return Err(format!("bad Z slices {s:?}: expected start:stop[:step]")),
    };
    Ok((start..stop).step_by(step).collect())
}

/// Parse one layout row. Columns are whitespace-separated; a comma-separated
/// triple may contain spaces after its commas (`0, 10, 0`).
pub fn parse_row(line: &str) -> Result<ControllerSpec, String> {
    // Glue "0, 10, 0" back into one token before splitting on whitespace.
    let mut glued = String::with_capacity(line.len());
    let mut after_comma = false;
    for c in line.chars() {
        if c.is_whitespace() && after_comma {
            continue;
        }
        after_comma = c == ',';
        glued.push(c);
    }
    let cols: Vec<&str> = glued.split_whitespace().collect();
    if cols.len() != 6 && cols.len() != 7 {
        return Err(format!(
            "expected 6 or 7 columns (ip port size offset z_slices orientation [universe]), got {}",
            cols.len()
        ));
    }
    let ip: IpAddr = cols[0].parse().map_err(|_| format!("bad IP {:?}", cols[0]))?;
    let port: u16 = cols[1].parse().map_err(|_| format!("bad port {:?}", cols[1]))?;
    let size: [usize; 3] = triple(cols[2], "size")?;
    if size.contains(&0) {
        return Err(format!("bad size {:?}: zero extent", cols[2]));
    }
    let base_universe = match cols.get(6) {
        Some(u) => u.parse().map_err(|_| format!("bad universe {u:?}"))?,
        None => 0,
    };
    Ok(ControllerSpec {
        addr: SocketAddr::new(ip, port),
        size,
        offset: triple(cols[3], "offset")?,
        z_slices: parse_slices(cols[4])?,
        orientation: Orientation::parse(cols[5])?,
        base_universe,
    })
}

/// A controller resolved against the world grid.
#[derive(Clone, Debug)]
pub struct Controller {
    pub addr: SocketAddr,
    pub base_universe: u16,
    /// Universes one layer spans (3 for a 400-pixel layer).
    pub universes_per_layer: u16,
    /// Per layer, in send order: the world LED index of each pixel, row-major.
    pub layers: Vec<Vec<u32>>,
}

/// The whole voxel fixture: the world grid and every controller feeding it.
#[derive(Clone, Debug)]
pub struct Layout {
    /// World grid extent in voxels, `[x, y, z]`.
    pub dims: [usize; 3],
    /// World voxel coordinate of LED 0, `[x, y, z]`.
    pub origin: [i64; 3],
    pub controllers: Vec<Controller>,
}

impl Layout {
    /// Parse a layout file: one controller per line; blank lines, `#` comments
    /// and a header row (first column not an IP address) are skipped.
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut specs = Vec::new();
        let mut header_ok = true; // only the first non-blank row may be a header
        for (n, line) in text.lines().enumerate() {
            let line = line.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let first = line.split_whitespace().next().unwrap_or("");
            if std::mem::take(&mut header_ok) && first.parse::<IpAddr>().is_err() {
                continue;
            }
            specs.push(parse_row(line).map_err(|e| format!("line {}: {e}", n + 1))?);
        }
        Self::from_specs(&specs)
    }

    pub fn from_specs(specs: &[ControllerSpec]) -> Result<Self, String> {
        if specs.is_empty() {
            return Err("layout has no controllers".into());
        }
        let mut lo = [i64::MAX; 3];
        let mut hi = [i64::MIN; 3];
        for s in specs {
            for a in 0..3 {
                lo[a] = lo[a].min(s.offset[a]);
                hi[a] = hi[a].max(s.offset[a] + s.size[a] as i64);
            }
        }
        let dims = [0, 1, 2].map(|a| (hi[a] - lo[a]) as usize);
        if dims.iter().product::<usize>() > u32::MAX as usize {
            return Err("world grid too large".into());
        }
        let controllers = specs.iter().map(|s| resolve(s, lo, dims)).collect::<Result<_, _>>()?;
        Ok(Self { dims, origin: lo, controllers })
    }

    /// LEDs in the world grid (the player's LED count).
    pub fn led_count(&self) -> usize {
        self.dims.iter().product()
    }

    /// World voxel `[x, y, z]` of LED `i`.
    pub fn voxel(&self, i: usize) -> [i64; 3] {
        let [w, h, _] = self.dims;
        let o = self.origin;
        [o[0] + (i % w) as i64, o[1] + (i / w % h) as i64, o[2] + (i / (w * h)) as i64]
    }

    /// LED index of world voxel `[x, y, z]`, if it's in the grid.
    pub fn voxel_index(&self, v: [i64; 3]) -> Option<usize> {
        let r = [0, 1, 2].map(|a| v[a] - self.origin[a]);
        if (0..3).any(|a| r[a] < 0 || r[a] >= self.dims[a] as i64) {
            return None;
        }
        Some(((r[2] as usize * self.dims[1]) + r[1] as usize) * self.dims[0] + r[0] as usize)
    }

    /// Each LED's position in metres for the effects map: its world voxel
    /// (relative to the grid's corner) times `pitch`. The volumetric-display
    /// world counts Y DOWN like an image (raster row 0 is the top layer), while
    /// splanc maps are +Y up, so Y is flipped: the top row sits at the highest y.
    pub fn positions(&self, pitch_m: f32) -> Vec<[f32; 3]> {
        let top = self.dims[1] as i64 - 1;
        (0..self.led_count())
            .map(|i| {
                let v = self.voxel(i);
                let r = [0, 1, 2].map(|a| v[a] - self.origin[a]);
                [r[0] as f32 * pitch_m, (top - r[1]) as f32 * pitch_m, r[2] as f32 * pitch_m]
            })
            .collect()
    }

    /// The map id the effects engine stores the voxel map under. It names the
    /// geometry: the app's map library dedupes by it, so a changed layout or
    /// pitch must not reuse a cached copy. (Same id the earlier player used.)
    pub fn map_id(&self, pitch_m: f32) -> String {
        format!(
            "voxels-{}x{}x{}-{}mm-yup",
            self.dims[0],
            self.dims[1],
            self.dims[2],
            (pitch_m * 1000.0).round() as i64
        )
    }

    /// Every packet for one frame, in send order: per controller, its ArtDmx
    /// packets (sequence 0) then an ArtSync. `px` is indexed by world LED, in
    /// wire order already (the render loop applied the colour order); LEDs past
    /// its end are dark.
    pub fn packets(&self, px: &[Rgb]) -> Vec<(SocketAddr, Vec<u8>)> {
        let mut out = Vec::new();
        let mut layer: Vec<Rgb> = Vec::new();
        for c in &self.controllers {
            for (k, leds) in c.layers.iter().enumerate() {
                layer.clear();
                layer.extend(leds.iter().map(|&i| px.get(i as usize).copied().unwrap_or([0, 0, 0])));
                let base = c.base_universe.wrapping_add((k as u16).wrapping_mul(c.universes_per_layer));
                out.extend(artnet_packets(&layer, base, 0).into_iter().map(|p| (c.addr, p)));
            }
            out.push((c.addr, artnet_sync()));
        }
        out
    }
}

fn resolve(s: &ControllerSpec, lo: [i64; 3], dims: [usize; 3]) -> Result<Controller, String> {
    let shape = [s.size[2], s.size[1], s.size[0]]; // numpy [z, y, x]
    let out = s.orientation.out_shape(shape);
    // vd-prod writes the transposed slice back into a cube-shaped raster, so an
    // orientation that swaps unequal extents has no defined layout.
    if out != shape {
        return Err(format!("{}: orientation swaps unequal cube extents {:?}", s.addr, s.size));
    }
    let layers = s
        .z_slices
        .iter()
        .map(|&z| {
            if z >= out[0] {
                return Err(format!("{}: Z slice {z} outside the cube", s.addr));
            }
            let mut leds = Vec::with_capacity(out[1] * out[2]);
            for r in 0..out[1] {
                for c in 0..out[2] {
                    let [pz, py, px] = s.orientation.source(shape, [z, r, c]);
                    let wx = (s.offset[0] + px as i64 - lo[0]) as usize;
                    let wy = (s.offset[1] + py as i64 - lo[1]) as usize;
                    let wz = (s.offset[2] + pz as i64 - lo[2]) as usize;
                    leds.push(((wz * dims[1] + wy) * dims[0] + wx) as u32);
                }
            }
            Ok(leds)
        })
        .collect::<Result<Vec<_>, String>>()?;
    let px_per_layer = out[1] * out[2];
    Ok(Controller {
        addr: s.addr,
        base_universe: s.base_universe,
        universes_per_layer: px_per_layer.div_ceil(ARTNET_PX_PER_UNIVERSE) as u16,
        layers,
    })
}

/// The layout's sender: one UDP socket for the controllers on the network, and
/// one for loopback destinations (a local simulator), since a socket bound to the
/// controllers' interface can't send to 127.0.0.1 (EADDRNOTAVAIL on macOS).
pub struct ArtNetCubeOutput {
    /// None until `bind` exists: at login the controllers' interface may not be
    /// up yet, so a failed bind is retried each frame rather than fatal.
    sock: Option<UdpSocket>,
    loopback: UdpSocket,
    layout: Layout,
    bind: Option<IpAddr>,
}

fn bind_socket(bind: Option<IpAddr>) -> io::Result<UdpSocket> {
    let ip = bind.unwrap_or(IpAddr::from([0, 0, 0, 0]));
    let sock = UdpSocket::bind(SocketAddr::new(ip, 0))?;
    sock.set_broadcast(true)?;
    Ok(sock)
}

impl ArtNetCubeOutput {
    /// Bind the sending socket (to `bind`, e.g. the interface on the controllers'
    /// 2.x.x.x network, else any) with broadcast enabled. A `bind` address that
    /// isn't up yet is logged and retried on every frame.
    pub fn open(layout: Layout, bind: Option<IpAddr>) -> io::Result<Self> {
        let sock = match (bind_socket(bind), bind) {
            (Ok(s), _) => Some(s),
            (Err(e), Some(ip)) => {
                eprintln!("player_host: Art-Net bind to {ip} failed ({e}); retrying each frame");
                None
            }
            (Err(e), None) => return Err(e),
        };
        let loopback = UdpSocket::bind(SocketAddr::new(IpAddr::from([127, 0, 0, 1]), 0))?;
        Ok(Self { sock, loopback, layout, bind })
    }

    pub fn layout(&self) -> &Layout {
        &self.layout
    }
}

impl Output for ArtNetCubeOutput {
    /// Send one frame to every controller. A controller that refuses a packet
    /// (unreachable, no route) doesn't stop the others; the first error is
    /// returned after the whole frame has been attempted.
    fn send(&mut self, px: &[Rgb]) -> io::Result<()> {
        let mut first_err = None;
        if self.sock.is_none() {
            match bind_socket(self.bind) {
                Ok(s) => self.sock = Some(s),
                Err(e) => first_err = Some(e),
            }
        }
        for (addr, p) in self.layout.packets(px) {
            let sock = if addr.ip().is_loopback() { Some(&self.loopback) } else { self.sock.as_ref() };
            if let Some(Err(e)) = sock.map(|s| s.send_to(&p, addr)) {
                first_err.get_or_insert(e);
            }
        }
        first_err.map_or(Ok(()), Err)
    }

    fn describe(&self) -> String {
        let l = &self.layout;
        let from = self.bind.map_or_else(String::new, |ip| format!(" from {ip}"));
        format!(
            "artnet cube layout: {} LEDs ({}x{}x{}) to {} controllers{from}",
            l.led_count(),
            l.dims[0],
            l.dims[1],
            l.dims[2],
            l.controllers.len()
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::{to_wire, GRB};

    /// A rig with four simulated cubes (X,Y,Z) plus one physical cube split
    /// across two controllers (Y,X,-Z) at the world centre.
    const RIG: &str = "\
Controller IP\tPort\tSize\tOffset\tZ Slices\tOrientation
127.0.0.1\t6454\t20,20,20\t0, 10, 0\t0:20:1\tX,Y,Z
127.0.0.1\t6455\t20,20,20\t20,10, 0\t0:20:1\tX,Y,Z
127.0.0.1\t6456\t20,20,20\t0, 10,20\t0:20:1\tX,Y,Z
127.0.0.1\t6457\t20,20,20\t20,10,20\t0:20:1\tX,Y,Z
2.0.99.5\t6454\t20,20,20\t10, 10, 10\t0:10:1\tY,X,-Z
2.0.99.6\t6454\t20,20,20\t10, 10, 10\t10:20:1\tY,X,-Z
";

    /// The cube's own layout file, as shipped.
    const CUBE: &str = include_str!("../artnet_cube.tsv");

    /// World voxel of a controller pixel (layer, row-major index within it).
    fn px_voxel(l: &Layout, c: usize, layer: usize, i: usize) -> [i64; 3] {
        l.voxel(l.controllers[c].layers[layer][i] as usize)
    }

    #[test]
    fn parses_tabs_or_spaces_and_skips_header() {
        let spaced = RIG.replace('\t', "    ");
        for text in [RIG, spaced.as_str()] {
            let l = Layout::parse(text).unwrap();
            assert_eq!(l.controllers.len(), 6);
            assert_eq!(l.dims, [40, 20, 40]);
            assert_eq!(l.origin, [0, 10, 0]);
            assert_eq!(l.led_count(), 32_000);
            let phys = &l.controllers[4];
            assert_eq!(phys.addr, "2.0.99.5:6454".parse().unwrap());
            assert_eq!(phys.layers.len(), 10);
            assert_eq!(phys.universes_per_layer, 3);
        }
    }

    #[test]
    fn the_cube_layout_file() {
        let l = Layout::parse(CUBE).unwrap();
        assert_eq!((l.dims, l.origin, l.led_count()), ([20, 20, 20], [10, 10, 10], 8000));
        assert_eq!(l.controllers.len(), 2);
        for (c, ip, z0) in [(0, "2.0.99.5", 19), (1, "2.0.99.6", 9)] {
            let ctl = &l.controllers[c];
            assert_eq!(ctl.addr, format!("{ip}:6454").parse().unwrap());
            assert_eq!((ctl.base_universe, ctl.universes_per_layer, ctl.layers.len()), (0, 3, 10));
            // Y,X,-Z: a layer's rows walk world x, its columns world y; cube Z
            // slice k is world z 19 - k (relative to the grid).
            assert_eq!(px_voxel(&l, c, 0, 0), [10, 10, 10 + z0]);
            assert_eq!(px_voxel(&l, c, 0, 1), [10, 11, 10 + z0]);
            assert_eq!(px_voxel(&l, c, 0, 20), [11, 10, 10 + z0]);
        }
        assert_eq!(l.map_id(0.05), "voxels-20x20x20-50mm-yup");
        // The two controllers together cover the cube exactly once.
        let mut seen: Vec<u32> = l.controllers.iter().flat_map(|c| c.layers.iter().flatten().copied()).collect();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen, (0..8000).collect::<Vec<u32>>());
    }

    #[test]
    fn rejects_bad_rows() {
        assert!(parse_row("1.2.3.4 6454 20,20 0,0,0 0:20 X,Y,Z").is_err());
        assert!(parse_row("1.2.3.4 6454 20,20,20 0,0,0 0:20 X,X,Z").is_err());
        assert!(parse_row("1.2.3.4 6454 20,20,20 0,0,0 0:20:0 X,Y,Z").is_err());
        assert!(parse_row("1.2.3.4 6454 20,20,20 0,0,0 0:20 X,Y").is_err());
        assert!(Layout::parse("1.2.3.4 6454 4,4,4 0,0,0 0:5 X,Y,Z").is_err()); // slice 4 past cube
        assert!(Layout::parse("1.2.3.4 6454 4,2,4 0,0,0 0:4 Y,X,Z").is_err()); // swaps 4 vs 2
        assert_eq!(parse_row("1.2.3.4 6454 2,2,2 0,0,0 0:2 X,Y,Z 7").unwrap().base_universe, 7);
        // Only the first row may be a header: a later non-IP row is an error.
        let l = Layout::parse("# rig\n\nIP Port Size\n1.2.3.4 6454 2,2,2 0,0,0 0:2 X,Y,Z\n");
        assert_eq!(l.unwrap().controllers.len(), 1);
        assert!(Layout::parse("1.2.3.4 6454 2,2,2 0,0,0 0:2 X,Y,Z\nbogus row\n").is_err());
        assert!(Layout::parse("# nothing\n").is_err());
    }

    /// Goldens from vd-prod's `apply_orientation_transform` run on a labelled
    /// 3×3×3 cube: cube-data indices 0, 1, 3, 9, 26 → world (x, y, z).
    #[test]
    fn orientation_matches_vd_prod_goldens() {
        let cases: [(&str, [[i64; 3]; 5]); 3] = [
            ("X,Y,Z", [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [2, 2, 2]]),
            ("Y,X,-Z", [[0, 0, 2], [0, 1, 2], [1, 0, 2], [0, 0, 1], [2, 2, 0]]),
            ("-Z,Y,X", [[0, 0, 2], [0, 0, 1], [0, 1, 2], [1, 0, 2], [2, 2, 0]]),
        ];
        for (ori, want) in cases {
            let l = Layout::parse(&format!("10.0.0.1 6454 3,3,3 0,0,0 0:3 {ori}")).unwrap();
            for (idx, w) in [0usize, 1, 3, 9, 26].into_iter().zip(want) {
                assert_eq!(px_voxel(&l, 0, idx / 9, idx % 9), w, "{ori} index {idx}");
            }
        }
    }

    #[test]
    fn physical_cube_halves_cover_the_centre_once() {
        let l = Layout::parse(RIG).unwrap();
        // .5 carries cube Z slices 0..10, which -Z maps to world z 29..20;
        // .6 carries 10..20 -> world z 19..10.
        assert_eq!(px_voxel(&l, 4, 0, 0), [10, 10, 29]);
        assert_eq!(px_voxel(&l, 4, 0, 1), [10, 11, 29]);
        assert_eq!(px_voxel(&l, 4, 0, 20), [11, 10, 29]);
        assert_eq!(px_voxel(&l, 5, 9, 399), [29, 29, 10]);
        let mut seen: Vec<u32> = l.controllers[4..].iter().flat_map(|c| c.layers.iter().flatten().copied()).collect();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), 8000, "both halves together cover the cube exactly once");
        let sim: std::collections::HashSet<u32> =
            l.controllers[..4].iter().flat_map(|c| c.layers.iter().flatten().copied()).collect();
        assert_eq!(sim.len(), 32_000);
        assert!(seen.iter().all(|i| sim.contains(i)));
    }

    #[test]
    fn frame_packets_universes_and_bytes() {
        let l = Layout::parse(RIG).unwrap();
        let mut colors = vec![[0u8; 3]; l.led_count()];
        let first = l.controllers[4].layers[0][0] as usize;
        colors[first] = [10, 20, 30];
        let pk = l.packets(&colors);
        // 4 sim cubes x 20 layers x 3 + 2 physical x 10 x 3, plus 6 syncs.
        assert_eq!(pk.len(), 4 * 60 + 2 * 30 + 6);
        let phys: Vec<_> = pk.iter().filter(|(a, _)| *a == "2.0.99.5:6454".parse().unwrap()).collect();
        assert_eq!(phys.len(), 31);
        let universes: Vec<u16> = phys[..30].iter().map(|(_, p)| u16::from_le_bytes([p[14], p[15]])).collect();
        assert_eq!(universes, (0..30).collect::<Vec<u16>>());
        let lens: Vec<usize> = phys[..3].iter().map(|(_, p)| p.len() - 18).collect();
        assert_eq!(lens, [510, 510, 180]);
        assert!(phys[..30].iter().all(|(_, p)| p[12] == 0), "ArtDmx sequence 0 (disabled)");
        assert_eq!(&phys[0].1[18..21], &[10, 20, 30]);
        assert_eq!(phys[30].1, b"Art-Net\0\x00\x52\x00\x0e\x00\x00".to_vec(), "ArtSync ends the frame");
        // The frame is sent in wire order: the render loop permutes, not the output.
        let grb: Vec<Rgb> = colors.iter().map(|&c| to_wire(c, GRB)).collect();
        let pk = l.packets(&grb);
        let first_phys = pk.iter().find(|(a, _)| a.ip() == phys[0].0.ip()).unwrap();
        assert_eq!(&first_phys.1[18..21], &[20, 10, 30]);
    }

    #[test]
    fn base_universe_offsets_every_layer() {
        let l = Layout::parse("10.0.0.1 6454 20,20,20 0,0,0 0:2 X,Y,Z 100").unwrap();
        let pk = l.packets(&[]);
        let universes: Vec<u16> = pk[..6].iter().map(|(_, p)| u16::from_le_bytes([p[14], p[15]])).collect();
        assert_eq!(universes, [100, 101, 102, 103, 104, 105]);
    }

    #[test]
    fn positions_are_y_up() {
        // Raster row 0 (world y = origin) is the TOP of the display.
        let l = Layout::parse("10.0.0.1 6454 2,3,2 5,10,5 0:2 X,Y,Z").unwrap();
        let p = l.positions(0.5);
        let at = |x: i64, y: i64, z: i64| p[l.voxel_index([x, y, z]).unwrap()];
        assert_eq!(at(5, 10, 5), [0.0, 1.0, 0.0], "row 0 is highest");
        assert_eq!(at(5, 12, 5), [0.0, 0.0, 0.0], "last row is the floor");
        assert_eq!(at(6, 11, 6), [0.5, 0.5, 0.5]);
    }

    #[test]
    fn an_unavailable_bind_address_is_retried_not_fatal() {
        // TEST-NET-3: never a local address, so the bind fails (EADDRNOTAVAIL).
        let bind = Some(IpAddr::from([203, 0, 113, 7]));
        let l = Layout::parse("10.0.0.1 6454 2,2,2 0,0,0 0:2 X,Y,Z").unwrap();
        let mut out = ArtNetCubeOutput::open(l, bind).expect("opens without the interface");
        assert!(out.send(&[[1, 2, 3]]).is_err(), "each frame reports the missing interface");
        assert!(out.describe().ends_with("from 203.0.113.7"));
    }

    #[test]
    fn short_colour_buffer_is_dark() {
        let l = Layout::parse("10.0.0.1 6454 2,2,2 0,0,0 0:2 X,Y,Z").unwrap();
        let pk = l.packets(&[[255, 255, 255]]);
        assert_eq!(&pk[0].1[18..], &[255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
}
