/// "request reply" per ClientMessage arm, sent empty to a fresh player ("-": no reply).
const TABLE: &str = "\
hello welcome
time_sync_ping time_sync_pong
start_mapping error
configure error
stop_mapping error
detections -
imu_batch -
exposure_report -
get_status error
get_pattern pattern_state
get_live_map error
get_solve_status error
submit_map result_ready
set_counting_pattern counting_state
set_led_count led_count_state
submit_topology error
set_playback error
get_playback playback_state
get_frame_timing frame_timing
get_stored_map error
submit_effect error
set_effect playback_state
set_uniforms playback_state
get_effect_uniforms error
set_perf perf_report
get_perf_report perf_report
set_device_name welcome
set_texture -
upload_chunk error
set_color_correction welcome
set_brightness welcome
set_jit -
set_hardware_config hardware_config_state
get_hardware_config hardware_config_state
get_color_correction color_correction_state
list_effects effect_list
set_fixture_pose welcome
set_time_base welcome
set_crossfade welcome
save_keypoint error
delete_keypoint error
list_keypoints error
get_keypoint error
blend_keypoints error
get_tls_info tls_info
set_fps fps_state
get_sensors sensor_state
calibrate_sensors sensor_state
scan_i2c i2c_scan_result
submit_driver error
remove_driver driver_state
get_driver_state driver_state
set_sensor_mount error
set_capture_profile capture_profile
get_capture_profile capture_profile
ota_begin error
ota_chunk error
ota_finish error
ota_abort error
get_ota_status error
ota_reboot error
fx_debug_control fx_debug
get_fx_snapshot fx_debug
debug_fx_led error
set_wifi_policy wifi_policy_state
get_wifi_policy wifi_policy_state
get_kiosk_status kiosk_status
set_kiosk_config kiosk_status
kiosk_unlock error
set_ethernet_config error
get_ethernet_state error
discover_controllers error
set_network_output error
mesh_send error
get_mesh error
list_stored_effects error
load_stored_effect error
delete_stored_effect error
submit_groups error
submit_module error
mesh_admin error
set_fx_state -
set_power power_state
get_power power_state
set_power_config power_state
set_wall_clock clock_state
get_clock clock_state
set_clock_config clock_state
set_schedule schedule_state
delete_schedule schedule_state
get_schedule schedule_state
set_loop error
delete_loop error
get_loops error
loop_control error
kiosk_visitor_hello error
driver_blob error
get_device_log error
set_topic -
cue_scene error
store_scene error
get_scenes error
get_storage storage_info
set_board_power board_power_state
get_board_power board_power_state
get_audio audio_state
subscribe_telemetry telemetry_subscription
get_log_strings error
";

/// Replies no request of the table brings, and what writes them.
const ELSEWHERE: &[(&str, &str)] = &[
    ("status", "a host player only: get_status is refused"),
    ("live_map", "a host player only"),
    ("solve_status", "a host player only"),
    ("stored_map_chunk", "ffi.rs, with a stored map"),
    ("effect_uniforms", "ffi.rs, with an effect"),
    ("keypoint_list", "ffi.rs, with an effect"),
    ("keypoint", "ffi.rs, with an effect"),
    ("ota_status", "//firmware/ota wire.rs"),
    ("control_ack", "ffi.rs, for a sequenced set_uniforms"),
    ("ethernet_state", "//firmware/netout wire.rs"),
    ("controller_list", "//firmware/netout wire.rs"),
    ("mesh", "mesh_gw.rs"),
    ("stored_effect_list", "effect_store.rs"),
    ("loop_state", "loop_ffi.rs"),
    ("device_log", "devlog_wire.h"),
    ("scene_state", "scene_ffi.rs"),
    ("audio_pcm", "telemetry_ffi.rs pushes it"),
    ("beat_debug", "telemetry_ffi.rs pushes it"),
    ("log_strings", "main.cpp (devlog.h) answers get_log_strings"),
];
