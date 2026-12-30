# Keeping each reservation's container on its own boards (hitl-reserve package dutnet,
# splanc #1437), rendered as hitl-reserved's --dut-net-* flags by hitl-app.nix.
#
#   dutNetFilter  "observe": log what would be refused, refuse nothing.
#                 "enforce": refuse a container's connections to boards of other
#                 units, or boards another reservation claimed.  "off".
#   dutNetUnknown what happens to a station no unit or claim is known to own (netstack
#                 firmware's per-boot random MAC, a P4 missing from boardMacs): "allow" and
#                 log, or "deny" and log.
#   boardMacs     the C6 Wi-Fi MAC of each P4 board, by the serial of its CH343 USB bridge
#                 (which says nothing about the MAC). Tied to the board, so P4s may move
#                 between ports and rigs. A new P4 needs a line here; until then the
#                 journal names its serial. Its boot log prints the MAC plus 2:
#                 "[player] identity from the front end".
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
  options.hitl.boardMacs = lib.mkOption {
    type = lib.types.attrsOf (lib.types.strMatching "([0-9a-f]{2}:){5}[0-9a-f]{2}");
    default = {
      "5B90121344" = "b0:a6:04:98:6b:e8"; # rig-4 p4-c
      "5B90177207" = "b0:a6:04:98:68:84"; # rig-4 p4-d
      "5CF7179782" = "10:bd:a3:a2:aa:ac"; # rig-1 p4-e
      "5CF7180564" = "10:bd:a3:91:ce:dc"; # rig-1 p4-f
      "5CF7153559" = "98:a3:16:81:9e:d8"; # rig-5 p4-g
      "5CF7155722" = "98:a3:16:81:d0:a0"; # rig-5 p4-h
    };
    description = "hitl-reserved --board-mac: CH343 USB serial -> C6 Wi-Fi MAC.";
  };
}
