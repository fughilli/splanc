//! The agent-facing protocol surface through the C ABI: welcome.features, a full
//! get_effect_uniforms (manifest + live values), list_effects, set_uniforms'
//! commit flag, and the /.well-known/splanc.json manifest.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_agent_manifest, lm_effect_uniforms_need, lm_encode_map_not_saved, lm_encode_reply_too_large, lm_mdns_announce,
    lm_mdns_respond, lm_player_handle, lm_player_init, lm_player_set_build_info, lm_player_set_identity, lm_set_fs_usage,
    lm_set_storage_lost, lm_set_tls_info, lm_take_storage_reset,
    lm_set_uniforms_commit, FEATURES,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const SRC: &str = "// How heavy the rain is, 0 = dry.\n\
                   uniform float rain : 0..1 = 0.2;\n\
                   uniform vec3 tint : color = 0.2, 0.6, 1.0; // Canopy light colour.\n\
                   vec3 shade(Led led) { return tint * rain; }\n";

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 16384>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn handle(msg: CMsg) -> Option<SMsg> {
    let frame = encode(msg);
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "handle returned {n}");
    if n == 0 {
        return None;
    }
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    reply.r#msg
}

fn set_uniform(slot: u32, vals: &[f32], commit: Option<bool>) {
    let mut v = pb::UniformValue { r#slot: slot, ..Default::default() };
    v.r#value.extend_from_slice(vals).unwrap();
    let mut m = pb::SetUniforms::default();
    m.r#values.push(v).unwrap();
    if let Some(c) = commit {
        m.set_commit(c);
    }
    let _ = handle(CMsg::SetUniforms(m));
}

/// The player is one per process and Rust runs a binary's tests in parallel: each test holds this.
static PLAYER: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn boot_with_effect() -> Vec<u8> {
    lm_player_init(64);
    unsafe {
        let (mac, name) = ("AA:BB:CC:DD:EE:FF", "Led Widget DDEEFF");
        lm_player_set_identity(mac.as_ptr(), mac.len(), name.as_ptr(), name.len());
        let (commit, version) = ("0123456789abcdef0123456789abcdef01234567", "1.2.0");
        lm_player_set_build_info(commit.as_ptr(), commit.len(), false, version.as_ptr(), version.len());
    }
    submit(SRC)
}

fn submit(src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    // SubmitEffect{effect_id=1, fxb=2, activate=3}, hand-encoded: the generated
    // SubmitEffect.fxb keeps the 64 B default cap (the firmware walks it zero-copy).
    let field = |f: u8, b: &[u8]| -> Vec<u8> {
        let mut v = vec![(f << 3) | 2];
        let mut n = b.len();
        while n >= 0x80 {
            v.push((n as u8) | 0x80);
            n >>= 7;
        }
        v.push(n as u8);
        v.extend_from_slice(b);
        v
    };
    let mut body = field(1, b"rainforest");
    body.extend(field(2, &fxb));
    body.extend([3 << 3, 1]);
    let mut frame = vec![0xaa, 0x01]; // ClientMessage.submit_effect = 21, LEN
    let mut n = body.len();
    while n >= 0x80 {
        frame.push((n as u8) | 0x80);
        n >>= 7;
    }
    frame.push(n as u8);
    frame.extend(body);
    let mut out = vec![0u8; 4096];
    let r = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..r as usize]).expect("reply decodes");
    assert!(matches!(reply.r#msg, Some(SMsg::ResultReady(_))), "{:?}", reply.r#msg);
    fxb
}

#[test]
fn the_agent_surface() {
    let _player = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
    let fxb = boot_with_effect();

    // welcome: the explicit feature list + the .fxb format.
    let Some(SMsg::Welcome(w)) = handle(CMsg::Hello(pb::Hello::default())) else { panic!("welcome") };
    let feats: Vec<&str> = w.r#features.iter().map(|f| f.as_str()).collect();
    assert_eq!(feats, FEATURES);
    assert_eq!(w.r#fxb_format, ledmapper_fx_vm::FORMAT_VERSION as u32);

    // get_effect_uniforms: the WHOLE manifest (far past the firmware profile's
    // inline cap), the effect id, and each uniform's live value.
    set_uniform(0, &[0.75], None);
    let Some(SMsg::EffectUniforms(eu)) = handle(CMsg::GetEffectUniforms(pb::GetEffectUniforms::default()))
    else {
        panic!("effect_uniforms");
    };
    assert_eq!(eu.r#effect_id.as_str(), "rainforest");
    let prog = ledmapper_fx_vm::Program::parse(&fxb).unwrap();
    assert!(prog.manifest.len() > 64, "a real manifest exceeds the old 64 B cap");
    assert_eq!(&eu.r#manifest[..], prog.manifest);
    let m: serde_json::Value = serde_json::from_slice(&eu.r#manifest).unwrap();
    assert_eq!(m[0]["doc"], "How heavy the rain is, 0 = dry.");
    let cur: Vec<(u32, Vec<f32>)> = eu.r#current.iter().map(|v| (v.r#slot, v.r#value.to_vec())).collect();
    // The VM's live values: the load seeds every uniform with its manifest
    // default (R7), so the untouched tint reads back as its default.
    assert_eq!(cur, vec![(0, vec![0.75]), (1, vec![0.2, 0.6, 1.0])]);

    // set_uniforms.commit: unset or true persists, false is live-only.
    set_uniform(0, &[0.5], None);
    assert!(unsafe { lm_set_uniforms_commit() });
    set_uniform(0, &[0.6], Some(false));
    assert!(!unsafe { lm_set_uniforms_commit() });
    set_uniform(0, &[0.7], Some(true));
    assert!(unsafe { lm_set_uniforms_commit() });

    // list_effects: the single stored slot.
    let Some(SMsg::EffectList(list)) = handle(CMsg::ListEffects(pb::ListEffects::default())) else {
        panic!("effect_list");
    };
    assert_eq!(list.r#effects.len(), 1);
    let e = &list.r#effects[0];
    assert_eq!((e.r#effect_id.as_str(), e.r#fxb_bytes as usize, e.r#active), ("rainforest", fxb.len(), true));

    // The manifest, through the C ABI.
    let mut buf = [0u8; 2048];
    let (sha, url) = ("ab".repeat(32), "");
    let n = unsafe {
        lm_agent_manifest(buf.as_mut_ptr(), buf.len(), sha.as_ptr(), sha.len(), url.as_ptr(), 0, url.as_ptr(), 0)
    };
    assert!(n > 0, "manifest renders ({n})");
    let mf: serde_json::Value = serde_json::from_slice(&buf[..n as usize]).unwrap();
    assert_eq!(mf["device"]["id"], w.r#mac.as_str());
    assert_eq!(mf["protocol"]["features"], serde_json::json!(FEATURES));
    assert_eq!(mf["tls"]["cert_sha256"], sha);
    assert!(unsafe { lm_agent_manifest(buf.as_mut_ptr(), 32, sha.as_ptr(), 0, url.as_ptr(), 0, url.as_ptr(), 0) } == -2);
    // Nothing published yet (firmware without per-device certs): no tls.state.
    assert!(mf["tls"].get("state").is_none());

    // The per-device TLS identity: get_tls_info answers what the firmware published
    // (lm_set_tls_info) — "generating" with no pin, then "ready" with the pin.
    let tls_info = || {
        let Some(SMsg::TlsInfo(t)) = handle(CMsg::GetTlsInfo(pb::GetTlsInfo::default())) else {
            panic!("tls_info");
        };
        (t.r#state.to_string(), t.r#cert_sha256.to_string(), t.r#persisted)
    };
    assert_eq!(tls_info(), (String::new(), String::new(), false));
    let st = "generating";
    unsafe { lm_set_tls_info(st.as_ptr(), st.len(), sha.as_ptr(), 0, false) };
    assert_eq!(tls_info(), ("generating".into(), String::new(), false));
    let st = "ready";
    unsafe { lm_set_tls_info(st.as_ptr(), st.len(), sha.as_ptr(), sha.len(), true) };
    assert_eq!(tls_info(), ("ready".into(), sha.clone(), true));
    let n = unsafe {
        lm_agent_manifest(buf.as_mut_ptr(), buf.len(), sha.as_ptr(), sha.len(), url.as_ptr(), 0, url.as_ptr(), 0)
    };
    let mf: serde_json::Value = serde_json::from_slice(&buf[..n as usize]).unwrap();
    assert_eq!(mf["tls"], serde_json::json!({"cert_sha256": sha, "state": "ready", "persisted": true}));
    assert!(FEATURES.contains(&"tls_info"));
    assert!(FEATURES.contains(&"group_capture"));

    // get_storage answers what main.cpp last measured (lm_set_fs_usage): nothing before the
    // first measurement (total 0), then used / total / the space kept for a map replacement.
    let storage = || {
        let Some(SMsg::StorageInfo(s)) = handle(CMsg::GetStorage(pb::GetStorage::default())) else {
            panic!("storage_info");
        };
        (s.r#used_bytes, s.r#total_bytes, s.r#reserve_bytes)
    };
    assert_eq!(storage(), (0, 0, 0));
    lm_set_fs_usage(300_000, 1_441_792, 250_000);
    assert_eq!(storage(), (300_000, 1_441_792, 250_000));
    assert!(FEATURES.contains(&"storage"));

    // reset_storage never clears a storage that works.
    let reset = || handle(CMsg::ResetStorage(pb::ResetStorage::default()));
    assert!(matches!(reset(), Some(SMsg::Error(e)) if e.r#code == "storage_ok"));
    assert!(!lm_take_storage_reset());
    // One that couldn't be read at boot: reported, saves refused, a reset accepted once.
    lm_set_storage_lost(true);
    assert!(matches!(handle(CMsg::GetStorage(pb::GetStorage::default())), Some(SMsg::StorageInfo(s)) if s.r#unavailable && !s.r#link_only));
    let map = handle(CMsg::SubmitMap(pb::SubmitMap::default()));
    assert!(matches!(map, Some(SMsg::Error(e)) if e.r#code == "storage_unavailable" && !e.r#message.is_empty()));
    assert!(matches!(reset(), Some(SMsg::StorageInfo(s)) if s.r#unavailable));
    assert!(lm_take_storage_reset() && !lm_take_storage_reset());
    lm_set_storage_lost(false);
    assert!(FEATURES.contains(&"storage_reset"));
    // effect_saved is not sent (it comes back with the app part that reads it, #1933).
    let mut out = [0u8; 128];
    assert!(!FEATURES.contains(&"effect_saved"));

    // A map / topology upload whose flash commit didn't land: its held reply becomes an error.
    for (full, sup, code) in [(true, false, "storage_full"), (false, false, "map_not_saved"), (false, true, "map_superseded")] {
        let n = unsafe { lm_encode_map_not_saved(full, sup, out.as_mut_ptr(), out.len()) };
        assert!(n > 0);
        let mut m = pb::ServerMessage::default();
        m.decode_from_bytes(&out[..n as usize]).expect("decodes");
        assert!(matches!(m.r#msg, Some(SMsg::Error(ref e)) if e.r#code == code && !e.r#message.is_empty()), "{code}");
    }
    assert!(!FEATURES.contains(&"map_stored"));
    // (A window littlefs had no room for answers the same storage_full: main.cpp encodes it
    // with lm_encode_map_not_saved(full).)

    // mDNS: the service carries the player's live identity.
    let ip = [192u8, 168, 4, 23];
    let mut q = vec![0u8, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    for l in ["_splanc", "_tcp", "local"] {
        q.push(l.len() as u8);
        q.extend_from_slice(l.as_bytes());
    }
    q.extend([0, 0, 12, 0, 1]);
    let mut out = [0u8; 1024];
    let mut unicast = true;
    let n = unsafe { lm_mdns_respond(q.as_ptr(), q.len(), 5353, ip.as_ptr(), out.as_mut_ptr(), out.len(), &mut unicast) };
    assert!(n > 0 && !unicast, "multicast reply ({n})");
    let reply = &out[..n as usize];
    let has = |needle: &[u8]| reply.windows(needle.len()).any(|w| w == needle);
    assert!(has(b"\x11Led Widget DDEEFF\x07_splanc"), "instance = device name");
    assert!(has(b"\x0dsplanc-ddeeff\x05local"), "host from the MAC");
    assert!(has(b"path=/.well-known/splanc.json") && has(b"fw=1.2.0") && has(&ip));
    assert!(has(b"\x09tls=ready"), "TXT carries the TLS identity state");
    assert!(unsafe { lm_mdns_announce(ip.as_ptr(), out.as_mut_ptr(), out.len()) } > n);
}

/// get_effect_uniforms into a reply buffer of `cap` bytes: the length, and the reply.
fn uniforms_in(cap: usize) -> (i32, Option<pb::EffectUniforms>) {
    let f = encode(CMsg::GetEffectUniforms(pb::GetEffectUniforms::default()));
    let mut out = vec![0u8; cap + 16];
    out[cap..].fill(0xa5);
    let n = unsafe { lm_player_handle(f.as_ptr(), f.len(), 0, 0, out.as_mut_ptr(), cap) };
    assert!(out[cap..].iter().all(|&b| b == 0xa5), "wrote past the {cap} B buffer");
    if n < 0 {
        return (n, None);
    }
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    let Some(SMsg::EffectUniforms(eu)) = reply.r#msg else { panic!("effect_uniforms") };
    (n, Some(eu))
}

fn need() -> usize {
    let f = encode(CMsg::GetEffectUniforms(pb::GetEffectUniforms::default()));
    unsafe { lm_effect_uniforms_need(f.as_ptr(), f.len()) }
}

/// An effect of `n` sliders, each with the description `doc(i)`.
fn sliders(n: usize, doc: impl Fn(usize) -> String) -> String {
    let mut s = String::new();
    for i in 0..n {
        s += &format!("uniform float knob_{i:02} : 0..1 = 0.5; // {}\n", doc(i));
    }
    let sum: Vec<String> = (0..n).map(|i| format!("knob_{i:02}")).collect();
    s + &format!("vec3 shade(Led led) {{ return vec3({}); }}\n", sum.join(" + "))
}

/// The uniforms reply at the edge of the reply buffer: whole when it fits to the byte, one
/// byte over without the descriptions (every control still there), and past that refused.
#[test]
fn an_effect_uniforms_reply_that_outgrows_the_buffer() {
    let _player = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
    boot_with_effect();
    // Descriptions with everything the manifest's JSON escapes, and one that looks like a key.
    let texts = ["plain words", "say \"hi\"", "a \\ in it", "x\",\"doc\":\"y", "ends in \\", "{}[],:", "caf\u{e9}"];
    submit(&sliders(12, |i| texts[i % texts.len()].to_string()));
    let (full, eu) = uniforms_in(16384);
    let whole: serde_json::Value = serde_json::from_slice(&eu.as_ref().unwrap().r#manifest).unwrap();
    assert_eq!(whole[1]["doc"], "say \"hi\"");
    let current = eu.unwrap().r#current;
    assert_eq!(current.len(), 12);

    let (n, eu) = uniforms_in(full as usize);
    assert_eq!(n, full, "it fits to the byte");
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&eu.unwrap().r#manifest).unwrap(), whole);

    let mut bare = whole.clone();
    for u in bare.as_array_mut().unwrap() {
        assert!(u.as_object_mut().unwrap().remove("doc").is_some());
    }
    let need = need();
    assert!(need < full as usize);
    for cap in [full as usize - 1, need] {
        let (n, eu) = uniforms_in(cap);
        let eu = eu.expect("without the descriptions it fits");
        assert_eq!(n as usize, need);
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&eu.r#manifest).unwrap(), bare);
        assert_eq!(eu.r#current, current);
        assert_eq!(eu.r#effect_id.as_str(), "rainforest");
    }
    assert_eq!(uniforms_in(need - 1).0, -2);

    // Far over the C6's 2,048 B (about the most controls its 4 KiB effect holds): refused
    // there, whole in a buffer of the size asked for.
    submit(&sliders(26, |_| String::new()));
    let need = self::need();
    assert!(need > 3000, "{need}");
    assert_eq!(uniforms_in(2048).0, -2);
    let (n, eu) = uniforms_in(need);
    let eu = eu.expect("fits");
    assert_eq!(n as usize, need);
    let m: serde_json::Value = serde_json::from_slice(&eu.r#manifest).unwrap();
    assert_eq!((m.as_array().unwrap().len(), eu.r#current.len()), (26, 26));

    // The refusal the transport sends then.
    let mut out = [0u8; 2048];
    let n = unsafe { lm_encode_reply_too_large(out.as_mut_ptr(), out.len()) };
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).unwrap();
    let Some(SMsg::Error(e)) = reply.r#msg else { panic!("error") };
    assert_eq!(e.r#code.as_str(), "too_large");
}
