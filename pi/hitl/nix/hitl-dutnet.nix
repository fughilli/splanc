# Keeping each reservation's container on its own boards (hitl-reserve package dutnet,
# splanc #1437), rendered as hitl-reserved's --dut-net-* flags by hitl-app.nix.
#
#   dutNetFilter  "observe": log what would be refused, refuse nothing.
#                 "enforce": refuse a container's connections to boards of other
#                 units, or boards another reservation claimed.  "off".
#   dutNetUnknown what happens to a station no unit or claim is known to own (netstack
#                 firmware's per-boot random MAC, a P4 without station_macs in
#                 seeded-units.json): "allow" and log, or "deny" and log.
#
# The filter fails open and says so in the journal: `journalctl -u hitl-manager -g dutnet`.
# Hosts not listed here (the phone bench, the Macs) share the host's network with
# their containers, where the filter cannot work.
{ config, lib, ... }:
let
  poolRigs = [ "hitl-rig-1" "hitl-rig-2" "hitl-rig-4" "hitl-rig-5" ];
in
{
  options.hitl.dutNetFilter = lib.mkOption {
    type = lib.types.enum [ "off" "observe" "enforce" ];
    default = if lib.elem config.networking.hostName poolRigs then "observe" else "off";
    defaultText = lib.literalMD ''"observe" on the pool rigs, else "off"'';
    description = "hitl-reserved --dut-net-filter.";
  };
  options.hitl.dutNetUnknown = lib.mkOption {
    type = lib.types.enum [ "allow" "deny" ];
    default = "allow";
    description = "hitl-reserved --dut-net-unknown.";
  };
}
