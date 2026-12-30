# QEMU test: a MAX with Ethernet and Wi-Fi on ONE network answers at both addresses
# (network.nix), and its firewall still blocks what it should.
#
#   nix build ./pi/provisioning/nix#checks.aarch64-linux.dual-homed -L
#   # no `kvm` system feature: build the driver and run it (TCG, a few minutes):
#   nix build ./pi/provisioning/nix#checks.aarch64-linux.dual-homed.driver -o driver && ./driver/bin/nixos-test-driver
#
# `max` takes its firewall settings from the real MAX image's evaluated config
# (imageFirewall), not from network.nix, so this fails if the image ever loses them.
# `strict` is the same machine with the strict check: it must show the fault, which
# proves that the test can see it.
#
# `lan` is the rest of the network: it bridges the two virtual cables of each unit
# into one LAN (QEMU gives a node one NIC per VLAN), like an access point does.
{ pkgs, imageFirewall }:
let
  unit = { eth, wifi, firewall }: { lib, ... }: {
    networking.useDHCP = false;
    networking.firewall = firewall;
    networking.interfaces = lib.mkForce { };
    networking.primaryIPAddress = lib.mkForce wifi;
    # What NetworkManager sets up on the Pi: both links in one subnet, each with a
    # default route, Ethernet preferred.
    systemd.services.two-links = {
      wantedBy = [ "multi-user.target" ];
      after = [ "network-pre.target" ];
      path = [ pkgs.iproute2 ];
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      script = ''
        link() { # interface address metric
          ip link set "$1" up
          ip addr add "$2/22" dev "$1" noprefixroute
          ip route add 10.77.0.0/22 dev "$1" src "$2" metric "$3"
          ip route add default via 10.77.0.1 dev "$1" src "$2" metric "$3"
        }
        link eth1 ${eth} 100
        link eth2 ${wifi} 600
      '';
    };
    # The player's port answers; 9999 listens too but the firewall doesn't open it.
    systemd.services.web = {
      wantedBy = [ "multi-user.target" ];
      script = ''
        ${pkgs.python3}/bin/python3 -m http.server 9999 &
        exec ${pkgs.python3}/bin/python3 -m http.server 8443
      '';
      serviceConfig.WorkingDirectory = "/var/empty";
    };
  };
in
pkgs.testers.runNixOSTest {
  name = "max-dual-homed";

  nodes = {
    lan = { lib, ... }: {
      virtualisation.vlans = [ 1 2 3 4 ];
      networking.useDHCP = false;
      networking.firewall.enable = false;
      networking.interfaces = lib.mkForce {
        br0.ipv4.addresses = [{ address = "10.77.0.1"; prefixLength = 22; }];
      };
      networking.primaryIPAddress = lib.mkForce "10.77.0.1";
      networking.bridges.br0.interfaces = [ "eth1" "eth2" "eth3" "eth4" ];
      environment.systemPackages = [ pkgs.curl ];
    };
    max = {
      virtualisation.vlans = [ 1 2 ];
      imports = [ (unit { eth = "10.77.0.70"; wifi = "10.77.0.65"; firewall = imageFirewall; }) ];
    };
    strict = {
      virtualisation.vlans = [ 3 4 ];
      imports = [
        (unit {
          eth = "10.77.0.80";
          wifi = "10.77.0.75";
          firewall = imageFirewall // { checkReversePath = true; };
        })
      ];
    };
  };

  testScript = ''
    ETH, WIFI = "10.77.0.70", "10.77.0.65"
    S_ETH, S_WIFI = "10.77.0.80", "10.77.0.75"

    def answers(addr, port=8443):
        return lan.execute(f"curl -s -o /dev/null --max-time 5 http://{addr}:{port}/")[0] == 0

    def pings(addr, *args):
        return lan.execute(f"ping -c 3 -i 0.3 -W 2 {' '.join(args)} {addr}")[0] == 0

    def link(unit, dev, state):
        unit.succeed(f"ip link set {dev} {state}")
        if state == "up":  # a downed link loses its routes
            unit.succeed("ip addr flush dev eth1; ip addr flush dev eth2; systemctl restart two-links")

    start_all()
    lan.wait_for_unit("multi-user.target")
    for unit in (max, strict):
        unit.wait_for_unit("two-links.service")
        unit.wait_for_unit("firewall.service")
        unit.wait_for_open_port(8443)
        unit.wait_for_open_port(9999)

    # Both links answer ARP for both addresses, and whichever wins decides which link
    # the traffic takes. Pin each address to its own link: the case that failed.
    for unit, eth, wifi in ((max, ETH, WIFI), (strict, S_ETH, S_WIFI)):
        for dev, addr in (("eth1", eth), ("eth2", wifi)):
            mac = unit.succeed(f"cat /sys/class/net/{dev}/address").strip()
            lan.succeed(f"ip neigh replace {addr} lladdr {mac} dev br0 nud permanent")
    lan.wait_until_succeeds(f"ping -c 1 -W 2 {ETH}", timeout=120)
    lan.wait_until_succeeds(f"ping -c 1 -W 2 {S_ETH}", timeout=120)

    with subtest("the control shows the fault: strict drops the Wi-Fi address"):
        assert answers(S_ETH) and pings(S_ETH)
        assert not answers(S_WIFI) and not pings(S_WIFI)

    with subtest("both links up: the MAX image answers at both addresses"):
        for addr in (ETH, WIFI):
            assert pings(addr), f"no ping reply from {addr}"
            assert answers(addr), f"8443 doesn't answer at {addr}"

    with subtest("ports the image doesn't open stay closed on both links"):
        for addr in (ETH, WIFI):
            assert not answers(addr, 9999), f"9999 is open at {addr}"

    with subtest("a source the unit has no route to is still dropped"):
        lan.succeed("ip addr add 203.0.113.5/32 dev lo")
        assert pings(ETH, "-I", "203.0.113.5"), "control: routable by the default route"
        max.succeed("ip route add unreachable 203.0.113.0/24")
        drops = "iptables -t mangle -nvxL nixos-fw-rpfilter | awk '$3 == \"DROP\" { print $1 }'"
        before = int(max.succeed(drops))
        assert not pings(ETH, "-I", "203.0.113.5")
        assert int(max.succeed(drops)) >= before + 3

    with subtest("each link alone"):
        link(max, "eth2", "down")
        assert answers(ETH) and pings(ETH)
        link(max, "eth2", "up")
        link(max, "eth1", "down")
        assert answers(WIFI) and pings(WIFI)
  '';
}
