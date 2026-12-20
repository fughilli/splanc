# Hands-free recovery for the HITL bridge DUT `pi-bridge-1` (hitl-rig-3, a Pi 3B+;
# docs/design/hitl-bridge-unit.md §4.4). Only on hitl-rig-1; inert on every other rig.
#
# The Pi 3B+ boot ROM reads bootcode.bin from the SD card and, when it can't (no
# card, no FAT, no bootcode.bin), falls back to USB and then to network boot (OTP
# bit 17:29, set by default on the 3B+; rig-3 reads 17:3020000a). For that MAC only,
# rig-1 answers as a proxy DHCP server on its rack-LAN interface (it hands out no
# addresses: the LAN's own DHCP server still does that) and serves a recovery boot
# over TFTP: the bridge's own pi3 kernel with an initrd that writes the known-good
# bridge image, fetched over HTTP from here, to the card, checks it and reboots. The
# card then boots again by itself, as pi-bridge-1.
#
# What it can't recover: a card whose bootcode.bin is readable but corrupt, or a
# card that boots the firmware but whose later files (start.elf, config.txt, the
# kernel, the initrd) are bad. The ROM only falls back when it can't read
# bootcode.bin; past that point a hang is a hang (and with no power control, it
# needs hands). The bridge's tryboot + health-check rollback covers the system
# itself; this covers the card no longer booting at all.
#
# The payload and the image are data, not part of rig-1's system: seeded into
# /var/lib/hitl-bridge-recovery by pi/hitl/scripts/seed-bridge-recovery.sh (the
# payload is a store path built by pi/bridge/image#hitl-recovery-pi3, GC-rooted
# there; the image is the image-pi3-hitl CI artifact). Until it's seeded, both
# services stay off (ConditionPathExists). Nothing here touches hitl-reserved, the
# provisioning AP or NetworkManager's dnsmasq on wlan0: this dnsmasq binds end0
# only, serves no DNS (port=0) and answers only the bridge's PXE requests.
{ config, lib, pkgs, ... }:
let
  enabled = config.networking.hostName == "hitl-rig-1";
  iface = "end0";
  bridgeMac = "b8:27:eb:ee:d8:ad"; # hitl-rig-3's onboard LAN7515
  state = "/var/lib/hitl-bridge-recovery"; # payload -> store path; http/golden.img.zst{,.sha256}
  tftpRoot = "/run/hitl-bridge-netboot";
  httpPort = 8098;

  addrOf = ''
    addr=""
    for _ in $(seq 60); do
      addr="$(${pkgs.iproute2}/bin/ip -4 -o addr show dev ${iface} | ${pkgs.gawk}/bin/awk '{split($4, a, "/"); print a[1]; exit}')"
      [ -n "$addr" ] && break
      sleep 2
    done
    [ -n "$addr" ] || { echo "no IPv4 address on ${iface}" >&2; exit 1; }
  '';

  netboot = pkgs.writeShellScript "hitl-bridge-netboot" ''
    set -euo pipefail
    ${addrOf}
    # The TFTP root: the payload's files, and a cmdline.txt that points the recovery
    # initrd at this rig's image server.
    rm -rf ${tftpRoot}; mkdir -p ${tftpRoot}
    cp -L ${state}/payload/* ${tftpRoot}/
    sed "s|@URL@|http://$addr:${toString httpPort}/golden.img.zst|" ${state}/payload/cmdline.txt.in >${tftpRoot}/cmdline.txt
    rm -f ${tftpRoot}/cmdline.txt.in
    cat >/run/hitl-bridge-netboot.conf <<EOF
    port=0
    interface=${iface}
    bind-interfaces
    log-dhcp
    dhcp-range=$addr,proxy
    dhcp-mac=set:bridge,${bridgeMac}
    dhcp-ignore=tag:!bridge
    pxe-service=tag:bridge,0,"Raspberry Pi Boot"
    enable-tftp=${iface}
    tftp-root=${tftpRoot}
    EOF
    exec ${pkgs.dnsmasq}/bin/dnsmasq --keep-in-foreground --conf-file=/run/hitl-bridge-netboot.conf --pid-file=/run/hitl-bridge-netboot.pid
  '';

  http = pkgs.writeShellScript "hitl-bridge-recovery-http" ''
    set -euo pipefail
    ${addrOf}
    exec ${pkgs.busybox}/bin/busybox httpd -f -vv -p "$addr:${toString httpPort}" -h ${state}/http
  '';
in
{
  config = lib.mkIf enabled {
    systemd.tmpfiles.rules = [ "d ${state} 0755 root root -" "d ${state}/http 0755 root root -" ];

    systemd.services.hitl-bridge-netboot = {
      description = "Recovery netboot for the HITL bridge DUT (proxy DHCP + TFTP, its MAC only)";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.ConditionPathExists = "${state}/payload/bootcode.bin";
      serviceConfig = {
        ExecStart = netboot;
        Restart = "on-failure";
        RestartSec = 10;
      };
    };

    systemd.services.hitl-bridge-recovery-http = {
      description = "Known-good image server for the HITL bridge DUT's recovery netboot";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.ConditionPathExists = "${state}/http/golden.img.zst";
      serviceConfig = {
        ExecStart = http;
        Restart = "on-failure";
        RestartSec = 10;
        DynamicUser = true; # read-only access to the image; nothing else
      };
    };

    # Proxy DHCP (67, 4011), TFTP (69) and the image server, on the rack LAN only.
    networking.firewall.interfaces.${iface} = {
      allowedUDPPorts = [ 67 69 4011 ];
      allowedTCPPorts = [ httpPort ];
    };
  };
}
