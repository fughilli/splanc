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
  # joined shadow 2026-12-21 so the switch-to-on decision has fleet-wide data.
  plannerByHost = {
    "hitl-rig-1" = "shadow";
    "hitl-rig-2" = "shadow";
    "hitl-rig-4" = "shadow";
    "hitl-rig-5" = "shadow";
  };
in
{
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
