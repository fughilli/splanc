//! The Art-Net cube output (src/artnet_cube.rs) against the code it replaces: the
//! earlier `player --output artnet` sender, compiled in verbatim as an oracle
//! (tests/oracle/artnet_v0.rs). Same layout file, same frame -> the same
//! datagrams, byte for byte and in the same order, both as packet lists and off
//! real UDP sockets through the host player's output path (`Outputs`).

/// The oracle reaches its colour helpers as `crate::wire`.
mod wire {
    pub use ledmapper_player_rs::wire::*;
}
#[path = "oracle/artnet_v0.rs"]
#[allow(dead_code, clippy::all)]
mod artnet_v0;

use ledmapper_player_rs::artnet_cube::{ArtNetCubeOutput, Layout};
use ledmapper_player_rs::output::{self, Output, Outputs};
use ledmapper_player_rs::wire::{to_wire, Rgb, GRB, RGB_ORDER};
use std::net::{SocketAddr, UdpSocket};
use std::time::Duration;

/// The cube's layout file, as the cube's Mac mini runs it.
const CUBE: &str = include_str!("../artnet_cube.tsv");

/// A deterministic, every-byte-distinct-ish test frame (xorshift).
fn frame(n: usize, seed: u32) -> Vec<Rgb> {
    let mut x = seed.max(1);
    (0..n)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            let b = x.to_le_bytes();
            [b[0], b[1], b[2]]
        })
        .collect()
}

#[test]
fn cube_layout_matches_the_old_parser() {
    let new = Layout::parse(CUBE).unwrap();
    let old = artnet_v0::Layout::parse(CUBE).unwrap();
    assert_eq!((new.dims, new.origin, new.led_count()), (old.dims, old.origin, old.led_count()));
    assert_eq!(new.controllers.len(), old.controllers.len());
    for (n, o) in new.controllers.iter().zip(&old.controllers) {
        assert_eq!((n.addr, n.base_universe, n.universes_per_layer), (o.addr, o.base_universe, o.universes_per_layer));
        assert_eq!(n.layers, o.layers, "orientation: every layer's pixel -> world LED mapping");
    }
    assert_eq!(new.positions(0.05), old.positions(0.05), "the seeded effects map");
}

#[test]
fn cube_packets_are_byte_identical() {
    let new = Layout::parse(CUBE).unwrap();
    let old = artnet_v0::Layout::parse(CUBE).unwrap();
    for (seed, len) in [(1, 8000), (7, 8000), (99, 5000), (3, 0)] {
        let px = frame(len, seed);
        // The old sender permuted to the wire order itself; the host player's render
        // loop hands outputs wire-ordered pixels (RGB here, as the cube runs).
        let want = old.packets(&px, RGB_ORDER);
        let got = new.packets(&px.iter().map(|&c| to_wire(c, RGB_ORDER)).collect::<Vec<_>>());
        assert_eq!(got.len(), want.len());
        assert_eq!(got, want, "seed {seed} len {len}");
        // 2 controllers x 10 layers x 3 universes + one ArtSync each.
        assert_eq!(got.len(), 2 * 30 + 2);
    }
    // A non-RGB order (the counting probe drives its own).
    let px = frame(8000, 5);
    let got = new.packets(&px.iter().map(|&c| to_wire(c, GRB)).collect::<Vec<_>>());
    assert_eq!(got, old.packets(&px, GRB));
}

#[test]
fn larger_rigs_are_byte_identical() {
    // Simulated cubes sharing the world with the physical one, odd sizes, an
    // explicit base universe, and every orientation family.
    let rig = "\
Controller IP\tPort\tSize\tOffset\tZ Slices\tOrientation\tUniverse
127.0.0.1\t6454\t20,20,20\t0, 10, 0\t0:20:1\tX,Y,Z
127.0.0.1\t6455\t20,20,20\t20,10, 0\t0:20:2\t-X,Y,Z
2.0.99.5\t6454\t20,20,20\t10, 10, 10\t0:10:1\tY,X,-Z
2.0.99.6\t6454\t20,20,20\t10, 10, 10\t10:20:1\tY,X,-Z\t40
10.0.0.7\t6454\t7,7,7\t40,0,0\t0:7\t-Z,-Y,X\t3
";
    let new = Layout::parse(rig).unwrap();
    let old = artnet_v0::Layout::parse(rig).unwrap();
    let px = frame(new.led_count(), 42);
    assert_eq!(new.packets(&px), old.packets(&px, RGB_ORDER));
}

/// Receive every datagram for one frame on `rx` (`n` of them), in arrival order.
fn recv_all(rx: &UdpSocket, n: usize) -> Vec<Vec<u8>> {
    let mut buf = vec![0u8; 2048];
    (0..n)
        .map(|i| {
            let len = rx.recv(&mut buf).unwrap_or_else(|e| panic!("datagram {i}/{n}: {e}"));
            buf[..len].to_vec()
        })
        .collect()
}

/// A receiver standing in for one controller: big enough a buffer for a whole
/// frame (31 datagrams, ~16 KB) even if nothing reads it until the frame is sent.
fn controller() -> UdpSocket {
    let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
    rx.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    rx
}

/// The cube's layout with its two controllers moved onto loopback receivers.
fn loopback_cube(a: SocketAddr, b: SocketAddr) -> String {
    CUBE.replace("2.0.99.5\t6454", &format!("{}\t{}", a.ip(), a.port()))
        .replace("2.0.99.6\t6454", &format!("{}\t{}", b.ip(), b.port()))
}

#[test]
fn full_output_path_over_udp_matches_the_old_sender() {
    let (rx_a, rx_b) = (controller(), controller());
    let text = loopback_cube(rx_a.local_addr().unwrap(), rx_b.local_addr().unwrap());
    assert_ne!(text, CUBE, "both controller rows were redirected");

    // The new path: the host player's Outputs fan-out with the cube output in it,
    // as `player_host --output artnet --artnet-layout FILE` assembles it.
    let layout = Layout::parse(&text).unwrap();
    let n = layout.led_count();
    let cube: Box<dyn Output> = Box::new(ArtNetCubeOutput::open(layout, None).unwrap());
    let ranges = output::layout(&[Some(n)], n);
    let mut outputs = Outputs::new(vec![(cube, ranges[0].clone())]);
    // The old path: its own socket pair, same layout text.
    let old = artnet_v0::ArtnetOut::open(artnet_v0::Layout::parse(&text).unwrap(), None).unwrap();

    for seed in [11, 12] {
        let px = frame(n, seed);
        outputs.send(&px).unwrap();
        let new_a = recv_all(&rx_a, 31);
        let new_b = recv_all(&rx_b, 31);
        old.send(&px, RGB_ORDER).unwrap();
        let old_a = recv_all(&rx_a, 31);
        let old_b = recv_all(&rx_b, 31);
        assert_eq!(new_a, old_a, "controller .5, frame {seed}");
        assert_eq!(new_b, old_b, "controller .6, frame {seed}");
        // Spot-check the wire itself: universes 0..30, sequence 0, ArtSync last.
        let unis: Vec<u16> = new_a[..30].iter().map(|p| u16::from_le_bytes([p[14], p[15]])).collect();
        assert_eq!(unis, (0..30).collect::<Vec<u16>>());
        assert!(new_a[..30].iter().all(|p| p[12] == 0 && &p[..10] == b"Art-Net\0\x00\x50"));
        assert_eq!(new_a[30], b"Art-Net\0\x00\x52\x00\x0e\x00\x00");
    }
    // A short frame: the rest of the cube goes out dark, on both.
    outputs.send(&frame(100, 3)).unwrap();
    let new_a = recv_all(&rx_a, 31);
    let new_b = recv_all(&rx_b, 31);
    old.send(&frame(100, 3), RGB_ORDER).unwrap();
    assert_eq!((new_a, new_b), (recv_all(&rx_a, 31), recv_all(&rx_b, 31)));
}
