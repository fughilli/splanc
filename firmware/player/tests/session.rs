//! Scripted phone mapping session against the player core.
//!
//! Mirrors the phone client's actual flow (web/src/net/client.ts usage):
//! hello -> clock sync -> start_mapping -> pattern -> configure ->
//! counting handshake -> stop -> submit_map/topology -> playback. The
//! pattern-generator integration is pinned to the hue-code kernel's golden
//! (firmware/pattern/testdata): a 16-LED capture must produce
//! golden_secded16.json's colorPlan frame for frame.

use ledmapper_pattern as pat;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player::Player;
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

// `now` stays f64 at the call sites (the golden fixtures are written that way)
// and is narrowed to the player's integer clock here.
/// One request through the handler AND the wire: the reply is encoded the way
/// the firmware sends it (`Player::encode_reply`, which splices in the board
/// descriptor) and decoded back, so assertions see what the phone receives.
fn send(player: &mut Player, msg: CMsg, now: f64) -> Option<SMsg> {
    use micropb::{MessageDecode, PbDecoder};
    let req = pb::ClientMessage { r#msg: Some(msg) };
    let reply = player.handle_frame(&encode(&req), now as i64, now as i64)?;
    let mut buf = vec![0u8; 16 * 1024];
    let n = player.encode_reply(&reply, &mut buf).expect("reply fits");
    let mut back = pb::ServerMessage::default();
    back.decode(&mut PbDecoder::new(&buf[..n]), n).expect("reply decodes");
    back.r#msg
}

/// The wire bytes of a request: the player reads frames, not structs.
fn encode(req: &pb::ClientMessage) -> Vec<u8> {
    use micropb::{MessageEncode, PbEncoder};
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 65536>::new());
    req.encode(&mut enc).expect("request encodes");
    enc.into_writer().to_vec()
}

fn get_hw(player: &mut Player) -> pb::HardwareConfigState {
    match send(player, CMsg::GetHardwareConfig(pb::GetHardwareConfig::default()), 0.0) {
        Some(SMsg::HardwareConfigState(st)) => st,
        other => panic!("expected hardware_config_state, got {other:?}"),
    }
}

/// The board descriptor stays ENCODED in the player and is spliced into
/// hardware_config_state at encode time; the runtime output caps fill only the
/// capacity fields the descriptor leaves 0.
#[test]
fn board_caps_spliced_into_hardware_config() {
    use micropb::{MessageEncode, PbEncoder};
    fn encoded(caps: &pb::BoardCapabilities) -> &'static [u8] {
        let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
        caps.encode(&mut enc).unwrap();
        Vec::leak(enc.into_writer().to_vec())
    }
    let mut caps = pb::BoardCapabilities::default();
    caps.r#board = micropb::heapless::String::try_from("esp32c6-devkit").unwrap();
    for g in [4u32, 9, 30] {
        let mut pin = pb::GpioPin::default();
        pin.r#gpio = g;
        pin.r#note = micropb::heapless::String::try_from("strap").unwrap();
        caps.r#gpio_pins.push(pin).unwrap();
    }

    // No descriptor, no output caps: no board at all.
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    assert!(get_hw(&mut player).r#board().is_none());

    // Descriptor with capacity fields unset: the output caps fill them.
    assert!(player.set_board_caps(encoded(&caps)));
    player.set_output_caps(2, 512);
    let st = get_hw(&mut player);
    assert_eq!(st.r#channels.len(), 1, "channels still encoded alongside the board");
    let b = st.r#board().expect("board reported");
    assert_eq!(b.r#board.as_str(), "esp32c6-devkit");
    let pins: Vec<u32> = b.r#gpio_pins.iter().map(|p| p.r#gpio).collect();
    assert_eq!(pins, [4, 9, 30]);
    assert_eq!(b.r#gpio_pins[1].r#note.as_str(), "strap");
    assert_eq!((b.r#led_channels, b.r#max_leds), (2, 512));

    // A descriptor that sets max_leds itself keeps it; led_channels still fills.
    caps.r#max_leds = 300;
    assert!(player.set_board_caps(encoded(&caps)));
    let b = get_hw(&mut player).r#board().cloned().expect("board");
    assert_eq!((b.r#led_channels, b.r#max_leds), (2, 300));

    // Malformed (truncated) descriptor: rejected, the previous one stays.
    let good = encoded(&caps);
    assert!(!player.set_board_caps(&good[..good.len() - 1]));
    assert_eq!(get_hw(&mut player).r#board().map(|b| b.r#max_leds), Some(300));
}

fn expect_error(reply: Option<SMsg>, code: &str) {
    match reply {
        Some(SMsg::Error(e)) => assert_eq!(e.r#code.as_str(), code, "{}", e.r#message.as_str()),
        other => panic!("expected error {code:?}, got {other:?}"),
    }
}

fn golden() -> serde_json::Value {
    let path = std::env::var("GOLDEN_SECDED16").expect("GOLDEN_SECDED16 not set");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn letter(color: pat::Rgb) -> char {
    match color {
        pat::WHITE => 'W',
        pat::GREEN => 'G',
        pat::RED => 'R',
        pat::BLUE => 'B',
        pat::MAGENTA => 'M',
        pat::YELLOW => 'Y',
        other => panic!("color {other:?} is not in the palette"),
    }
}

#[test]
fn full_phone_session() {
    let mut player = Player::new("esp32-0001", 1024);

    // hello -> welcome: session id, default code-book, and CRUCIALLY no
    // solverBenchMs — that absence is what routes the phone's solve local.
    let Some(SMsg::Welcome(w)) = send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0) else {
        panic!("hello must produce welcome");
    };
    assert_eq!(w.r#session_id.as_str(), "esp32-0001");
    assert!(!w._has.r#solver_bench_ms(), "a solverless player must not advertise a bench score");
    assert_eq!(w.r#code_params.r#led_count, 1024);
    assert_eq!(w.r#code_params.r#encoding.as_str(), "hue");

    // Clock sync (§7.3): t0 echoed, t1 = receive, t2 = send.
    let ping = pb::TimeSyncPing { r#t0: 123.5 };
    let req = pb::ClientMessage { r#msg: Some(CMsg::TimeSyncPing(ping)) };
    let Some(SMsg::TimeSyncPong(pong)) = player.handle_frame(&encode(&req), 500, 501).and_then(|r| r.r#msg)
    else {
        panic!("ping must produce pong");
    };
    // t0 keeps its fractional value (the phone clock); t1/t2 are the player's
    // integer clock widened to the wire double.
    assert_eq!((pong.r#t0, pong.r#t1, pong.r#t2), (123.5, 500.0, 501.0));

    // start_mapping for the golden's geometry: 16 LEDs, symbols=2.
    let g = golden();
    let opts = pb::StartMappingOptions { r#led_count: 16, ..Default::default() };
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    let Some(SMsg::MappingStarted(started)) = send(&mut player, CMsg::StartMapping(start), 1000.0)
    else {
        panic!("start_mapping must produce mapping_started");
    };
    assert_eq!(started.r#pattern_clock_epoch, 1000.0);
    let cp = &started.r#code_params;
    assert_eq!(cp.r#led_count, 16);
    assert_eq!(cp.r#symbols, 2);
    assert_eq!(cp.r#fec.as_str(), "secded");
    assert_eq!(cp.r#bits as u64, g["bits"].as_u64().unwrap());
    assert_eq!(cp.r#cycle_frames as u64, g["cycleFrames"].as_u64().unwrap());

    // The pattern the player would drive out matches the golden colorPlan —
    // i.e. exactly what the phone decoder is tested to read.
    for (f, row) in g["colorPlan"].as_array().unwrap().iter().enumerate() {
        for (id, expected) in row.as_str().unwrap().chars().enumerate() {
            let got = letter(player.pattern_color(id as u32, f as u32).expect("active"));
            assert_eq!(got, expected, "frame {f}, LED {id}");
        }
    }

    // Mid-capture renegotiation to symbols=4 (good chroma SNR): new epoch,
    // half the data frames (10 bits -> 5 frames + 2 sync).
    let mut copts = pb::ConfigureOptions::default();
    copts.set_symbols(4);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(state)) = send(&mut player, CMsg::Configure(configure), 2000.0)
    else {
        panic!("configure must produce pattern_state");
    };
    assert!(state.r#active);
    assert_eq!(state.r#pattern_clock_epoch().copied(), Some(2000.0));
    assert_eq!(state.r#code_params.r#symbols, 4);
    assert_eq!(state.r#code_params.r#cycle_frames, 7);

    // Counting handshake: latch a two-block pattern on channel 1...
    let mut counting = pb::SetCountingPattern::default();
    for (start, rgb) in [(0, [1.0, 0.0, 0.0]), (64, [0.0, 0.0, 1.0])] {
        let mut b = pb::ColorBlock { r#start, r#count: 64, ..Default::default() };
        b.r#rgb.extend_from_slice(&rgb).unwrap();
        counting.r#blocks.push(b).unwrap();
    }
    counting.set_channel(1);
    let Some(SMsg::CountingState(cs)) =
        send(&mut player, CMsg::SetCountingPattern(counting), 3000.0)
    else {
        panic!("set_counting_pattern must produce counting_state");
    };
    assert!(cs.r#active);
    assert_eq!(cs.r#epoch_ms().copied(), Some(3000.0));
    // ...on the channel it named (the firmware routes the blocks, relative to
    // that channel's strip start, to that output)...
    assert_eq!(player.counting_channel(), 1);
    // ...the driver-facing colors paint the blocks and nothing else (past
    // the last block IS the probe region — off).
    assert_eq!(player.counting_color(10), Some((255, 0, 0)));
    assert_eq!(player.counting_color(64), Some((0, 0, 255)));
    assert_eq!(player.counting_color(127), Some((0, 0, 255)));
    assert_eq!(player.counting_color(128), Some((0, 0, 0)));
    // Clearing: empty blocks -> inactive, no epoch.
    let Some(SMsg::CountingState(cs)) =
        send(&mut player, CMsg::SetCountingPattern(pb::SetCountingPattern::default()), 3500.0)
    else {
        panic!("clear must produce counting_state");
    };
    assert!(!cs.r#active);
    assert!(cs.r#epoch_ms().is_none());
    assert_eq!(player.counting_color(10), None);
    assert_eq!(player.counting_channel(), 0);
    // A channel the player doesn't drive is refused, leaving no pattern latched.
    let mut bad = pb::SetCountingPattern::default();
    let mut b = pb::ColorBlock { r#start: 0, r#count: 3, ..Default::default() };
    b.r#rgb.extend_from_slice(&[1.0, 0.0, 0.0]).unwrap();
    bad.r#blocks.push(b).unwrap();
    bad.set_channel(ledmapper_player::HW_CHANNELS as i32);
    expect_error(send(&mut player, CMsg::SetCountingPattern(bad), 3600.0), "bad_message");
    assert_eq!(player.counting_color(0), None);

    // The detected count persists per channel; channel 0 becomes the new
    // default code-book size.
    let slc = pb::SetLedCount { r#led_count: 300, ..Default::default() };
    let Some(SMsg::LedCountState(ls)) = send(&mut player, CMsg::SetLedCount(slc), 4000.0) else {
        panic!("set_led_count must produce led_count_state");
    };
    assert_eq!((ls.r#led_count, ls.r#channel), (300, 0));
    assert_eq!(player.led_count(0), Some(300));

    // A host solve is impossible here: bare stop_mapping is a placement bug
    // and must be refused loudly (capture keeps running)...
    expect_error(
        send(&mut player, CMsg::StopMapping(pb::StopMapping::default()), 5000.0),
        "unsupported",
    );
    assert!(player.pattern_epoch_ms().is_some(), "refused stop must not kill the capture");
    // ...while the phone-solve path stops cleanly.
    let mut stop = pb::StopMapping::default();
    stop.set_solve_on_host(false);
    let Some(SMsg::MappingStopped(stopped)) = send(&mut player, CMsg::StopMapping(stop), 5100.0)
    else {
        panic!("stop_mapping(solveOnHost=false) must produce mapping_stopped");
    };
    assert_eq!((stopped.r#detections, stopped.r#imu_samples), (0, 0));
    assert!(player.pattern_epoch_ms().is_none());

    // Idle pattern poll advertises the NEW default (the counted 300).
    let Some(SMsg::PatternState(idle)) =
        send(&mut player, CMsg::GetPattern(pb::GetPattern::default()), 5200.0)
    else {
        panic!("get_pattern must produce pattern_state");
    };
    assert!(!idle.r#active);
    assert!(idle.r#pattern_clock_epoch().is_none());
    assert_eq!(idle.r#code_params.r#led_count, 300);

    // Phone-solved map upload, then its topology (order matters: topology
    // for an unknown map is refused).
    let t = pb::Topology {
        r#map_id: core::str::FromStr::from_str("m-77").unwrap(),
        ..Default::default()
    };
    // set_* marks presence: an unset message field is not on the wire.
    let mut topo = pb::SubmitTopology::default();
    topo.set_topology(t);
    expect_error(send(&mut player, CMsg::SubmitTopology(topo.clone()), 6000.0), "unknown_map");
    let map = pb::OutputMap {
        r#map_id: core::str::FromStr::from_str("m-77").unwrap(),
        ..Default::default()
    };
    let mut submit = pb::SubmitMap::default();
    submit.set_map(map);
    let Some(SMsg::ResultReady(r)) = send(&mut player, CMsg::SubmitMap(submit), 6100.0) else {
        panic!("submit_map must produce result_ready");
    };
    assert_eq!(r.r#map_id.as_str(), "m-77");
    let Some(SMsg::ResultReady(r)) = send(&mut player, CMsg::SubmitTopology(topo), 6200.0) else {
        panic!("submit_topology must produce result_ready");
    };
    assert_eq!(r.r#map_id.as_str(), "m-77");

    // Playback: the native effects (pulse/flood) were removed in favour of the
    // effects engine, so playback is always "off": "off" acks idle, any named
    // native effect is a bounded refusal.
    let Some(SMsg::PlaybackState(ps)) =
        send(&mut player, CMsg::GetPlayback(pb::GetPlayback::default()), 7000.0)
    else {
        panic!("get_playback must produce playback_state");
    };
    assert!(!ps.r#active);
    assert_eq!(ps.r#effect.as_str(), "off");
    for name in ["pulse", "flood", "rainbow"] {
        let sp = pb::SetPlayback {
            r#effect: core::str::FromStr::from_str(name).unwrap(),
            ..Default::default()
        };
        expect_error(send(&mut player, CMsg::SetPlayback(sp), 7100.0), "unsupported_effect");
    }
    let off = pb::SetPlayback {
        r#effect: core::str::FromStr::from_str("off").unwrap(),
        ..Default::default()
    };
    let Some(SMsg::PlaybackState(ps)) = send(&mut player, CMsg::SetPlayback(off), 7200.0) else {
        panic!("set_playback off");
    };
    assert!(!ps.r#active);

    // Pi-profile arms: telemetry drops silently, polls refuse loudly.
    assert!(send(&mut player, CMsg::Detections(pb::Detections::default()), 8000.0).is_none());
    assert!(send(&mut player, CMsg::ImuBatch(pb::ImuBatch::default()), 8000.0).is_none());
    expect_error(send(&mut player, CMsg::GetStatus(pb::GetStatus::default()), 8000.0), "unsupported");
    expect_error(
        send(&mut player, CMsg::GetLiveMap(pb::GetLiveMap::default()), 8000.0),
        "unsupported",
    );
}

/// get_frame_timing drains the rendered-frame log the output driver feeds via
/// record_frame_shown: the reply carries the active capture's context, the
/// samples in emit order, and the overflow-drop count; a second poll comes
/// back empty (the log was drained, not re-read).
/// The wire bytes of a set_counting_pattern with `n` one-LED blocks. Built by
/// hand: the host struct holds at most MAX_COUNTING_BLOCKS, but a phone can send
/// more (repeated fields just concatenate on the wire).
fn counting_frame(n: usize) -> Vec<u8> {
    use micropb::{MessageEncode, PbEncoder};
    let block = |i: usize| {
        let mut m = pb::SetCountingPattern::default();
        let mut b = pb::ColorBlock { r#start: i as i32, r#count: 1, ..Default::default() };
        b.r#rgb.extend_from_slice(&[0.0, 1.0, 0.0]).unwrap();
        m.r#blocks.push(b).unwrap();
        let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 256>::new());
        m.encode(&mut enc).unwrap();
        enc.into_writer().to_vec()
    };
    let inner: Vec<u8> = (0..n).flat_map(block).collect();
    // ClientMessage.set_counting_pattern = 14, length-delimited.
    let mut out = vec![(14 << 3) | 2];
    let mut len = inner.len();
    while len >= 0x80 {
        out.push((len as u8 & 0x7f) | 0x80);
        len >>= 7;
    }
    out.push(len as u8);
    out.extend(inner);
    out
}

#[test]
fn counting_pattern_over_capacity_is_refused_not_truncated() {
    use ledmapper_player::MAX_COUNTING_BLOCKS;
    use micropb::{MessageDecode, PbDecoder};
    let mut player = Player::new("esp32-0001", 64);
    let mut send_raw = |frame: &[u8], now: i64| {
        let reply = player.handle_frame(frame, now, now).expect("a reply");
        let mut buf = vec![0u8; 16 * 1024];
        let n = player.encode_reply(&reply, &mut buf).expect("reply fits");
        let mut back = pb::ServerMessage::default();
        back.decode(&mut PbDecoder::new(&buf[..n]), n).expect("reply decodes");
        (back.r#msg, player.counting_len(), player.counting_color(0))
    };
    // Exactly the capacity latches every block (the last LED is block 31).
    let (r, len, _) = send_raw(&counting_frame(MAX_COUNTING_BLOCKS), 1000);
    assert!(matches!(r, Some(SMsg::CountingState(ref cs)) if cs.r#active), "{r:?}");
    assert_eq!(len, MAX_COUNTING_BLOCKS as u32);
    // One more is an error, and the latched pattern is left as it was (it used
    // to latch the first 32 and still answer counting_state).
    let (r, len, c0) = send_raw(&counting_frame(MAX_COUNTING_BLOCKS + 1), 1100);
    match r {
        Some(SMsg::Error(e)) => {
            assert_eq!(e.r#code.as_str(), "bad_message");
            assert!(e.r#message.as_str().contains("max 32"), "{}", e.r#message.as_str());
        }
        other => panic!("33 blocks must be refused, got {other:?}"),
    }
    assert_eq!(len, MAX_COUNTING_BLOCKS as u32, "the previous pattern stays latched");
    assert_eq!(c0, Some((0, 255, 0)));
    // Far past it too (the view walks the whole frame, nothing overflows).
    let (r, _, _) = send_raw(&counting_frame(200), 1200);
    assert!(matches!(r, Some(SMsg::Error(_))), "{r:?}");
    // The shared install path refuses an oversized slice the same way.
    let blocks = vec![(0u32, 1u32, (1u8, 2u8, 3u8)); MAX_COUNTING_BLOCKS + 1];
    assert!(matches!(player.set_counting_blocks(1300, &blocks, None, None).r#msg, Some(SMsg::Error(_))));
    assert_eq!(player.counting_len(), MAX_COUNTING_BLOCKS as u32);
}

#[test]
fn frame_timing_drain() {
    let mut player = Player::new("esp32-0001", 16);

    // No capture yet: empty context, no ticks, nothing dropped.
    let Some(SMsg::FrameTiming(ft)) =
        send(&mut player, CMsg::GetFrameTiming(pb::GetFrameTiming::default()), 10.0)
    else {
        panic!("get_frame_timing must produce frame_timing");
    };
    assert_eq!(ft.r#pattern_clock_epoch_ms(), None, "idle: no epoch");
    assert!(ft.r#ticks.is_empty());
    assert_eq!(ft.r#dropped, 0);

    // Start a capture so the reply can report epoch/period/cycle context.
    let mut opts = pb::StartMappingOptions { r#led_count: 16, ..Default::default() };
    opts.set_bit_period_ms(100.0);
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    let Some(SMsg::MappingStarted(started)) = send(&mut player, CMsg::StartMapping(start), 1000.0)
    else {
        panic!("start_mapping must produce mapping_started");
    };
    let cycle_frames = started.r#code_params.r#cycle_frames as u32;

    // Frame loop emits frames 0..5, one bit-period (100 ms = 100_000 µs) apart.
    for seq in 0..5u32 {
        player.record_frame_shown(seq, 1_000_000 + seq * 100_000);
    }
    let Some(SMsg::FrameTiming(ft)) =
        send(&mut player, CMsg::GetFrameTiming(pb::GetFrameTiming::default()), 1600.0)
    else {
        panic!("frame_timing");
    };
    assert_eq!(ft.r#pattern_clock_epoch_ms().copied(), Some(1000));
    assert_eq!(ft.r#bit_period_us, 100_000);
    assert_eq!(ft.r#cycle_frames, cycle_frames);
    assert_eq!(ft.r#dropped, 0);
    assert_eq!(ft.r#ticks.len(), 5);
    for (i, tick) in ft.r#ticks.iter().enumerate() {
        assert_eq!(tick.r#seq, i as u32);
        assert_eq!(tick.r#t_mono_us, 1_000_000 + (i as u32) * 100_000);
    }

    // Draining consumes the log: an immediate re-poll is empty.
    let Some(SMsg::FrameTiming(ft)) =
        send(&mut player, CMsg::GetFrameTiming(pb::GetFrameTiming::default()), 1700.0)
    else {
        panic!("frame_timing");
    };
    assert!(ft.r#ticks.is_empty());
    assert_eq!(ft.r#dropped, 0);

    // Overflow: flood well past the ring depth without polling. The oldest
    // samples are dropped (and counted); what survives is the most recent.
    for seq in 0..500u32 {
        player.record_frame_shown(seq, 2_000_000 + seq);
    }
    let Some(SMsg::FrameTiming(ft)) =
        send(&mut player, CMsg::GetFrameTiming(pb::GetFrameTiming::default()), 3000.0)
    else {
        panic!("frame_timing");
    };
    assert!(ft.r#dropped > 0, "flood past the ring must drop samples");
    // Survivors are contiguous and the newest: last survivor is frame 499.
    let last = ft.r#ticks.iter().last().expect("some survivors");
    assert_eq!(last.r#seq, 499);
    // dropped + delivered accounts for every sample pushed since the last poll.
    assert_eq!(ft.r#dropped + ft.r#ticks.len() as u32, 500);
}

/// set_hardware_config / get_hardware_config: GPIO + wire color order round-trip,
/// validation, and the hardware_config_state the Hardware Setup page hydrates from.
#[test]
fn hardware_config_roundtrip() {
    let mut player = Player::new("esp32-0001", 256);
    // The firmware seeds the two RMT channels at boot; without a seed a channel
    // isn't wired and is omitted from the state.
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);

    // get_hardware_config reports both seeded channels at the GRB default.
    let Some(SMsg::HardwareConfigState(st)) =
        send(&mut player, CMsg::GetHardwareConfig(pb::GetHardwareConfig::default()), 0.0)
    else {
        panic!("get_hardware_config must produce hardware_config_state");
    };
    assert_eq!(st.r#channels.len(), 2);
    let ch0 = &st.r#channels[0];
    assert_eq!((ch0.r#channel, ch0.r#gpio), (0, 20));
    assert_eq!(ch0.r#led_type.as_str(), "ws281x");
    assert_eq!(ch0.r#color_order.as_str(), "GRB");

    // Set channel 0's color order to RBG (the identity-ish preview the color test
    // uses). The reply echoes the new order; the FFI permutation follows.
    let mut cfg = pb::SetHardwareConfig::default();
    cfg.set_channel(0);
    cfg.set_color_order(micropb::heapless::String::try_from("RBG").unwrap());
    cfg.set_commit(false);
    let g0 = player.hw_config_gen();
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, CMsg::SetHardwareConfig(cfg), 100.0)
    else {
        panic!("set_hardware_config must produce hardware_config_state");
    };
    assert_eq!(st.r#channels[0].r#color_order.as_str(), "RBG");
    assert!(player.hw_config_gen() != g0, "a config change bumps the gen");
    assert!(!player.hw_config_commit(), "commit=false is a RAM preview");
    // RBG = wire R,B,G -> source permutation [0, 2, 1].
    assert_eq!(player.hw_color_order_perm(0), [0, 2, 1]);
    assert_eq!(player.hw_color_order_name(0), "RBG");
    // Channel 1 is untouched.
    assert_eq!(player.hw_color_order_name(1), "GRB");

    // A GPIO change on channel 1 (commit) sticks and echoes back.
    let mut cfg = pb::SetHardwareConfig::default();
    cfg.set_channel(1);
    cfg.set_gpio(21);
    cfg.set_commit(true);
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, CMsg::SetHardwareConfig(cfg), 200.0)
    else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels[1].r#gpio, 21);
    assert_eq!(player.hw_gpio(1), Some(21));
    assert!(player.hw_config_commit(), "commit=true persists");

    // Validation: unknown order, bad GPIO, unsupported LED type, out-of-range
    // channel are all refused without mutating state.
    let mut bad = pb::SetHardwareConfig::default();
    bad.set_channel(0);
    bad.set_color_order(micropb::heapless::String::try_from("XYZ").unwrap());
    expect_error(send(&mut player, CMsg::SetHardwareConfig(bad), 300.0), "bad_message");
    let mut bad = pb::SetHardwareConfig::default();
    bad.set_channel(0);
    bad.set_gpio(99);
    expect_error(send(&mut player, CMsg::SetHardwareConfig(bad), 310.0), "bad_message");
    let mut bad = pb::SetHardwareConfig::default();
    bad.set_channel(0);
    bad.set_led_type(micropb::heapless::String::try_from("apa102").unwrap());
    expect_error(send(&mut player, CMsg::SetHardwareConfig(bad), 320.0), "bad_message");
    let mut bad = pb::SetHardwareConfig::default();
    bad.set_channel(9);
    expect_error(send(&mut player, CMsg::SetHardwareConfig(bad), 330.0), "bad_message");
    // Nothing above changed channel 0's order.
    assert_eq!(player.hw_color_order_name(0), "RBG");
}

/// set_color_correction -> get_color_correction: the read-back echoes the gamma
/// (and luminance) the device is applying, so the Color Correction page can
/// hydrate on open and a gamma HITL journey can assert "device applied gamma =
/// X" rather than only that the set was ack'd.
#[test]
fn color_correction_roundtrip() {
    let mut player = Player::new("esp32-0001", 256);

    // A fresh player reports the WS2812B default (gamma 2.8, datasheet luminance)
    // — the device always has a concrete profile, so the read-back is never empty.
    let Some(SMsg::ColorCorrectionState(st)) =
        send(&mut player, CMsg::GetColorCorrection(pb::GetColorCorrection::default()), 0.0)
    else {
        panic!("get_color_correction must produce color_correction_state");
    };
    assert_eq!(st.r#gamma_r, 2.8);
    assert_eq!(st.r#gamma_g, 2.8);
    assert_eq!(st.r#gamma_b, 2.8);
    assert_eq!((st.r#lum_r, st.r#lum_g, st.r#lum_b), (625.0, 1250.0, 300.0));

    // Set explicit per-channel gamma + luminance, then read it straight back:
    // the reply must echo exactly what was set.
    let mut cc = pb::SetColorCorrection::default();
    cc.set_gamma_r(2.0);
    cc.set_gamma_g(2.2);
    cc.set_gamma_b(2.4);
    cc.set_lum_r(700.0);
    cc.set_lum_g(1200.0);
    cc.set_lum_b(350.0);
    // set_color_correction acks with welcome (no state in the reply).
    let Some(SMsg::Welcome(_)) = send(&mut player, CMsg::SetColorCorrection(cc), 100.0) else {
        panic!("set_color_correction acks with welcome");
    };

    let Some(SMsg::ColorCorrectionState(st)) =
        send(&mut player, CMsg::GetColorCorrection(pb::GetColorCorrection::default()), 200.0)
    else {
        panic!("get_color_correction must produce color_correction_state");
    };
    assert_eq!((st.r#gamma_r, st.r#gamma_g, st.r#gamma_b), (2.0, 2.2, 2.4));
    assert_eq!((st.r#lum_r, st.r#lum_g, st.r#lum_b), (700.0, 1200.0, 350.0));

    // A named profile resolves to its concrete values, which the read-back
    // reports (a partial gamma-only set leaves the profile's luminance in place).
    let mut cc = pb::SetColorCorrection::default();
    cc.set_gamma_r(3.0);
    let Some(SMsg::Welcome(_)) = send(&mut player, CMsg::SetColorCorrection(cc), 300.0) else {
        panic!("set_color_correction acks with welcome");
    };
    let Some(SMsg::ColorCorrectionState(st)) =
        send(&mut player, CMsg::GetColorCorrection(pb::GetColorCorrection::default()), 400.0)
    else {
        panic!("color_correction_state");
    };
    // Only gamma_r was overridden; the rest fall back to the WS2812B default.
    assert_eq!(st.r#gamma_r, 3.0);
    assert_eq!((st.r#gamma_g, st.r#gamma_b), (2.8, 2.8));
    assert_eq!((st.r#lum_r, st.r#lum_g, st.r#lum_b), (625.0, 1250.0, 300.0));
}

#[test]
fn diffuse_striding_masks_and_rotates_phase() {
    // Diffuse capture: only the active phase's sparse subset lights; masked LEDs
    // read BLACK (never None), and a phase-only Configure advances the phase while
    // keeping the spacing/anchor the session started with.
    let mut player = Player::new("esp32-0001", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);

    let (spacing, anchor, led_count) = (3u32, 3u32, 32u32);
    let spec = pat::CodeSpec::derive(led_count, 2, true);
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = led_count as i32;
    opts.set_stride_spacing(spacing as i32);
    opts.set_anchor_density(anchor as i32);
    opts.set_stride_phase(0);
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    let Some(SMsg::MappingStarted(started)) = send(&mut player, CMsg::StartMapping(start), 1000.0)
    else {
        panic!("start_mapping must produce mapping_started");
    };
    // The active stride is echoed on CodeParams.
    let cp = &started.r#code_params;
    assert_eq!(cp.r#stride_spacing().copied(), Some(spacing as i32));
    assert_eq!(cp.r#anchor_density().copied(), Some(anchor as i32));
    assert_eq!(cp.r#stride_phase().copied(), Some(0));

    // Masking matches ledmapper_pattern::stride_lit for the active phase, across a
    // sync frame (ALL_OFF = green) and a data frame — lit LEDs keep their code
    // color, masked LEDs are black.
    let check_phase = |player: &Player, phase: u32| {
        for frame in [pat::FRAME_ALL_OFF, pat::DATA_FRAME_OFFSET] {
            for led in 0..led_count {
                let got = player.pattern_color(led, frame).expect("active");
                if pat::stride_lit(led, phase, spacing, anchor) {
                    assert_eq!(got, pat::color_for_frame(led, frame, &spec), "lit led {led} f{frame}");
                    assert_ne!(got, (0, 0, 0), "lit led {led} must not be black at f{frame}");
                } else {
                    assert_eq!(got, (0, 0, 0), "masked led {led} must be black at f{frame} phase {phase}");
                }
            }
        }
    };
    check_phase(&player, 0);

    // A phase-only Configure advances to phase 1 (spacing/anchor persist).
    let mut copts = pb::ConfigureOptions::default();
    copts.set_stride_phase(1);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(state)) = send(&mut player, CMsg::Configure(configure), 2000.0)
    else {
        panic!("configure must produce pattern_state");
    };
    assert_eq!(state.r#code_params.r#stride_spacing().copied(), Some(spacing as i32));
    assert_eq!(state.r#code_params.r#stride_phase().copied(), Some(1));
    check_phase(&player, 1);
    // Turning striding OFF mid-session (the capture screen's live diffuse
    // toggle: Configure{stride_spacing: 0}) returns to dense capture — every
    // LED lit with its code color, and no stride echoed on CodeParams.
    let mut copts = pb::ConfigureOptions::default();
    copts.set_stride_spacing(0);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(state)) = send(&mut player, CMsg::Configure(configure), 3000.0)
    else {
        panic!("configure must produce pattern_state");
    };
    assert_eq!(state.r#code_params.r#stride_spacing().copied(), None);
    for frame in [pat::FRAME_ALL_OFF, pat::DATA_FRAME_OFFSET] {
        for led in 0..led_count {
            let got = player.pattern_color(led, frame).expect("active");
            assert_eq!(got, pat::color_for_frame(led, frame, &spec), "dense led {led} f{frame}");
        }
    }

    // ...and back ON again, restarting at phase 0.
    let mut copts = pb::ConfigureOptions::default();
    copts.set_stride_spacing(spacing as i32);
    copts.set_anchor_density(anchor as i32);
    copts.set_stride_phase(0);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(state)) = send(&mut player, CMsg::Configure(configure), 4000.0)
    else {
        panic!("configure must produce pattern_state");
    };
    assert_eq!(state.r#code_params.r#stride_spacing().copied(), Some(spacing as i32));
    check_phase(&player, 0);
}

/// Per-channel LED counts (set_hardware_config.led_count): echoed per channel in
/// hardware_config_state, bounded by the board's total LED cap, and their total
/// becomes the default map size so a new map covers every channel.
#[test]
fn hardware_config_led_counts() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_output_caps(2, 512);
    // Boot seed from flash: channel 0 had 100 LEDs persisted.
    player.seed_led_count(0, 100);
    let gen0 = player.hw_config_gen();
    assert_eq!(player.hw_config_gen(), gen0, "seeding isn't a change to persist");

    let Some(SMsg::HardwareConfigState(st)) =
        send(&mut player, CMsg::GetHardwareConfig(pb::GetHardwareConfig::default()), 0.0)
    else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels[0].r#led_count, 100);
    assert_eq!(st.r#channels[1].r#led_count, 0, "unset reads 0");
    // The runtime output caps fill the board descriptor's capacity fields.
    let board = st.r#board().expect("board reported");
    assert_eq!((board.r#led_channels, board.r#max_leds), (2, 512));

    // Channel 1 gets 150 LEDs: echoed, persisted (commit), and the default map
    // size becomes the TOTAL across channels.
    let set = |ch: i32, n: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_led_count(n);
        cfg.set_commit(true);
        CMsg::SetHardwareConfig(cfg)
    };
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, set(1, 150), 100.0) else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels[1].r#led_count, 150);
    assert!(player.hw_config_gen() != gen0, "a count change bumps the gen (persist)");
    assert_eq!((player.led_count(0), player.led_count(1)), (Some(100), Some(150)));
    let Some(SMsg::Welcome(w)) = send(&mut player, CMsg::Hello(pb::Hello::default()), 150.0) else {
        panic!("welcome");
    };
    assert_eq!(w.r#code_params.r#led_count, 250, "default map size = channel total");

    // The SUM across channels is bounded by max_leds; a refusal leaves state alone.
    expect_error(send(&mut player, set(1, 413), 200.0), "bad_message");
    expect_error(send(&mut player, set(0, -1), 210.0), "bad_message");
    assert_eq!(player.led_count(1), Some(150));
    let Some(SMsg::HardwareConfigState(_)) = send(&mut player, set(1, 412), 220.0) else {
        panic!("exactly max_leds total is fine");
    };

    // 0 clears a channel's count.
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, set(1, 0), 300.0) else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels[1].r#led_count, 0);
    assert_eq!(player.led_count(1), None);
}

/// 1024 LEDs per channel (firmware/player_app/led_caps.bzl): each hardware
/// channel is bounded by the per-channel cap as well as the shared total, through
/// both set_hardware_config and set_led_count, and the board reports the cap
/// (board.max_leds_per_channel) next to max_leds.
#[test]
fn per_channel_led_cap() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_output_caps(2, 2048);
    player.set_channel_cap(1024);
    let Some(SMsg::HardwareConfigState(st)) = send(
        &mut player,
        CMsg::GetHardwareConfig(pb::GetHardwareConfig::default()),
        0.0,
    ) else {
        panic!("hardware_config_state");
    };
    let board = st.r#board().expect("board reported");
    assert_eq!(
        (
            board.r#led_channels,
            board.r#max_leds,
            board.r#max_leds_per_channel
        ),
        (2, 2048, 1024)
    );

    let hw = |ch: i32, n: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_led_count(n);
        CMsg::SetHardwareConfig(cfg)
    };
    let count = |ch: i32, n: i32| {
        let mut m = pb::SetLedCount {
            r#led_count: n,
            ..Default::default()
        };
        m.set_channel(ch);
        CMsg::SetLedCount(m)
    };
    // One past the per-channel cap is refused on either path; state untouched.
    expect_error(send(&mut player, hw(0, 1025), 1.0), "bad_message");
    expect_error(send(&mut player, count(1, 1025), 2.0), "bad_message");
    assert_eq!((player.led_count(0), player.led_count(1)), (None, None));
    // Exactly the cap on both channels: the full 2048.
    let Some(SMsg::HardwareConfigState(_)) = send(&mut player, hw(0, 1024), 3.0) else {
        panic!("1024 on channel 0 fits");
    };
    let Some(SMsg::LedCountState(s)) = send(&mut player, count(1, 1024), 4.0) else {
        panic!("1024 on channel 1 fits");
    };
    assert_eq!((s.r#channel, s.r#led_count), (1, 1024));
    assert_eq!(
        (player.led_count(0), player.led_count(1)),
        (Some(1024), Some(1024))
    );
    let Some(SMsg::Welcome(w)) = send(&mut player, CMsg::Hello(pb::Hello::default()), 5.0) else {
        panic!("welcome");
    };
    assert_eq!(
        w.r#code_params.r#led_count, 2048,
        "the code book covers both channels"
    );
    // Logical channels past the hardware are not bounded by the output caps.
    let Some(SMsg::LedCountState(_)) = send(&mut player, count(5, 4000), 6.0) else {
        panic!("a logical channel isn't a hardware output");
    };

    // A descriptor that sets max_leds_per_channel itself keeps it.
    let mut caps = pb::BoardCapabilities::default();
    caps.r#board = micropb::heapless::String::try_from("custom").unwrap();
    caps.r#max_leds_per_channel = 600;
    let encoded: &'static [u8] = {
        use micropb::{MessageEncode, PbEncoder};
        let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
        caps.encode(&mut enc).unwrap();
        Vec::leak(enc.into_writer().to_vec())
    };
    assert!(player.set_board_caps(encoded));
    let b = get_hw(&mut player).r#board().cloned().expect("board");
    assert_eq!((b.r#max_leds, b.r#max_leds_per_channel), (2048, 600));
}

/// Every pin a board recommends can be set on both hardware channels, left and set again,
/// and is still the pin after a restart. GPIO 0 is one of them on the C6 boards, and the
/// encoded catalog leaves its zero out. A pin the board doesn't list is refused.
#[test]
fn every_recommended_pin_can_be_set_and_left() {
    let boards = std::env::var("BOARD_CAPS").expect("BOARD_CAPS");
    let boards: Vec<&str> = boards.split_whitespace().collect();
    assert_eq!(boards.len(), 3, "C6, XIAO C6, P4");
    let mut with_zero = 0;
    for path in boards {
        let caps: &'static [u8] = Vec::leak(std::fs::read(path).expect(path));
        let start = |pins: [i32; 2]| {
            let mut p = Player::new("esp32-0001", 64);
            for (ch, gpio) in pins.into_iter().enumerate() {
                p.set_hw_defaults(ch, gpio, ledmapper_player::DEFAULT_COLOR_ORDER);
            }
            assert!(p.set_board_caps(caps), "{path}");
            p
        };
        let set = |p: &mut Player, ch: usize, gpio: i32| {
            let mut cfg = pb::SetHardwareConfig::default();
            cfg.set_channel(ch as i32);
            cfg.set_gpio(gpio);
            cfg.set_commit(true);
            // Not through the wire: the P4 lists more pins than this decoder holds.
            let req = encode(&pb::ClientMessage { r#msg: Some(CMsg::SetHardwareConfig(cfg)) });
            p.handle_frame(&req, 1, 1).and_then(|r| r.r#msg)
        };
        let shown = |p: &mut Player, ch: usize| p.hw_gpio(ch).expect("a pin");

        // `gpio_pins { gpio: 0 safety: PIN_SAFETY_RECOMMENDED ... }`, one per line.
        let text = std::fs::read_to_string(path.replace(".binaryproto", ".textproto")).expect(path);
        let pin = |l: &str| l.split_whitespace().nth(3).and_then(|g| g.parse::<i32>().ok());
        let rows = || text.lines().filter(|l| l.starts_with("gpio_pins {"));
        let listed: Vec<i32> = rows().map(|l| pin(l).expect(l)).collect();
        let good: Vec<i32> =
            rows().filter(|l| l.contains("PIN_SAFETY_RECOMMENDED")).filter_map(pin).collect();
        assert!(good.len() > 2, "{path}");
        with_zero += usize::from(good.contains(&0));
        for ch in 0..2 {
            for &gpio in &good {
                let away = *good.iter().find(|&&g| g != gpio).unwrap();
                let mut p = start([gpio, gpio]);
                for want in [away, gpio] {
                    let reply = set(&mut p, ch, want);
                    assert!(
                        matches!(reply, Some(SMsg::HardwareConfigState(_))),
                        "{path}: channel {ch} to GPIO {want}: {reply:?}"
                    );
                    assert_eq!(shown(&mut p, ch), want, "{path}: channel {ch}");
                    // The firmware stores hw_gpio() and starts from it.
                    let mut pins = [away; 2];
                    pins[ch] = p.hw_gpio(ch).expect("a pin to store");
                    let mut again = start(pins);
                    assert_eq!(shown(&mut again, ch), want, "{path}: channel {ch}, restarted");
                }
            }
            for gpio in (0..64).filter(|g| !listed.contains(g)) {
                let mut p = start([good[1], good[1]]);
                expect_error(set(&mut p, ch, gpio), "bad_message");
                assert_eq!(shown(&mut p, ch), good[1], "{path}: channel {ch}");
            }
        }
    }
    assert_eq!(with_zero, 2, "both C6 boards recommend GPIO 0");
}

/// A pin the board lists but the lamp's radio, USB or flash hangs on is refused with a
/// reason, on either channel, and changes nothing.
#[test]
fn a_pin_that_carries_the_radio_is_refused() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_never_gpios(&[12, 13]);
    let hw = |ch: i32, gpio: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_gpio(gpio);
        cfg.set_led_count(7);
        cfg.set_commit(true);
        CMsg::SetHardwareConfig(cfg)
    };
    let gen = player.hw_config_gen();
    for (ch, gpio) in [(0, 12), (0, 13), (1, 12), (1, 13)] {
        expect_error(send(&mut player, hw(ch, gpio), 1.0), "bad_message");
    }
    assert_eq!(player.hw_config_gen(), gen, "nothing to save");
    let st = get_hw(&mut player);
    assert_eq!((st.r#channels[0].r#gpio, st.r#channels[1].r#gpio), (20, 14));
    assert!(matches!(send(&mut player, hw(0, 15), 2.0), Some(SMsg::HardwareConfigState(_))));
}

/// The per-LED buffers are sized at boot for the persisted counts
/// (set_led_capacity): a change within them just applies; one past them (but
/// within board.max_leds) is accepted, forced to persist and answered
/// reboot_required + latched for the firmware; past board.max_leds it's refused.
#[test]
fn growing_past_the_boot_capacity_asks_for_a_reboot() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_output_caps(2, 1600); // what this board's heap can buffer
    player.set_channel_cap(1024);
    player.set_led_capacity(512); // this boot's buffers
    player.seed_led_count(0, 256);
    player.seed_led_count(1, 256);
    assert_eq!(get_hw(&mut player).r#led_capacity, 512);

    let hw = |ch: i32, n: i32, commit: bool| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_led_count(n);
        cfg.set_commit(commit);
        CMsg::SetHardwareConfig(cfg)
    };
    // Within the boot capacity: no reboot.
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, hw(0, 200, true), 1.0) else {
        panic!("hardware_config_state");
    };
    assert!(!st.r#reboot_required);
    assert!(!player.take_reboot_request());
    // Past it (even as a preview): applied, persisted, reboot asked for once.
    let gen = player.hw_config_gen();
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, hw(1, 1000, false), 2.0) else {
        panic!("hardware_config_state");
    };
    assert!(st.r#reboot_required);
    assert!(player.hw_config_commit(), "a resize persists even a preview");
    assert!(player.hw_config_gen() != gen);
    assert!(player.take_reboot_request());
    assert!(!player.take_reboot_request(), "the latch drains");
    // set_led_count does the same.
    let mut m = pb::SetLedCount { r#led_count: 600, ..Default::default() };
    m.set_channel(0);
    let Some(SMsg::LedCountState(s)) = send(&mut player, CMsg::SetLedCount(m), 3.0) else {
        panic!("led_count_state");
    };
    assert!(s.r#reboot_required);
    assert!(player.take_reboot_request());
    // Past board.max_leds (1600): refused, nothing changes, no reboot.
    expect_error(send(&mut player, hw(0, 1000, true), 4.0), "bad_message");
    assert_eq!((player.led_count(0), player.led_count(1)), (Some(600), Some(1000)));
    assert!(!player.take_reboot_request());
}

/// A stored configuration this boot has no room for (firmware 1.19.5 on the P4 starts with
/// fewer LEDs and keeps the counts): it is reported as is, and each channel can be lowered on
/// its own, though the total still doesn't fit; no restart is asked for, it wouldn't help.
#[test]
fn a_configuration_that_no_longer_fits_can_be_lowered() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_output_caps(2, 900);
    player.set_channel_cap(1024);
    player.set_led_capacity(900);
    player.seed_led_count(0, 1024);
    player.seed_led_count(1, 1024);
    assert_eq!((player.led_count(0), player.led_count(1)), (Some(1024), Some(1024)));
    assert_eq!(get_hw(&mut player).r#led_capacity, 900);
    let hw = |ch: i32, n: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_led_count(n);
        cfg.set_commit(true);
        CMsg::SetHardwareConfig(cfg)
    };
    for (ch, n) in [(0, 600), (1, 1024), (1, 300)] {
        let Some(SMsg::HardwareConfigState(st)) = send(&mut player, hw(ch, n), 1.0) else {
            panic!("channel {ch} = {n} refused");
        };
        assert!(!st.r#reboot_required, "channel {ch} = {n}");
        assert!(!player.take_reboot_request());
    }
    // It fits now; growing past it is still refused.
    expect_error(send(&mut player, hw(1, 301), 2.0), "bad_message");
}

/// A single-channel lamp's transmit buffer holds just its LEDs (set_led_parallel: half of
/// it goes out in parallel): a second channel the parallel layout can't fit asks for the
/// reboot that resizes it, even within the boot capacity; one that fits doesn't.
#[test]
fn a_second_channel_past_the_parallel_layout_asks_for_a_reboot() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 14, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_output_caps(2, 1600);
    player.set_channel_cap(1024);
    player.set_led_capacity(600); // booted 600+0: the buffer holds 600, 300 in parallel
    player.set_led_parallel(300);
    player.seed_led_count(0, 600);
    let count = |ch: i32, n: i32| {
        let mut m = pb::SetLedCount { r#led_count: n, ..Default::default() };
        m.set_channel(ch);
        CMsg::SetLedCount(m)
    };
    // 300+300: within the capacity and the parallel layout.
    for (t, (ch, n)) in [(0, 300), (1, 300)].into_iter().enumerate() {
        let Some(SMsg::LedCountState(s)) = send(&mut player, count(ch, n), 1.0 + t as f64) else {
            panic!("led_count_state");
        };
        assert!(!s.r#reboot_required, "{ch}={n}");
    }
    assert!(!player.take_reboot_request());
    // 400+200: still 600, but the longer channel is past the parallel layout.
    let Some(SMsg::LedCountState(s)) = send(&mut player, count(0, 400), 3.0) else {
        panic!("led_count_state");
    };
    assert!(s.r#reboot_required);
    assert!(player.take_reboot_request());
    // Back to one channel: nothing to send in parallel.
    let Some(SMsg::LedCountState(s)) = send(&mut player, count(1, 0), 4.0) else {
        panic!("led_count_state");
    };
    assert!(!s.r#reboot_required);
    assert!(!player.take_reboot_request());
}

/// Start a group capture: `led_count` physical LEDs at `offset` in a shared
/// `space`-id code book, epoch pinned in the player's clock.
fn start_group(player: &mut Player, led_count: u32, offset: i32, space: i32, epoch: f64, now: f64) -> Option<SMsg> {
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = led_count as i32;
    opts.set_symbols(4);
    opts.set_code_offset(offset);
    opts.set_code_space(space);
    opts.set_epoch_ms(epoch);
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    send(player, CMsg::StartMapping(start), now)
}

#[test]
fn group_capture_offsets_ids_and_pins_the_epoch() {
    // docs/design/multi-fixture-localization.md: two fixtures share one 100-id
    // code book; fixture B's LED i transmits id 40 + i, on an epoch chosen by
    // the phone (in B's clock), and drives only its own 60 LEDs.
    let mut player = Player::new("esp32-0002", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
    let Some(SMsg::MappingStarted(started)) = start_group(&mut player, 60, 40, 100, 4321.0, 5000.0) else {
        panic!("group start_mapping must produce mapping_started");
    };
    let spec = pat::CodeSpec::derive(100, 4, true);
    // The echo carries the SHARED code book (led_count = code space) + offset,
    // so every fixture of the group reports identical bits / cycle_frames.
    let cp = &started.r#code_params;
    assert_eq!(cp.r#led_count, 100);
    assert_eq!(cp.r#bits, spec.bits as i32);
    assert_eq!(cp.r#cycle_frames, spec.cycle_frames as i32);
    assert_eq!(cp.r#code_offset().copied(), Some(40));
    assert_eq!(started.r#pattern_clock_epoch, 4321.0);
    // Physical LEDs show id + offset; the frame loop drives exactly 60.
    for frame in [pat::FRAME_ALL_ON, pat::FRAME_ALL_OFF, pat::DATA_FRAME_OFFSET, pat::DATA_FRAME_OFFSET + 1] {
        for led in 0..60 {
            assert_eq!(player.pattern_color(led, frame), Some(pat::color_for_frame(led + 40, frame, &spec)));
        }
    }
    assert_eq!(player.pattern_timing().map(|t| (t.0, t.2, t.3)), Some((4321, spec.cycle_frames, 60)));
    // A Configure (e.g. brightness) keeps the group layout.
    let mut copts = pb::ConfigureOptions::default();
    copts.set_brightness(0.5);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(state)) = send(&mut player, CMsg::Configure(configure), 6000.0) else {
        panic!("pattern_state");
    };
    assert_eq!(state.r#code_params.r#led_count, 100);
    assert_eq!(state.r#code_params.r#code_offset().copied(), Some(40));
}

#[test]
fn group_capture_rejects_bad_layouts() {
    let mut player = Player::new("esp32-0003", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
    // Space too small for offset + LEDs.
    assert!(matches!(start_group(&mut player, 60, 50, 100, 1000.0, 1000.0), Some(SMsg::Error(_))));
    // Negative offset.
    assert!(matches!(start_group(&mut player, 10, -1, 100, 1000.0, 1000.0), Some(SMsg::Error(_))));
    // Space beyond the cap.
    assert!(matches!(start_group(&mut player, 10, 0, 100_000, 1000.0, 1000.0), Some(SMsg::Error(_))));
    // Epoch absurdly far from the player clock (a clock-sync bug).
    assert!(matches!(start_group(&mut player, 10, 0, 100, 1.0e9, 1000.0), Some(SMsg::Error(_))));
    // A solo capture (no group fields) is unchanged: led_count = code space, no offset echoed.
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = 32;
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    let Some(SMsg::MappingStarted(started)) = send(&mut player, CMsg::StartMapping(start), 2000.0) else {
        panic!("mapping_started");
    };
    assert_eq!(started.r#code_params.r#led_count, 32);
    assert_eq!(started.r#code_params.r#code_offset().copied(), None);
    assert_eq!(started.r#pattern_clock_epoch, 2000.0);
}

#[test]
fn group_capture_auto_stops() {
    // stop_after_ms: the pattern ends by itself (a dead phone can't leave the
    // fixture flashing); a Configure keeps the original deadline.
    let mut player = Player::new("esp32-0004", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = 16;
    opts.set_stop_after_ms(60_000);
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    assert!(matches!(send(&mut player, CMsg::StartMapping(start), 1000.0), Some(SMsg::MappingStarted(_))));
    let mut copts = pb::ConfigureOptions::default();
    copts.set_brightness(0.5);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    assert!(matches!(send(&mut player, CMsg::Configure(configure), 30_000.0), Some(SMsg::PatternState(_))));
    assert!(!player.expire_pattern(60_999));
    assert!(player.pattern_timing().is_some());
    assert!(player.expire_pattern(61_000));
    assert!(player.pattern_timing().is_none());
    assert!(!player.expire_pattern(70_000));
    // Without stop_after_ms it never expires.
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = 16;
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    send(&mut player, CMsg::StartMapping(start), 80_000.0);
    assert!(!player.expire_pattern(i64::MAX / 2));
}

/// The session went to another client: its capture and its test pattern both end (the lamp
/// goes back to its effect), and a second call has nothing left to end.
#[test]
fn a_handover_ends_the_capture_and_the_counting_pattern() {
    let mut player = Player::new("esp32-0005", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = 16;
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    assert!(matches!(send(&mut player, CMsg::StartMapping(start), 1000.0), Some(SMsg::MappingStarted(_))));
    player.set_counting_blocks(1000, &[(0, 8, (255, 0, 0))], Some("GRB"), None);
    assert!(player.pattern_timing().is_some() && player.counting_len() == 8);
    assert!(player.end_patterns());
    assert!(player.pattern_timing().is_none());
    assert_eq!(player.counting_len(), 0);
    assert!(!player.end_patterns());
}

/// Hue code v2 phase 2: start_mapping's syncPattern "stagger_pilot" runs the
/// staggered pilot only on a player advertising FEATURE_STAGGER_PILOT (the host
/// player); every other player keeps v1 and says so in codeParams.syncPattern.
/// A Configure keeps the capture's pattern.
#[test]
fn staggered_pilot_only_when_advertised() {
    fn start(player: &mut Player, sync: Option<&str>) -> pb::CodeParams {
        let mut opts = pb::StartMappingOptions::default();
        opts.r#led_count = 16;
        if let Some(s) = sync {
            opts.set_sync_pattern(micropb::heapless::String::try_from(s).unwrap());
        }
        let mut start = pb::StartMapping::default();
        start.set_options(opts);
        let Some(SMsg::MappingStarted(started)) = send(player, CMsg::StartMapping(start), 1000.0) else {
            panic!("mapping_started");
        };
        started.r#code_params
    }
    // A firmware player (no feature): the request falls back to v1.
    let mut fw = Player::new("esp32-0005", 64);
    send(&mut fw, CMsg::Hello(pb::Hello::default()), 1.0);
    let cp = start(&mut fw, Some("stagger_pilot"));
    assert_eq!(cp.r#sync_pattern.as_str(), "on_off");
    assert_eq!(fw.pattern_color(3, 0), Some(pat::WHITE), "v1: frame 0 is white on every LED");

    // The host player advertises it: the pattern is the kernel's staggered plan.
    static FEATS: &[&str] = &[ledmapper_player::FEATURE_STAGGER_PILOT];
    let mut host = Player::new("host-0001", 64);
    host.set_features(FEATS, 0);
    send(&mut host, CMsg::Hello(pb::Hello::default()), 1.0);
    assert_eq!(start(&mut host, None).r#sync_pattern.as_str(), "on_off", "unrequested: v1");
    let cp = start(&mut host, Some("stagger_pilot"));
    assert_eq!(cp.r#sync_pattern.as_str(), "stagger_pilot");
    let spec = pat::CodeSpec::derive(16, 2, true).with_sync(pat::SyncPattern::StaggerPilot);
    assert_eq!(cp.r#cycle_frames as u32, spec.cycle_frames);
    assert_eq!(cp.r#bits as u32, spec.bits);
    for led in 0..16 {
        for f in 0..spec.cycle_frames {
            assert_eq!(host.pattern_color(led, f), Some(pat::color_for_frame(led, f, &spec)), "led {led} f{f}");
        }
    }
    // Out of order (the memoised id -> index walk restarts on a jump back).
    for led in (0..16).rev() {
        assert_eq!(host.pattern_color(led, 3), Some(pat::color_for_frame(led, 3, &spec)), "led {led}");
    }
    let mut copts = pb::ConfigureOptions::default();
    copts.set_brightness(0.5);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(ps)) = send(&mut host, CMsg::Configure(configure), 2000.0) else {
        panic!("pattern_state");
    };
    assert_eq!(ps.r#code_params.r#sync_pattern.as_str(), "stagger_pilot");
}

/// docs/design/p4-ethernet-ddp.md: a board descriptor with net_channels (the P4)
/// adds network LED channels 2.. after the GPIO ones. They join the LED total
/// (the code book, the max_leds bound, the boot capacity) but not the WS2812
/// per-channel cap. GPIOs are checked against the descriptor's pin list.
#[test]
fn network_channels_join_the_led_space() {
    use micropb::{MessageEncode, PbEncoder};
    let mut caps = pb::BoardCapabilities::default();
    caps.r#board = micropb::heapless::String::try_from("Waveshare ESP32-P4-WIFI6").unwrap();
    for g in [20u32, 21, 46, 52] {
        let mut pin = pb::GpioPin::default();
        pin.r#gpio = g;
        caps.r#gpio_pins.push(pin).unwrap();
    }
    caps.r#net_channels = 6;
    let encoded: &'static [u8] = {
        let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
        caps.encode(&mut enc).unwrap();
        Vec::leak(enc.into_writer().to_vec())
    };
    let count = |ch: i32, n: i32| {
        let mut m = pb::SetLedCount { r#led_count: n, ..Default::default() };
        m.set_channel(ch);
        CMsg::SetLedCount(m)
    };
    let gpio = |ch: i32, g: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(ch);
        cfg.set_gpio(g);
        CMsg::SetHardwareConfig(cfg)
    };

    let mut player = Player::new("esp32p4-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 21, ledmapper_player::DEFAULT_COLOR_ORDER);
    assert!(player.set_board_caps(encoded));
    player.set_output_caps(2, 4096);
    player.set_channel_cap(1024);

    // P4 header pins past the C6's 0..=30 are fine when the descriptor lists them;
    // an unlisted pin is refused.
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, gpio(0, 46), 1.0) else {
        panic!("GPIO46 is a listed P4 pin");
    };
    assert_eq!(st.r#channels[0].r#gpio, 46);
    expect_error(send(&mut player, gpio(0, 30), 2.0), "bad_message");

    // A WLED board's 1680 LEDs on network channel 2: past the 1024 WS2812 cap,
    // which doesn't apply to a network channel.
    let Some(SMsg::LedCountState(s)) = send(&mut player, count(2, 1680), 3.0) else {
        panic!("1680 on network channel 2 fits");
    };
    assert_eq!((s.r#channel, s.r#led_count), (2, 1680));
    let Some(SMsg::LedCountState(_)) = send(&mut player, count(0, 300), 4.0) else {
        panic!("300 on channel 0");
    };
    let Some(SMsg::Welcome(w)) = send(&mut player, CMsg::Hello(pb::Hello::default()), 5.0) else {
        panic!("welcome");
    };
    assert_eq!(w.r#code_params.r#led_count, 1980, "the code book covers strips and network channels");

    // The shared max_leds bound counts network channels too.
    expect_error(send(&mut player, count(7, 4096 - 1980 + 1), 6.0), "bad_message");
    let Some(SMsg::LedCountState(_)) = send(&mut player, count(7, 4096 - 1980), 7.0) else {
        panic!("exactly max_leds fits");
    };
    // Channel 8 doesn't exist.
    expect_error(send(&mut player, count(8, 1), 8.0), "bad_message");

    // Boot seeding restores network channel counts once the descriptor is in.
    let mut p2 = Player::new("esp32p4-0001", 64);
    assert!(p2.set_board_caps(encoded));
    p2.seed_led_count(2, 1680);
    assert_eq!(p2.led_count(2), Some(1680));
}

/// Without net_channels in the descriptor (every board but the P4), channels
/// past the GPIO ones stay logical: not counted, not bounded.
#[test]
fn logical_channels_stay_uncounted_without_net_channels() {
    let mut player = Player::new("esp32-0001", 64);
    player.set_output_caps(2, 512);
    let mut m = pb::SetLedCount { r#led_count: 4000, ..Default::default() };
    m.set_channel(2);
    let Some(SMsg::LedCountState(_)) = send(&mut player, CMsg::SetLedCount(m), 1.0) else {
        panic!("a logical channel isn't bounded");
    };
    let mut m = pb::SetLedCount { r#led_count: 100, ..Default::default() };
    m.set_channel(0);
    let Some(SMsg::LedCountState(_)) = send(&mut player, CMsg::SetLedCount(m), 2.0) else {
        panic!("100 on channel 0");
    };
    let Some(SMsg::Welcome(w)) = send(&mut player, CMsg::Hello(pb::Hello::default()), 3.0) else {
        panic!("welcome");
    };
    assert_eq!(w.r#code_params.r#led_count, 100);
}

/// Network channels take an LED count through set_hardware_config (so it
/// persists like a strip's), refuse GPIO-only fields, and are reported in
/// hardware_config_state as led_type "ddp" with no GPIO.
#[test]
fn network_channels_in_hardware_config() {
    use micropb::{MessageEncode, PbEncoder};
    let mut caps = pb::BoardCapabilities::default();
    caps.r#net_channels = 6;
    let encoded: &'static [u8] = {
        let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
        caps.encode(&mut enc).unwrap();
        Vec::leak(enc.into_writer().to_vec())
    };
    let mut player = Player::new("esp32p4-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    player.set_hw_defaults(1, 21, ledmapper_player::DEFAULT_COLOR_ORDER);
    assert!(player.set_board_caps(encoded));
    player.set_output_caps(2, 4096);

    let mut cfg = pb::SetHardwareConfig::default();
    cfg.set_channel(3);
    cfg.set_led_count(1680);
    let g0 = player.hw_config_gen();
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, CMsg::SetHardwareConfig(cfg), 1.0) else {
        panic!("hardware_config_state");
    };
    assert_ne!(player.hw_config_gen(), g0, "persisted like a strip's count");
    assert!(player.hw_config_commit());
    assert_eq!(st.r#channels.len(), 3, "two strips and the network channel");
    let net = &st.r#channels[2];
    assert_eq!((net.r#channel, net.r#gpio, net.r#led_count), (3, -1, 1680));
    assert_eq!(net.r#led_type.as_str(), "ddp");
    assert_eq!(net.r#color_order.as_str(), "RGB");
    assert_eq!(player.led_count(3), Some(1680));

    for bad in [
        {
            let mut c = pb::SetHardwareConfig::default();
            c.set_channel(3);
            c.set_gpio(20);
            c
        },
        {
            let mut c = pb::SetHardwareConfig::default();
            c.set_channel(3);
            c.set_led_type(micropb::heapless::String::try_from("ws281x").unwrap());
            c
        },
        {
            let mut c = pb::SetHardwareConfig::default();
            c.set_channel(8);
            c.set_led_count(1);
            c
        },
    ] {
        expect_error(send(&mut player, CMsg::SetHardwareConfig(bad), 2.0), "bad_message");
    }
    assert_eq!(player.led_count(3), Some(1680), "refusals change nothing");

    // A network channel's color order: RGB by default (WLED applies the strip's
    // own), settable for a board that needs another, and probeable like a strip.
    assert_eq!(player.hw_color_order_name(3), "RGB");
    let mut cfg = pb::SetHardwareConfig::default();
    cfg.set_channel(3);
    cfg.set_color_order(micropb::heapless::String::try_from("GRB").unwrap());
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, CMsg::SetHardwareConfig(cfg), 2.5) else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels[2].r#color_order.as_str(), "GRB");
    assert_eq!(player.hw_color_order_perm(3), [1, 0, 2]);
    let mut probe = pb::SetCountingPattern::default();
    let mut block = pb::ColorBlock { r#start: 0, r#count: 3, ..Default::default() };
    for c in [1.0, 0.0, 0.0] {
        block.r#rgb.push(c).unwrap();
    }
    probe.r#blocks.push(block).unwrap();
    probe.set_channel(3);
    probe.set_color_order(micropb::heapless::String::try_from("RGB").unwrap());
    let Some(SMsg::CountingState(cs)) = send(&mut player, CMsg::SetCountingPattern(probe), 2.6) else {
        panic!("counting_state");
    };
    assert!(cs.r#active);
    assert_eq!(player.counting_channel(), 3);

    // Clearing the count drops the channel from the state.
    let mut cfg = pb::SetHardwareConfig::default();
    cfg.set_channel(3);
    cfg.set_led_count(0);
    let Some(SMsg::HardwareConfigState(st)) = send(&mut player, CMsg::SetHardwareConfig(cfg), 3.0) else {
        panic!("hardware_config_state");
    };
    assert_eq!(st.r#channels.len(), 2);
}

/// While Ethernet is on, its pins are refused as LED data pins.
#[test]
fn reserved_gpios_are_refused() {
    let mut player = Player::new("esp32p4-0001", 64);
    player.set_hw_defaults(0, 20, ledmapper_player::DEFAULT_COLOR_ORDER);
    let gpio = |g: i32| {
        let mut cfg = pb::SetHardwareConfig::default();
        cfg.set_channel(0);
        cfg.set_gpio(g);
        CMsg::SetHardwareConfig(cfg)
    };
    player.set_reserved_gpios(&[28, 29, -1, 30]);
    expect_error(send(&mut player, gpio(29), 1.0), "bad_message");
    assert_eq!(player.hw_gpio(0), Some(20));
    let Some(SMsg::HardwareConfigState(_)) = send(&mut player, gpio(21), 2.0) else {
        panic!("a free pin");
    };
    player.set_reserved_gpios(&[]);
    let Some(SMsg::HardwareConfigState(_)) = send(&mut player, gpio(29), 3.0) else {
        panic!("Ethernet off: the pin is free again");
    };
}

/// Rolling stride (docs/design/rolling-stride.md): start_mapping strideMode
/// "rolling" masks with the kernel's stride_lit_rolling at the ABSOLUTE
/// pattern frame — only on a player advertising FEATURE_STRIDE_ROLLING. Others
/// keep the phased schedule and don't echo a mode, so the phone knows to
/// rotate phases itself. Configure keeps the mode; a bad dwell is refused.
#[test]
fn rolling_stride_only_when_advertised_and_masks_by_absolute_frame() {
    fn start(player: &mut Player, mode: Option<&str>, dwell: Option<i32>) -> SMsg {
        let mut opts = pb::StartMappingOptions::default();
        opts.r#led_count = 40;
        opts.set_symbols(4);
        opts.set_stride_spacing(3);
        opts.set_anchor_density(3);
        opts.set_sync_pattern(micropb::heapless::String::try_from("stagger_pilot").unwrap());
        if let Some(m) = mode {
            opts.set_stride_mode(micropb::heapless::String::try_from(m).unwrap());
        }
        if let Some(d) = dwell {
            opts.set_dwell_cycles(d);
        }
        let mut start = pb::StartMapping::default();
        start.set_options(opts);
        send(player, CMsg::StartMapping(start), 1000.0).expect("reply")
    }
    // No feature: phased, no echo.
    let mut fw = Player::new("esp32-0007", 64);
    send(&mut fw, CMsg::Hello(pb::Hello::default()), 1.0);
    let SMsg::MappingStarted(st) = start(&mut fw, Some("rolling"), None) else { panic!("mapping_started") };
    assert_eq!(st.r#code_params.r#stride_mode(), None, "phased: no mode echo");
    assert_eq!(st.r#code_params.r#dwell_cycles(), None);
    assert_eq!(fw.pattern_color(1, 0), Some((0, 0, 0)), "phased phase 0 lights class 0 only");

    static FEATS: &[&str] = &[ledmapper_player::FEATURE_STAGGER_PILOT, ledmapper_player::FEATURE_STRIDE_ROLLING];
    let mut host = Player::new("host-0002", 64);
    host.set_features(FEATS, 0);
    send(&mut host, CMsg::Hello(pb::Hello::default()), 1.0);
    // Unrequested: phased.
    let SMsg::MappingStarted(st) = start(&mut host, None, None) else { panic!("mapping_started") };
    assert_eq!(st.r#code_params.r#stride_mode(), None);
    // A bad dwell is refused.
    assert!(matches!(start(&mut host, Some("rolling"), Some(0)), SMsg::Error(_)));
    assert!(matches!(start(&mut host, Some("diagonal"), None), SMsg::Error(_)));
    // Rolling, default dwell 4.
    let SMsg::MappingStarted(st) = start(&mut host, Some("rolling"), None) else { panic!("mapping_started") };
    let cp = &st.r#code_params;
    assert_eq!(cp.r#stride_mode().map(|s| s.as_str()), Some("rolling"));
    assert_eq!(cp.r#dwell_cycles().copied(), Some(pat::ROLLING_DWELL_DEFAULT as i32));
    let spec = pat::CodeSpec::derive_sync(40, 4, true, pat::SyncPattern::StaggerPilot);
    assert_eq!(cp.r#cycle_frames as u32, spec.cycle_frames);
    let rs = pat::RollingStride::new(3, 3, 4, 40, 0);
    let check = |player: &Player, rs: &pat::RollingStride| {
        // Two periods of ABSOLUTE frames (well past one cycle): the mask is the
        // kernel's, lit LEDs show their code colour at seq mod C.
        for seq in 0..2 * rs.period_frames(&spec) {
            for led in 0..40 {
                let got = player.pattern_color(led, seq).expect("active");
                if pat::stride_lit_rolling(led, seq, &spec, rs) {
                    let want = pat::color_for_frame(led, seq % spec.cycle_frames, &spec);
                    assert_eq!(got, want, "lit led {led} seq {seq}");
                } else {
                    assert_eq!(got, (0, 0, 0), "masked led {led} seq {seq}");
                }
            }
        }
    };
    check(&host, &rs);
    // A brightness-only Configure keeps rolling (and the dwell).
    let mut copts = pb::ConfigureOptions::default();
    copts.set_dwell_cycles(3);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(ps)) = send(&mut host, CMsg::Configure(configure), 2000.0) else {
        panic!("pattern_state")
    };
    assert_eq!(ps.r#code_params.r#stride_mode().map(|s| s.as_str()), Some("rolling"));
    assert_eq!(ps.r#code_params.r#dwell_cycles().copied(), Some(3));
    check(&host, &pat::RollingStride::new(3, 3, 3, 40, 0));
    // ...and Configure strideMode "phased" switches back.
    let mut copts = pb::ConfigureOptions::default();
    copts.set_stride_mode(micropb::heapless::String::try_from("phased").unwrap());
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    let Some(SMsg::PatternState(ps)) = send(&mut host, CMsg::Configure(configure), 3000.0) else {
        panic!("pattern_state")
    };
    assert_eq!(ps.r#code_params.r#stride_mode(), None);
    for led in 0..40 {
        let lit = host.pattern_color(led, 500).unwrap() != (0, 0, 0);
        assert_eq!(lit, pat::stride_lit(led, 0, 3, 3), "phased again: led {led}");
    }
}

/// A solo `start_mapping` of `led_count` LEDs (no group fields).
fn start_solo(player: &mut Player, led_count: i32, now: f64) -> Option<SMsg> {
    let mut opts = pb::StartMappingOptions::default();
    opts.r#led_count = led_count;
    opts.set_symbols(4);
    let mut start = pb::StartMapping::default();
    start.set_options(opts);
    send(player, CMsg::StartMapping(start), now)
}

#[test]
fn mapping_cap_covers_splanc_max() {
    // D-431 ("raise the cap for MAX"): a solo capture's led_count IS its code
    // space, so the old 4096 cap refused MAX's 20 x 260 = 5,200 (#370) and its
    // 20 x 1024 = 20,480 target. The cap is now 2^15 for solo and group alike.
    assert_eq!(ledmapper_player::MAX_CODE_SPACE, 32_768);
    for n in [4096u32, 4097, 5200, 20_480, 32_768] {
        let mut player = Player::new("max-0001", 64);
        send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
        let Some(SMsg::MappingStarted(started)) = start_solo(&mut player, n as i32, 2.0) else {
            panic!("solo start_mapping of {n} LEDs must start");
        };
        let spec = pat::CodeSpec::derive(n, 4, true);
        let cp = &started.r#code_params;
        assert_eq!((cp.r#led_count, cp.r#bits, cp.r#cycle_frames), (n as i32, spec.bits as i32, spec.cycle_frames as i32));
        // The last LED transmits its own (widest) codeword.
        for frame in [pat::DATA_FRAME_OFFSET, pat::DATA_FRAME_OFFSET + 1] {
            assert_eq!(player.pattern_color(n - 1, frame), Some(pat::color_for_frame(n - 1, frame, &spec)));
        }
    }
    // One past the cap is refused, solo and group.
    let mut player = Player::new("max-0002", 64);
    send(&mut player, CMsg::Hello(pb::Hello::default()), 1.0);
    expect_error(start_solo(&mut player, 32_769, 2.0), "bad_message");
    let Some(SMsg::MappingStarted(_)) = start_group(&mut player, 100, 32_668, 32_768, 1000.0, 1000.0) else {
        panic!("a group filling the whole code space must start");
    };
    expect_error(start_group(&mut player, 100, 32_669, 32_769, 1000.0, 1000.0), "bad_message");
    // A configure that grows a running capture past the cap is refused too.
    let Some(SMsg::MappingStarted(_)) = start_solo(&mut player, 32_000, 3.0) else {
        panic!("start");
    };
    let mut copts = pb::ConfigureOptions::default();
    copts.set_led_count(32_769);
    let mut configure = pb::Configure::default();
    configure.set_options(copts);
    expect_error(send(&mut player, CMsg::Configure(configure), 4.0), "bad_message");
}
