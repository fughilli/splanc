/**
 * This machine's real local networks (cable, Wi-Fi): where players can be. Used by
 * the mDNS browse (discovery.ts) and the LAN sweep (registry.ts).
 */

import { networkInterfaces } from "node:os";

/** Interfaces that are never the players' LAN: VPN / overlay tunnels (Tailscale,
 * WireGuard, macOS utun, ZeroTier, PPP). */
const TUNNEL_IFACE = /^(tailscale|utun|tun|tap|wg|zt|ppp|ipsec)/i;
/** Host-internal virtual networks (container / VM bridges): never the players' LAN,
 * and must not use up the sweep's two-LAN cap before the real Wi-Fi/Ethernet is reached. */
const VIRTUAL_IFACE = /^(docker|br-|veth|virbr|vnet|lxc|lxd|cni|flannel|podman|vboxnet|vmnet|kube)/i;

export type Iface = { address: string; netmask: string; family: string | number; internal: boolean };

export const ipv4 = (a: string): number => a.split(".").reduce((n, o) => n * 256 + (Number(o) & 255), 0);
export const dotted = (n: number): string => [24, 16, 8, 0].map((b) => (n >>> b) & 255).join(".");
/** Leading one bits of a (contiguous) netmask. */
export const prefixOf = (netmask: string): number => Math.clz32(~ipv4(netmask));

/** Our IPv4 addresses on local networks, in interface order: no loopback, tunnels,
 * container bridges, CGNAT (100.64.0.0/10: Tailscale) or point-to-point links. */
export function lanAddrs(ifaces: NodeJS.Dict<Iface[]> = networkInterfaces()): Iface[] {
  return Object.entries(ifaces).flatMap(([name, addrs]) =>
    TUNNEL_IFACE.test(name) || VIRTUAL_IFACE.test(name)
      ? []
      : (addrs ?? []).filter(
          (a) =>
            (a.family === "IPv4" || a.family === 4) &&
            !a.internal &&
            ipv4(a.address) >>> 22 !== ipv4("100.64.0.0") >>> 22 &&
            prefixOf(a.netmask) < 31,
        ),
  );
}
