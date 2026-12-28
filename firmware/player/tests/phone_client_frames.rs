//! The player core vs REAL phone-client wire bytes.
//!
//! Every client frame in web/tests/golden_proto_frames.json is a canonical
//! encoding the phone's wire layer is verified to produce (Python-generated,
//! TS round-tripped, micropb byte-checked). Feeding them straight into the
//! player pins the firmware server to the phone client at the byte level:
//! each frame must decode, produce a reply from the documented contract for
//! its arm (or the documented silence), and every reply must ENCODE — a
//! bounded response to anything a phone can say, never a panic.

use base64::Engine;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player::Player;
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn client_frames() -> Vec<Vec<u8>> {
    let path = std::env::var("GOLDEN_PROTO_FRAMES").expect("GOLDEN_PROTO_FRAMES not set");
    let json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let b64 = base64::engine::general_purpose::STANDARD;
    json["frames"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["direction"] == "client")
        .map(|f| b64.decode(f["frameB64"].as_str().unwrap()).unwrap())
        .collect()
}

/// The §7 / player-profile contract: which reply arms a request arm allows.
/// State-dependent arms list every legal outcome (e.g. configure before or
/// after start_mapping).
fn reply_allowed(req: &CMsg, reply: &Option<SMsg>) -> bool {
    let is_err = |code: &str| {
        matches!(reply, Some(SMsg::Error(e)) if e.r#code.as_str() == code)
    };
    match req {
        CMsg::Hello(_) => matches!(reply, Some(SMsg::Welcome(_))),
        CMsg::TimeSyncPing(_) => matches!(reply, Some(SMsg::TimeSyncPong(_))),
        CMsg::StartMapping(_) => matches!(reply, Some(SMsg::MappingStarted(_))),
        CMsg::Configure(_) => {
            matches!(reply, Some(SMsg::PatternState(s)) if s.r#active) || is_err("no_session")
        }
        // No solver on this player: only solveOnHost=false stops.
        CMsg::StopMapping(m) => {
            if m.r#solve_on_host().copied() == Some(false) {
                matches!(reply, Some(SMsg::MappingStopped(_))) || is_err("no_session")
            } else {
                is_err("unsupported") || is_err("no_session")
            }
        }
        CMsg::GetPattern(_) => matches!(reply, Some(SMsg::PatternState(_))),
        CMsg::SetCountingPattern(_) => matches!(reply, Some(SMsg::CountingState(_))),
        CMsg::SetLedCount(_) => matches!(reply, Some(SMsg::LedCountState(_))),
        CMsg::SubmitMap(_) => matches!(reply, Some(SMsg::ResultReady(_))),
        CMsg::SubmitTopology(_) => {
            matches!(reply, Some(SMsg::ResultReady(_))) || is_err("unknown_map")
        }
        CMsg::SetPlayback(m) => {
            if m.r#effect.as_str() == "off" {
                matches!(reply, Some(SMsg::PlaybackState(_)))
            } else {
                // Native playback effects were removed (the FX engine runs shows).
                is_err("unsupported_effect")
            }
        }
        CMsg::GetPlayback(_) => matches!(reply, Some(SMsg::PlaybackState(_))),
        CMsg::GetFrameTiming(_) => matches!(reply, Some(SMsg::FrameTiming(_))),
        // Fire-and-forget Pi telemetry + set_texture (a video frame) + set_jit
        // (the JIT debug/bench toggle), all handled by the ffi fx layer: silence.
        CMsg::Detections(_)
        | CMsg::ImuBatch(_)
        | CMsg::ExposureReport(_)
        | CMsg::SetTexture(_)
        | CMsg::SetJit(_) => reply.is_none(),
        // Pi-only request arms: bounded refusal.
        CMsg::GetStatus(_) | CMsg::GetLiveMap(_) | CMsg::GetSolveStatus(_) => is_err("unsupported"),
        // The map dump and sharded uploads are handled by the ffi arena /
        // transport layer, not the session core.
        CMsg::GetStoredMap(_) | CMsg::UploadChunk(_) => is_err("unsupported"),
        // Effects arms are handled by the ffi fx layer, not the session core;
        // perf arms are not implemented on this player.
        CMsg::SubmitEffect(_)
        | CMsg::SetEffect(_)
        | CMsg::SetUniforms(_)
        | CMsg::GetEffectUniforms(_)
        | CMsg::ListEffects(_)
        | CMsg::SaveKeypoint(_)
        | CMsg::DeleteKeypoint(_)
        | CMsg::ListKeypoints(_)
        | CMsg::GetKeypoint(_)
        | CMsg::BlendKeypoints(_)
        | CMsg::GetTlsInfo(_)
        | CMsg::GetStorage(_)
        | CMsg::SetFps(_)
        | CMsg::GetSensors(_)
        | CMsg::CalibrateSensors(_)
        | CMsg::ScanI2C(_)
        | CMsg::SubmitDriver(_)
        | CMsg::SetTopic(_)
        | CMsg::StoreScene(_)
        | CMsg::CueScene(_)
        | CMsg::GetScenes(_)
        | CMsg::RemoveDriver(_)
        | CMsg::GetDriverState(_)
        | CMsg::DriverBlob(_)
        | CMsg::SetSensorMount(_)
        | CMsg::SetCaptureProfile(_)
        | CMsg::GetCaptureProfile(_)
        | CMsg::SetWifiPolicy(_)
        | CMsg::GetWifiPolicy(_)
        | CMsg::GetKioskStatus(_)
        | CMsg::SetKioskConfig(_)
        | CMsg::KioskUnlock(_)
        // Ethernet + network outputs: the P4's firmware (//firmware/netout).
        | CMsg::SetEthernetConfig(_)
        | CMsg::GetEthernetState(_)
        | CMsg::DiscoverControllers(_)
        | CMsg::SetNetworkOutput(_)
        | CMsg::MeshSend(_)
        | CMsg::GetMesh(_)
        | CMsg::ListStoredEffects(_)
        | CMsg::LoadStoredEffect(_)
        | CMsg::DeleteStoredEffect(_)
        // LED groups: the player_app ffi (handle_submit_groups / submit_module).
        | CMsg::SubmitGroups(_)
        | CMsg::SubmitModule(_)
        | CMsg::MeshAdmin(_)
        | CMsg::SetFxState(_)
        | CMsg::SetPower(_)
        | CMsg::GetPower(_)
        | CMsg::SetPowerConfig(_)
        | CMsg::SetWallClock(_)
        | CMsg::GetClock(_)
        | CMsg::SetClockConfig(_)
        | CMsg::SetSchedule(_)
        | CMsg::DeleteSchedule(_)
        | CMsg::GetSchedule(_)
        | CMsg::SetLoop(_)
        | CMsg::DeleteLoop(_)
        | CMsg::GetLoops(_)
        | CMsg::LoopControl(_)
        | CMsg::KioskVisitorHello(_)
        | CMsg::GetDeviceLog(_)
        | CMsg::SetBoardPower(_)
        | CMsg::GetBoardPower(_)
        | CMsg::GetAudio(_)
        | CMsg::SubscribeTelemetry(_)
        | CMsg::GetLogStrings(_)
        | CMsg::OtaBegin(_)
        | CMsg::OtaChunk(_)
        | CMsg::OtaFinish(_)
        | CMsg::OtaAbort(_)
        | CMsg::GetOtaStatus(_)
        | CMsg::OtaReboot(_)
        | CMsg::FxDebugControl(_)
        | CMsg::GetFxSnapshot(_)
        | CMsg::DebugFxLed(_)
        | CMsg::SetPerf(_)
        | CMsg::GetPerfReport(_) => is_err("unsupported"),
        // Rename, color correction, output brightness, the room pose and the time
        // base all reply welcome.
        CMsg::SetDeviceName(_)
        | CMsg::SetColorCorrection(_)
        | CMsg::SetBrightness(_)
        | CMsg::SetFixturePose(_)
        | CMsg::SetTimeBase(_)
        | CMsg::SetCrossfade(_) => {
            matches!(reply, Some(SMsg::Welcome(_)))
        }
        // Hardware config get/set reply hardware_config_state.
        CMsg::SetHardwareConfig(_) | CMsg::GetHardwareConfig(_) => {
            matches!(reply, Some(SMsg::HardwareConfigState(_)))
        }
        // The color-correction read-back replies color_correction_state.
        CMsg::GetColorCorrection(_) => matches!(reply, Some(SMsg::ColorCorrectionState(_))),
    }
}

fn arm_name(req: &CMsg) -> &'static str {
    match req {
        CMsg::Hello(_) => "hello",
        CMsg::TimeSyncPing(_) => "time_sync_ping",
        CMsg::StartMapping(_) => "start_mapping",
        CMsg::Configure(_) => "configure",
        CMsg::StopMapping(_) => "stop_mapping",
        CMsg::GetPattern(_) => "get_pattern",
        CMsg::SetCountingPattern(_) => "set_counting_pattern",
        CMsg::SetLedCount(_) => "set_led_count",
        CMsg::SubmitMap(_) => "submit_map",
        CMsg::SubmitTopology(_) => "submit_topology",
        CMsg::SetPlayback(_) => "set_playback",
        CMsg::GetPlayback(_) => "get_playback",
        CMsg::GetFrameTiming(_) => "get_frame_timing",
        CMsg::Detections(_) => "detections",
        CMsg::ImuBatch(_) => "imu_batch",
        CMsg::ExposureReport(_) => "exposure_report",
        CMsg::GetStatus(_) => "get_status",
        CMsg::GetLiveMap(_) => "get_live_map",
        CMsg::GetSolveStatus(_) => "get_solve_status",
        CMsg::GetStoredMap(_) => "get_stored_map",
        CMsg::SubmitEffect(_) => "submit_effect",
        CMsg::SetEffect(_) => "set_effect",
        CMsg::SetUniforms(_) => "set_uniforms",
        CMsg::GetEffectUniforms(_) => "get_effect_uniforms",
        CMsg::SetPerf(_) => "set_perf",
        CMsg::GetPerfReport(_) => "get_perf_report",
        CMsg::SetDeviceName(_) => "set_device_name",
        CMsg::SetTexture(_) => "set_texture",
        CMsg::UploadChunk(_) => "upload_chunk",
        CMsg::SetColorCorrection(_) => "set_color_correction",
        CMsg::SetBrightness(_) => "set_brightness",
        CMsg::SetJit(_) => "set_jit",
        CMsg::SetHardwareConfig(_) => "set_hardware_config",
        CMsg::GetHardwareConfig(_) => "get_hardware_config",
        CMsg::GetColorCorrection(_) => "get_color_correction",
        CMsg::ListEffects(_) => "list_effects",
        CMsg::SetFixturePose(_) => "set_fixture_pose",
        CMsg::SetTimeBase(_) => "set_time_base",
        CMsg::SetCrossfade(_) => "set_crossfade",
        CMsg::SaveKeypoint(_) => "save_keypoint",
        CMsg::DeleteKeypoint(_) => "delete_keypoint",
        CMsg::ListKeypoints(_) => "list_keypoints",
        CMsg::GetKeypoint(_) => "get_keypoint",
        CMsg::BlendKeypoints(_) => "blend_keypoints",
        CMsg::GetTlsInfo(_) => "get_tls_info",
        CMsg::GetStorage(_) => "get_storage",
        CMsg::SetFps(_) => "set_fps",
        CMsg::GetSensors(_) => "get_sensors",
        CMsg::CalibrateSensors(_) => "calibrate_sensors",
        CMsg::ScanI2C(_) => "scan_i2c",
        CMsg::SubmitDriver(_) => "submit_driver",
        CMsg::RemoveDriver(_) => "remove_driver",
        CMsg::GetDriverState(_) => "get_driver_state",
        CMsg::DriverBlob(_) => "driver_blob",
        CMsg::SetSensorMount(_) => "set_sensor_mount",
        CMsg::SetCaptureProfile(_) => "set_capture_profile",
        CMsg::GetCaptureProfile(_) => "get_capture_profile",
        CMsg::SetWifiPolicy(_) => "set_wifi_policy",
        CMsg::GetWifiPolicy(_) => "get_wifi_policy",
        CMsg::GetKioskStatus(_) => "get_kiosk_status",
        CMsg::SetKioskConfig(_) => "set_kiosk_config",
        CMsg::KioskUnlock(_) => "kiosk_unlock",
        CMsg::SetEthernetConfig(_) => "set_ethernet_config",
        CMsg::GetEthernetState(_) => "get_ethernet_state",
        CMsg::DiscoverControllers(_) => "discover_controllers",
        CMsg::SetNetworkOutput(_) => "set_network_output",
        CMsg::MeshSend(_) => "mesh_send",
        CMsg::GetMesh(_) => "get_mesh",
        CMsg::ListStoredEffects(_) => "list_stored_effects",
        CMsg::LoadStoredEffect(_) => "load_stored_effect",
        CMsg::DeleteStoredEffect(_) => "delete_stored_effect",
        CMsg::SubmitGroups(_) => "submit_groups",
        CMsg::SubmitModule(_) => "submit_module",
        CMsg::MeshAdmin(_) => "mesh_admin",
        CMsg::SetFxState(_) => "set_fx_state",
        CMsg::SetPower(_) => "set_power",
        CMsg::GetPower(_) => "get_power",
        CMsg::SetPowerConfig(_) => "set_power_config",
        CMsg::SetWallClock(_) => "set_wall_clock",
        CMsg::GetClock(_) => "get_clock",
        CMsg::SetClockConfig(_) => "set_clock_config",
        CMsg::SetSchedule(_) => "set_schedule",
        CMsg::DeleteSchedule(_) => "delete_schedule",
        CMsg::GetSchedule(_) => "get_schedule",
        CMsg::SetLoop(_) => "set_loop",
        CMsg::DeleteLoop(_) => "delete_loop",
        CMsg::GetLoops(_) => "get_loops",
        CMsg::LoopControl(_) => "loop_control",
        CMsg::KioskVisitorHello(_) => "kiosk_visitor_hello",
        CMsg::GetDeviceLog(_) => "get_device_log",
        CMsg::SetTopic(_) => "set_topic",
        CMsg::StoreScene(_) => "store_scene",
        CMsg::CueScene(_) => "cue_scene",
        CMsg::GetScenes(_) => "get_scenes",
        CMsg::SetBoardPower(_) => "set_board_power",
        CMsg::GetBoardPower(_) => "get_board_power",
        CMsg::GetAudio(_) => "get_audio",
        CMsg::SubscribeTelemetry(_) => "subscribe_telemetry",
        CMsg::GetLogStrings(_) => "get_log_strings",
        CMsg::OtaBegin(_) => "ota_begin",
        CMsg::OtaChunk(_) => "ota_chunk",
        CMsg::OtaFinish(_) => "ota_finish",
        CMsg::OtaAbort(_) => "ota_abort",
        CMsg::GetOtaStatus(_) => "get_ota_status",
        CMsg::OtaReboot(_) => "ota_reboot",
        CMsg::FxDebugControl(_) => "fx_debug_control",
        CMsg::GetFxSnapshot(_) => "get_fx_snapshot",
        CMsg::DebugFxLed(_) => "debug_fx_led",
    }
}

fn run_frames_through(player: &mut Player, frames: &[Vec<u8>]) {
    for (i, bytes) in frames.iter().enumerate() {
        let mut req = pb::ClientMessage::default();
        req.decode_from_bytes(bytes)
            .unwrap_or_else(|e| panic!("frame[{i}]: phone frame must decode: {e:?}"));
        let arm = req.r#msg.clone().expect("golden frames always have an arm");
        let now = 1000 + i as i64;
        let reply = player.handle_frame(bytes, now, now).map(|r| {
            // Every reply must fit and encode — bounded output is part of
            // the firmware contract.
            let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 16384>::new());
            r.encode(&mut enc)
                .unwrap_or_else(|e| panic!("frame[{i}]: reply must encode: {e:?}"));
            r.r#msg.expect("player replies always carry an arm")
        });
        assert!(
            reply_allowed(&arm, &reply),
            "frame[{i}] ({}): reply {reply:?} violates the player contract",
            arm_name(&arm),
        );
    }
}

/// The golden sequence in order — a coherent session (start_mapping appears
/// before configure/stop), exercising the stateful paths.
#[test]
fn golden_client_frames_in_order() {
    let frames = client_frames();
    assert!(frames.len() >= 20, "expected the full client golden, got {}", frames.len());
    let mut player = Player::new("esp32-golden", 1024);
    run_frames_through(&mut player, &frames);
}

/// Every frame against a FRESH player (no prior state): the player must
/// still answer every phone byte-sequence with something bounded — the
/// no-session error paths included.
#[test]
fn golden_client_frames_stateless() {
    for (i, bytes) in client_frames().iter().enumerate() {
        let mut player = Player::new("esp32-cold", 1024);
        run_frames_through(&mut player, core::slice::from_ref(bytes));
        let _ = i;
    }
}
