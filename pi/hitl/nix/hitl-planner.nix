# Per-rig mode of hitl-reserve's spatiotemporal planner (hitl-reserve
# docs/design/colocated-scheduling.md), rendered as the daemon's --planner flag.
#
#   off    — today's behaviour: greedy placement, no plan computed (the default).
#   shadow — the daemon computes and publishes its plan (GET /schedule, POST /quote,
#            planned slots on the live schedule dashboard via /metrics/schedule)
#            but placement stays exactly as with off. The rollout step: compare the
#            plan's ETAs with what actually happens before turning it on.
#   on     — places by the plan (gang-aware, no starvation). Owner decision per rig.
#
# Per rig, like the concurrency caps in hitl-app.nix: the Pi fleet shares one
# nixosConfiguration and gets its identity from the deploy-time --hostname, so the
# rig list below is keyed on networking.hostName. Adding a rig to shadow (or on)
# is a one-line change here plus that rig's redeploy. Imported by every Linux
# daemon module (hitl-app.nix, hitl-sdr.nix; hitl-phone-daemon.nix shares
# amd-rig's value), so the same setting covers every daemon on a host.
{ config, lib, ... }:
let
  # Rollout (D-804 follow-up): rig-4 and rig-5 first, in shadow; rig-1 and rig-2
  # joined shadow 2026-12-21. D-971 (2026-12-26, owner): all four on, with a 5-minute
  # reserve (reserveAfterByHost), compared against the shadow baseline after 24 h.
  # 2026-12-26: rigs 2, 4 and 5 back to shadow under the D-971 rule (p90 wait more
  # than 25% worse after 8 h at a matched load: all jobs +47%, +93%, +82%); a
  # schedsim replay found no setting that gains there. Rig-1 stays on (D-973).
  plannerByHost = {
    "hitl-rig-1" = "on";
    "hitl-rig-2" = "shadow";
    "hitl-rig-4" = "shadow";
    "hitl-rig-5" = "shadow";
  };
  # How long a queued request waits before its planned slot becomes binding (the
  # daemon's --planner-reserve-after; its built-in default is 30m). Unlisted = default.
  reserveAfterByHost = {
    "hitl-rig-1" = "5m";
  };
in
{
  options.hitl.plannerReserveAfter = lib.mkOption {
    type = lib.types.nullOr lib.types.str;
    default = reserveAfterByHost.${config.networking.hostName} or null;
    defaultText = lib.literalMD ''the rig's entry in nix/hitl-planner.nix, else null (the daemon's 30m)'';
    description = ''
      hitl-reserved --planner-reserve-after for this host (a Go duration, e.g. "5m"):
      once a queued request has waited this long, its planned slot is binding and
      later requests plan around it. null leaves the daemon's default.
    '';
  };

  options.hitl.planner = lib.mkOption {
    type = lib.types.enum [ "off" "shadow" "on" ];
    default = plannerByHost.${config.networking.hostName} or "off";
    defaultText = lib.literalMD ''"shadow" on the rigs listed in nix/hitl-planner.nix, else "off"'';
    description = ''
      hitl-reserved --planner mode for this host: off (greedy, no plan), shadow
      (plan computed and published, placement unchanged) or on (placement by
      the plan).
    '';
  };
}
