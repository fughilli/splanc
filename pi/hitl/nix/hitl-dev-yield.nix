# Per-rig "dev work yields to CI" settings for hitl-reserved (hitl-reserve
# engine/devyield.go, #43), rendered as the daemon's --backfill-guard and
# --dev-hold-limit flags by hitl-app.nix (the Pi pool rigs).
#
#   backfillGuard — classes that may not start on a unit an EARLIER queued
#                   reservation of a higher class could use. "dev" (the daemon's
#                   default): a dev request never takes the boards a waiting CI
#                   shape needs (2026-12-24: a dev soak's singles took 3 of rig-2's
#                   5 C6s ahead of seven queued CI 3-board gangs for ~55 min).
#                   "" turns it off.
#   devHoldLimit  — a dev hold that has run this long is released when a CI
#                   reservation that has queued >= 10 min could start on the units
#                   it frees (only the holds that request needs). "0" = off.
#                   Owner-approved 2026-12-24 at 30m for the four pool rigs.
#
# Keyed on networking.hostName like nix/hitl-planner.nix (the Pi fleet shares one
# nixosConfiguration). Hosts not listed keep the daemon defaults (guard "dev",
# hold limit off).
{ config, lib, ... }:
let
  poolRigs = [ "hitl-rig-1" "hitl-rig-2" "hitl-rig-4" "hitl-rig-5" ];
  isPool = lib.elem config.networking.hostName poolRigs;
in
{
  options.hitl.backfillGuard = lib.mkOption {
    type = lib.types.str;
    default = "dev";
    description = ''
      hitl-reserved --backfill-guard: comma-separated classes that may not
      backfill onto a unit an earlier, higher-class waiter could use ("" = off).
    '';
  };
  options.hitl.devHoldLimit = lib.mkOption {
    type = lib.types.str;
    default = if isPool then "30m" else "0";
    defaultText = lib.literalMD ''"30m" on the pool rigs listed in nix/hitl-dev-yield.nix, else "0" (off)'';
    description = ''
      hitl-reserved --dev-hold-limit (a Go duration; "0" = off): how long a dev
      hold may run before it yields to CI that has waited 10 min for its units.
    '';
  };
}
