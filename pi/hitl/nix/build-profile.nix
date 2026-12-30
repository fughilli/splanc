# Records the build-affecting SBC_* env flags this system was evaluated with into
# the closure, as /etc/sbc/build-profile (one KEY=VALUE per line). sbc-deploy's
# `update` restores them from the RUNNING system, and its pre-switch guard refuses
# a new closure that would change one the operator didn't export — so a rig
# deployed with e.g. SBC_AP_DONGLE=1 keeps it on a plain `:update`, and a raw
# deploy_live that forgot it is stopped before anything is copied. See "Build
# profile" in @sbc_deploy//deploy/scripts:sbc_deploy.sh.
#
# Each module that reads a flag registers it here (hitl.buildProfile.SBC_X = …),
# NORMALIZED to the value that, exported again, reproduces the same build (e.g.
# "0" rather than unset). Imported by hitl-app.nix (Pi) and hitl-amd-ap.nix
# (amd-rig); NixOS dedups the double import.
#
# Every new SBC_* knob a module reads with builtins.getEnv must be added here too,
# or :update will not carry it (pi/hitl/BUILD.bazel's running_caps_cmd probes are
# only for systems deployed before this record existed).
{ config, lib, ... }:
{
  options.hitl.buildProfile = lib.mkOption {
    type = lib.types.attrsOf lib.types.str;
    default = { };
    description = "Build-affecting SBC_* env flags, recorded to /etc/sbc/build-profile.";
  };

  config.environment.etc."sbc/build-profile".text = lib.concatStrings
    (lib.mapAttrsToList (k: v: "${k}=${v}\n") config.hitl.buildProfile);
}
