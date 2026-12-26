# LAN reachability of a Splanc MAX that has Ethernet AND Wi-Fi on the same network.
#
# Linux answers from whichever interface has the best route (Ethernet, metric 100),
# also for traffic that came in over the other one. NixOS's firewall defaults to a
# STRICT reverse-path check, which drops every packet that didn't arrive on the
# interface its answer would leave by, so the unit's Wi-Fi address was dead whenever
# Ethernet was plugged in too, while its .local name could still resolve to it.
#
# "loose" only asks that the source is reachable by SOME interface. Every other
# firewall rule (open ports, ping, default drop) is untouched. It is one setting for
# IPv4 and IPv6. Test: vm-test-dual-homed.nix.
{ ... }:
{
  networking.firewall.checkReversePath = "loose";
}
