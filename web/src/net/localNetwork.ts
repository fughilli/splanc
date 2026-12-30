/**
 * The browser's local network permission (Chrome's Local Network Access; WebSockets since
 * Chrome 147). A page from the internet may only reach devices on the user's network once the
 * user allowed it. The WebSocket to a lamp then just fails, like for any other reason, so this
 * reads the permission itself to say what is really in the way.
 *
 * Measured: Chrome 158 on Android asks right away, over the app's own message and before the
 * lamp's certificate is trusted, and "denied" is readable from then on. Chromium 149 on a
 * computer checked the certificate first. "prompt" only means not decided yet: a failed
 * connection in that state can have any other cause too.
 */

import { isNativePlatform } from "./native";

export type LanPermission = "granted" | "prompt" | "denied" | "unknown";

/** The two permissions: devices on the network, and this computer itself. */
type LanPermissionName = "local-network" | "loopback-network";

const isLoopback = (host: string): boolean =>
  host === "localhost" || host.endsWith(".localhost") || /^127\./.test(host) || host === "[::1]";
const isPrivate = (host: string): boolean =>
  isLoopback(host) ||
  host.endsWith(".local") ||
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host) ||
  /^\[(f[cd]|fe[89ab])/i.test(host);

/** Which permission a page at `pageHost` needs for `url`; null = none (or not a socket). */
export function lanPermissionFor(url: string, pageHost: string): LanPermissionName | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "wss:" && u.protocol !== "ws:") return null; // ble:<id>, the demo
  if (!isPrivate(u.hostname) || isPrivate(pageHost)) return null; // a page served locally isn't asked
  return isLoopback(u.hostname) ? "loopback-network" : "local-network";
}

type Status = { state: string; onchange: (() => void) | null };

export class LocalNetworkPermission {
  private readonly states = new Map<LanPermissionName, LanPermission>();
  private started = false;

  constructor(
    private readonly query: ((name: LanPermissionName) => Promise<Status>) | null,
    private readonly pageHost: () => string,
  ) {}

  /** Read both states once and follow them; `changed` runs on every change. */
  start(changed: () => void): void {
    if (this.started || !this.query) return;
    this.started = true;
    // Never the older combined name "local-network-access": querying it crashes the page in
    // some Chrome versions. A browser that doesn't know these names rejects: "unknown".
    for (const name of ["local-network", "loopback-network"] as const) {
      void this.query(name).then(
        (s) => {
          const read = (): void => {
            const now = s.state === "granted" || s.state === "denied" || s.state === "prompt" ? s.state : "unknown";
            if (this.states.get(name) === now) return;
            this.states.set(name, now);
            changed();
          };
          s.onchange = read;
          read();
        },
        () => undefined,
      );
    }
  }

  /** The state that decides about a connection to `url`. */
  for(url: string | null | undefined): LanPermission {
    if (!url || this.states.size === 0) return "unknown"; // this browser has no such permission
    const name = lanPermissionFor(url, this.pageHost());
    return (name && this.states.get(name)) ?? "unknown";
  }
}

export const localNetwork = new LocalNetworkPermission(
  !isNativePlatform() && typeof navigator !== "undefined" && navigator.permissions?.query
    ? (name) => navigator.permissions.query({ name: name as PermissionName }) as unknown as Promise<Status>
    : null,
  () => (typeof location !== "undefined" ? location.hostname : ""),
);

/** The connection's short state (saved devices, header) in that case: not "trust needed". */
export const LAN_DENIED_STATUS = "blocked by the browser";

/** The browser refuses the connection: the one thing that helps, and how. */
export function lanDeniedText(name?: string): string {
  return (
    "This browser isn't allowed to reach devices on your local network, so it can't connect to " +
    `${name || "this device"} over Wi-Fi. Open the browser's settings for this site (the icon next ` +
    "to the address), allow local network access, then try again."
  );
}

/** Not decided yet: the browser asks on the first connection. */
export const LAN_PROMPT_TEXT = "If your browser asks whether this site may access other devices on your local network, choose Allow.";
