//! `player_host --engine firmware` (src/firmware_fx.rs) end to end, through the
//! same frames the app sends: a voxel map seeded from an Art-Net cube layout, an
//! effect uploaded in sharded windows, colour correction + brightness on the
//! output, a rendered frame out through the cube output onto a real UDP socket
//! (byte-identical to the earlier player's sender), and the network face (WS
//! hello -> welcome features, the cert-accept page, the agent manifest) over
//! real TLS.
//!
//! ffi.rs state is process-global (one player per process), so this is ONE test
//! that walks the whole flow in order.

/// The frozen earlier Art-Net sender (tests/artnet_cube.rs), as an oracle.
mod wire {
    pub use ledmapper_player_rs::wire::*;
}
#[path = "oracle/artnet_v0.rs"]
#[allow(dead_code, clippy::all)]
mod artnet_v0;

use std::sync::Arc;
use std::time::Instant;

use futures_util::{SinkExt, StreamExt};
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_rs::artnet_cube::{ArtNetCubeOutput, Layout};
use ledmapper_player_rs::output::Output;
use ledmapper_player_rs::server::{self, TlsIdentity};
use ledmapper_player_rs::wire::RGB_ORDER;
use ledmapper_player_rs_firmware_fx::{build_lut, FxEngine, Identity};
use micropb::{MessageDecode, PbDecoder};
use pb::ServerMessage_::Msg as SMsg;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Message;

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, bytes: &[u8], out: &mut Vec<u8>) {
    varint(u64::from((field << 3) | 2), out);
    varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

fn uint_field(field: u32, v: u64, out: &mut Vec<u8>) {
    varint(u64::from(field << 3), out);
    varint(v, out);
}

fn submit_effect(id: &str, fxb: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, fxb, &mut body);
    uint_field(3, 1, &mut body); // activate
    let mut frame = Vec::new();
    len_field(21, &body, &mut frame);
    frame
}

/// `ClientMessage{upload_chunk{upload_id, seq, last, kind, payload}}`.
fn chunk(upload_id: u32, seq: u32, last: bool, kind: u32, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    uint_field(1, upload_id.into(), &mut body);
    uint_field(2, seq.into(), &mut body);
    uint_field(3, last.into(), &mut body);
    uint_field(4, kind.into(), &mut body);
    len_field(5, payload, &mut body);
    let mut frame = Vec::new();
    len_field(29, &body, &mut frame);
    frame
}

fn set_brightness(b: f64) -> Vec<u8> {
    let mut body = Vec::new();
    varint((1 << 3) | 1, &mut body);
    body.extend_from_slice(&b.to_le_bytes());
    let mut frame = Vec::new();
    len_field(31, &body, &mut frame);
    frame
}

fn decode(bytes: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply
        .decode(&mut PbDecoder::new(bytes), bytes.len())
        .expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

#[test]
fn fx_engine_end_to_end() {
    // A 2x2x2 cube on one controller: LED i is voxel (i%2, i/2%2, i/4), 1 m apart.
    let layout = Layout::parse("10.0.0.9 6454 2,2,2 0,0,0 0:2 X,Y,Z").unwrap();
    let state = std::env::var("TEST_TMPDIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    let tls = TlsIdentity::load_or_create(&state.join("fx_engine_state")).unwrap();
    assert!(tls.persisted);
    // A leaf cert Chrome will use for TLS (ERR_SSL_KEY_USAGE_INCOMPATIBLE otherwise).
    let der = std::fs::read(state.join("fx_engine_state/tls_cert.der")).unwrap();
    assert!(server::cert_signs_tls(&der), "keyUsage must include digitalSignature");
    // Same identity on the next start: the app's / agent's cert pin holds.
    let again = TlsIdentity::load_or_create(&state.join("fx_engine_state")).unwrap();
    assert_eq!(
        (again.cert_sha256.as_str(), again.mac.as_str()),
        (tls.cert_sha256.as_str(), tls.mac.as_str())
    );
    assert_ne!(
        u8::from_str_radix(&tls.mac[..2], 16).unwrap() & 0x02,
        0,
        "locally administered"
    );

    let fx = FxEngine::new(
        8,
        &Identity {
            mac: tls.mac.clone(),
            name: "cube".into(),
            version: "0.0.0-test".into(),
            cert_sha256: tls.cert_sha256.clone(),
            cert_persisted: true,
        },
    )
    .unwrap();
    assert!(
        FxEngine::new(
            8,
            &Identity {
                mac: String::new(),
                name: String::new(),
                version: String::new(),
                cert_sha256: String::new(),
                cert_persisted: false
            }
        )
        .is_err(),
        "one engine per process"
    );
    fx.seed_map("voxels-2x2x2", &layout.positions(1.0)).unwrap();

    // No effect yet: dark.
    let c = fx.render(1000, 8);
    assert_eq!(c.px, vec![[0u8; 3]; 8]);

    // Upload an effect the way the app does past one frame: sharded EFFECT windows.
    let src = "vec3 shade(Led led) {\n  return vec3(step(0.5, led.pos.y), 0.0, step(0.5, led.pos.z));\n}\n";
    let compiled = ledmapper_fx_compiler::compile(src).expect("shader compiles");
    let frame = submit_effect("updown", &compiled.fxb);
    let third = frame.len().div_ceil(3);
    let windows: Vec<&[u8]> = frame.chunks(third).collect();
    for (i, w) in windows.iter().enumerate() {
        let last = i + 1 == windows.len();
        let reply = fx
            .handle(&chunk(7, i as u32, last, 2, w), 1000, 1000)
            .unwrap()
            .expect("a reply");
        match decode(&reply) {
            SMsg::ChunkAck(a) if !last => assert_eq!((a.r#upload_id, a.r#seq), (7, i as u32)),
            SMsg::Error(e) => panic!("effect upload rejected: {e:?}"),
            other if last => drop(other),
            other => panic!("window {i}: expected chunk_ack, got {other:?}"),
        }
    }
    // A window out of order drops the upload.
    assert!(fx
        .handle(&chunk(8, 3, false, 2, b"xx"), 1000, 1000)
        .is_err());

    // update() + shade() over the voxel map, through the default WS2812B
    // correction (gamma 2.8, white balanced to the dimmest channel).
    let lut = build_lut([2.8; 3], [625.0, 1250.0, 300.0]);
    let (r, b) = (lut[0][255], lut[2][255]);
    assert!(r > 0 && r < 255, "red is balanced down, got {r}");
    let c = fx.render(1033, 8);
    for i in 0..8 {
        // Raster row 0 is the TOP (the map is +Y up), so it is the lit half.
        let (row, z) = (i / 2 % 2, i / 4);
        let want = [if row == 0 { r } else { 0 }, 0, if z == 1 { b } else { 0 }];
        assert_eq!(c.px[i], want, "LED {i} (row={row}, z={z})");
    }

    // set_brightness scales the effect output (nscale8 of the corrected value).
    let reply = fx
        .handle(&set_brightness(0.5), 1100, 1100)
        .unwrap()
        .expect("welcome");
    assert!(matches!(decode(&reply), SMsg::Welcome(_)));
    let c = fx.render(1133, 8);
    let half = ((u16::from(r) * 128) >> 8) as u8;
    assert_eq!(c.px[0][0], half);

    // A big effect: the C6 caps an .fxb at 4 KiB, the Pi profile at 1 MiB (past
    // anything the format addresses). Hundreds of distinct terms -> a const pool
    // + code several times the C6 cap; it must load and render like any other.
    // (Kept to ~12 KiB: the compiler's time grows ~quadratically with terms.)
    let mut big = String::from("vec3 shade(Led led) {\n  float v = 0.0;\n");
    for i in 0..400 {
        big += &format!("  v = v + sin(led.pos.x * {:.4} + {:.4});\n", 1.0 + i as f32 * 0.0003, i as f32 * 0.0007);
    }
    big += "  return vec3(clamp(v * 0.0001 + 0.5, 0.0, 1.0), 0.0, 0.0);\n}\n";
    let big = ledmapper_fx_compiler::compile(&big).expect("big shader compiles");
    assert!(big.fxb.len() > 2 * 4096, "big effect is {} B", big.fxb.len());
    let reply = fx.handle(&submit_effect("big", &big.fxb), 1150, 1150).unwrap().expect("a reply");
    if let SMsg::Error(e) = decode(&reply) {
        panic!("a {} B effect was rejected: {e:?}", big.fxb.len());
    }
    let c = fx.render(1183, 8);
    assert!(c.px.iter().any(|p| p[0] > 0), "the big effect renders: {:?}", c.px);

    // The rendered frame out through the cube output, on real UDP: the same
    // datagrams the earlier player's sender puts out for the same colours.
    let rx = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    rx.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
    let row = format!("127.0.0.1 {} 2,2,2 0,0,0 0:2 X,Y,Z", rx.local_addr().unwrap().port());
    let mut out = ArtNetCubeOutput::open(Layout::parse(&row).unwrap(), None).unwrap();
    let old = artnet_v0::ArtnetOut::open(artnet_v0::Layout::parse(&row).unwrap(), None).unwrap();
    let c = fx.render(1200, 8);
    let mut buf = [0u8; 2048];
    let mut recv3 = || -> Vec<Vec<u8>> {
        (0..3)
            .map(|_| {
                let n = rx.recv(&mut buf).unwrap();
                buf[..n].to_vec()
            })
            .collect()
    };
    out.send(&c.px).unwrap();
    let got = recv3();
    old.send(&c.px, RGB_ORDER).unwrap();
    assert_eq!(got, recv3(), "2 layers + ArtSync, byte-identical");
    assert!(got[0][18..].iter().any(|&b| b > 0), "the effect frame is lit on the wire");

    // The agent manifest names this device and pins this cert.
    let m = String::from_utf8(fx.manifest()).unwrap();
    assert!(m.contains("\"schema\":\"splanc-agent/1\""), "{m}");
    assert!(m.contains(&tls.cert_sha256), "{m}");
    assert!(m.contains("\"effects\""), "features listed: {m}");

    // -- the network face, over real TLS -------------------------------------
    let fx = Arc::new(fx);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(64 * 1024 * 1024)
        .build()
        .unwrap();
    rt.block_on(async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(server::serve_on(fx, listener, tls.config, Instant::now()));
        let connector = trust_any_connector();
        let connect = || async {
            let tcp = tokio::net::TcpStream::connect(addr).await.unwrap();
            let name = tokio_rustls::rustls::pki_types::ServerName::try_from("localhost").unwrap();
            connector.connect(name, tcp).await.unwrap()
        };
        let get = |path: &'static str| {
            let connect = &connect;
            async move {
                let mut tls = connect().await;
                let req = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n");
                tls.write_all(req.as_bytes()).await.unwrap();
                let mut resp = Vec::new();
                let _ = tls.read_to_end(&mut resp).await; // server closes after the body
                String::from_utf8_lossy(&resp).to_string()
            }
        };

        // The browser's one-time cert-accept visit gets a page.
        let page = get("/").await;
        assert!(page.starts_with("HTTP/1.1 200"), "{page}");
        assert!(page.contains("Certificate accepted"), "{page}");
        // The agent's discovery GET gets the manifest.
        let man = get("/.well-known/splanc.json").await;
        assert!(man.starts_with("HTTP/1.1 200"), "{man}");
        assert!(
            man.contains("application/json") && man.contains("splanc-agent/1"),
            "{man}"
        );

        // The app's socket: wss://host:port/ws, hello -> welcome advertising effects.
        let (mut ws, _) = tokio_tungstenite::client_async("ws://localhost/ws", connect().await)
            .await
            .unwrap();
        let mut hello = Vec::new();
        len_field(1, &[], &mut hello);
        ws.send(Message::Binary(hello)).await.unwrap();
        let Message::Binary(bytes) = ws.next().await.unwrap().unwrap() else {
            panic!("binary reply expected");
        };
        let SMsg::Welcome(w) = decode(&bytes) else {
            panic!("hello must produce welcome");
        };
        // What the cube's app session relies on, and nothing the host engine can't serve.
        let feats: Vec<&str> = w.r#features.iter().map(|f| f.as_str()).collect();
        for f in [
            "effects", "decks", "crossfade", "keypoints", "uniform_commit", "list_effects",
            "stored_map", "time_base", "textures", "control_ack", "fixture_pose", "apply_at",
        ] {
            assert!(feats.contains(&f), "welcome advertises {f}: {feats:?}");
        }
        for f in ["power", "kiosk", "schedule", "live_mailbox", "fx_debug", "effect_store", "mesh"] {
            assert!(!feats.contains(&f), "welcome must not advertise {f}: {feats:?}");
        }
    });
}

fn trust_any_connector() -> tokio_rustls::TlsConnector {
    use tokio_rustls::rustls::client::danger::{
        HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
    };
    use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
    use tokio_rustls::rustls::{
        crypto::CryptoProvider, DigitallySignedStruct, Error, SignatureScheme,
    };

    #[derive(Debug)]
    struct TrustAny(Arc<CryptoProvider>);
    impl ServerCertVerifier for TrustAny {
        fn verify_server_cert(
            &self,
            _e: &CertificateDer,
            _i: &[CertificateDer],
            _s: &ServerName,
            _o: &[u8],
            _n: UnixTime,
        ) -> Result<ServerCertVerified, Error> {
            Ok(ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(
            &self,
            m: &[u8],
            c: &CertificateDer,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, Error> {
            tokio_rustls::rustls::crypto::verify_tls12_signature(
                m,
                c,
                d,
                &self.0.signature_verification_algorithms,
            )
        }
        fn verify_tls13_signature(
            &self,
            m: &[u8],
            c: &CertificateDer,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, Error> {
            tokio_rustls::rustls::crypto::verify_tls13_signature(
                m,
                c,
                d,
                &self.0.signature_verification_algorithms,
            )
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.0.signature_verification_algorithms.supported_schemes()
        }
    }
    let provider = Arc::new(rustls_rustcrypto::provider());
    let cfg = tokio_rustls::rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(TrustAny(provider)))
        .with_no_client_auth();
    tokio_rustls::TlsConnector::from(Arc::new(cfg))
}
