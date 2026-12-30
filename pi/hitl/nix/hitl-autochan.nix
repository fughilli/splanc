# hitl-autochan: automatic, fleet-coordinated 2.4 GHz channel selection for the
# rig's provisioning AP (pi/hitl/autochan/agent.py has the full design).
#
# Every Pi rig runs one agent. It measures per-channel congestion while the rig is
# idle (iw survey dump + iw scan, inside a short hitl-reserved cordon, because both
# take the radio off-channel for seconds), keeps a time-decayed estimate, publishes
# it on :8089/state over the rigs' shared LAN (mDNS <host>.local; the tailnet ACL
# hides tagged rigs from each other), and computes the same fleet plan as its peers.
# In mode "on" it moves the AP (nmcli on the hitl-ap profile) only while the rig has
# 0 active + 0 queued reservations, one rig at a time, with hysteresis and a minimum
# dwell, then checks the DUT stations re-associate and rolls back (and alerts) if
# they don't. hitl_autochan_* metrics go to Grafana through Alloy's textfile
# collector; switch events are journald lines starting `autochan_event`.
#
# The nix-pinned channel in hitl-app.nix (apChannel) stays the BOOT default: in mode
# "on" the agent re-applies its persisted choice (/var/lib/hitl/autochan) once idle.
#
#   off     — no agent.
#   observe — measure, publish, plan; never switch. The rollout step: watch the plan
#             on the dashboard before letting it act.
#   on      — switch per the plan. Owner decision per rig.
{ apIface, apConn }:
{ config, pkgs, lib, ... }:
let
  # Rollout: owner decision (desk). Unlisted rigs get the option default below.
  autochanByHost = { };

  # Every host that runs (or may run) an agent; an unreachable one is just skipped.
  fleet = [ "hitl-rig-1" "hitl-rig-2" "hitl-rig-3" "hitl-rig-4" "hitl-rig-5" ];
  port = 8089;
  cfg = config.hitl.autochan;

  src = pkgs.runCommand "hitl-autochan-src" { } ''
    mkdir -p $out
    cp ${../autochan/agent.py} $out/agent.py
    cp ${../autochan/iwparse.py} $out/iwparse.py
    cp ${../autochan/model.py} $out/model.py
  '';

  configFile = pkgs.writeText "hitl-autochan.json" (builtins.toJSON {
    host = config.networking.hostName;
    iface = apIface;
    conn = apConn;
    mode = cfg.mode;
    channels = cfg.channels;
    peers = lib.genAttrs (lib.remove config.networking.hostName fleet)
      (h: "http://${h}.local:${toString port}");
    daemon_url = "http://127.0.0.1:8087";
    listen_port = port;
    state_dir = "/var/lib/hitl/autochan";
    textfile_dir = "/run/hitl-textfile";
    ap_lock_dir = "/run/hitl-ap-lock";
    iw = "${pkgs.iw}/bin/iw";
    nmcli = "${pkgs.networkmanager}/bin/nmcli";
    getent = "${pkgs.getent}/bin/getent";
  });
in
{
  options.hitl.autochan = {
    mode = lib.mkOption {
      type = lib.types.enum [ "off" "observe" "on" ];
      default = autochanByHost.${config.networking.hostName} or "observe";
      description = "hitl-autochan mode for this rig: off, observe (measure + plan only) or on.";
    };
    channels = lib.mkOption {
      type = lib.types.listOf lib.types.int;
      default = [ 1 6 11 ];
      description = "Candidate 2.4 GHz channels (the non-overlapping three by default).";
    };
  };

  config = lib.mkIf (cfg.mode != "off") {
    systemd.services.hitl-autochan = {
      description = "HITL provisioning-AP channel agent (measure, coordinate, idle-gated switch)";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" "NetworkManager.service" "hitl-manager.service" ];
      wants = [ "network-online.target" ];
      restartTriggers = [ src configFile ];
      unitConfig.StartLimitIntervalSec = 0;
      serviceConfig = {
        ExecStart = "${pkgs.python3}/bin/python3 -u ${src}/agent.py --config ${configFile}";
        Restart = "always";
        RestartSec = 10;
        # Root: iw scan/survey and nmcli connection modify need CAP_NET_ADMIN and NM's
        # root polkit rule; the agent touches nothing but the AP profile.
        StateDirectory = "hitl/autochan";
      };
    };
    # Peers reach :8089 over the LAN (hitl-rig-N.local via avahi): the tailnet ACL
    # does not let one tagged rig see another ("no matching peer"), so tailscale0
    # alone is not enough. Same exposure as the daemon's :8087; the agent refuses
    # POST /link-health from the DUT subnet and POST /reset from anything but loopback.
    networking.firewall.allowedTCPPorts = [ port ];
  };
}
