# Make a rig's next unexplained restart explainable (a journal that just stops, no oops/OOM/voltage
# line, says nothing about power vs. a freeze).
#
# 1. A freeze becomes a logged panic and a 10 s reboot instead of a silent
#    hardware-watchdog reset (systemd's RuntimeWatchdog, 21 s dw_wdt on RK3399):
#    kernel.panic=10, softlockup_panic=1. hung_task_panic stays 0: a stalled SD
#    write must not reboot a rig nobody can reach (hung tasks are still logged,
#    and netconsole carries that line).
# 2. netconsole: the kernel log leaves the box as it is written, so the last lines
#    before a hang or power loss survive. Every rig broadcasts it on its rack-LAN
#    interface (UDP 6666 to the subnet broadcast address, so no collector address or
#    MAC has to be known or stay put across DHCP); hitl-rig-1 and hitl-rig-2 collect
#    it into their journals (`journalctl -t netconsole-rx`), each line prefixed with
#    the sender's address. Two collectors so a collector's own crash is caught too.
#    Volume is the kernel log at the default console level (warnings and worse:
#    panics, oopses, hung tasks, watchdog, USB/MMC errors), a few lines a minute.
#
# No reserved memory and no boot-config change (no ramoops). Inert on amd-rig.
{ config, lib, pkgs, ... }:
let
  iface = "end0";
  port = 6666;
  collector = builtins.elem config.networking.hostName [ "hitl-rig-1" "hitl-rig-2" ];
  rx = pkgs.writeText "netconsole-rx.py" ''
    import socket, sys
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    s.bind(("", ${toString port}))
    while True:
        data, (src, _) = s.recvfrom(2048)
        for line in data.decode("utf-8", "replace").splitlines():
            if line.strip():
                sys.stdout.write("%s: %s\n" % (src, line))
        sys.stdout.flush()
  '';
  # end0's address (bounded wait: DHCP after boot), then its broadcast address.
  setup = pkgs.writeShellScript "hitl-netconsole-setup" ''
    set -eu
    PATH=${lib.makeBinPath [ pkgs.iproute2 pkgs.gawk pkgs.kmod pkgs.coreutils ]}
    modprobe netconsole
    t=/sys/kernel/config/netconsole/rack
    addr=""
    for _ in $(seq 60); do
      addr="$(ip -4 -o addr show dev ${iface} | awk '{print $4; exit}')"
      [ -n "$addr" ] && break
      sleep 2
    done
    [ -n "$addr" ] || { echo "no IPv4 address on ${iface}; netconsole off"; exit 0; }
    local_ip="''${addr%/*}"
    bcast="$(ip -4 -o addr show dev ${iface} | awk '{for (i = 1; i <= NF; i++) if ($i == "brd") {print $(i + 1); exit}}')"
    [ -n "$bcast" ] || { echo "no broadcast address on ${iface}; netconsole off"; exit 0; }
    if [ -d "$t" ]; then echo 0 > "$t/enabled"; else mkdir "$t"; fi
    echo ${iface} > "$t/dev_name"
    echo "$local_ip" > "$t/local_ip"
    echo "$bcast" > "$t/remote_ip"
    echo ff:ff:ff:ff:ff:ff > "$t/remote_mac"
    echo ${toString port} > "$t/remote_port"
    echo 1 > "$t/enabled"
    echo "netconsole: $local_ip -> $bcast:${toString port} on ${iface}"
  '';
  teardown = pkgs.writeShellScript "hitl-netconsole-teardown" ''
    t=/sys/kernel/config/netconsole/rack
    if [ -d "$t" ]; then echo 0 > "$t/enabled"; rmdir "$t"; fi
    exit 0
  '';
in
{
  boot.kernel.sysctl = {
    "kernel.panic" = 10;
    "kernel.softlockup_panic" = 1;
  };

  boot.kernelModules = [ "netconsole" ];

  systemd.services.hitl-netconsole = {
    description = "Broadcast the kernel log on the rack LAN (netconsole, UDP ${toString port})";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = setup;
      ExecStop = teardown;
    };
  };

  # The Pi rigs run the NixOS firewall: the collectors take netconsole on end0.
  networking.firewall.interfaces.${iface}.allowedUDPPorts = lib.mkIf collector [ port ];

  systemd.services.hitl-netconsole-rx = lib.mkIf collector {
    description = "Collect the rack's netconsole broadcasts into the journal";
    wantedBy = [ "multi-user.target" ];
    after = [ "network.target" ];
    serviceConfig = {
      ExecStart = "${pkgs.python3}/bin/python3 -u ${rx}";
      SyslogIdentifier = "netconsole-rx";
      Restart = "always";
      RestartSec = 5;
      DynamicUser = true;
      MemoryMax = "64M";
    };
  };
}
