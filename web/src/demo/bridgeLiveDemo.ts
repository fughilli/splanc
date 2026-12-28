/**
 * `?demo=bridgelive`: Live via bridge against a scripted bridge (layout-guard and
 * screenshot scenarios), so the screen renders with fixtures in every reachability
 * state and with failed sends, without a relay or a real bridge:
 *
 *   Living Room, Kitchen     connected
 *   Porch Arch               seen lately (no session right now): reachable
 *   Stair Rail, Garden Path  unreachable (the bridge lost them): every send fails
 *   Attic                    only remembered: unknown
 *
 * Controls to the unreachable ones come back as `err offline` frames, and queries
 * answer per player (failures for them), as a real bridge does. Needs the app to be
 * paired already (seed `splanc.bridge.v1`).
 *
 * `bridgelive-old`: the same bridge before lamp frames (it needs its update);
 * `bridgelive-off`: one that can't be reached;
 * `bridgelive-reset`: Porch Arch was reset, so it has a new certificate.
 */

import type { LiveSocket } from "../net/bridgeLive";
import type { LivePlayer, PerPlayer } from "../net/liveProtocol";
import { bridgeHub } from "../net/bridgeHub";
import { setBridgeLiveClientOptions } from "../ui/screens/bridgeLive";

const OPEN = 1;

function players(now: number): LivePlayer[] {
  const base = { features: ["crossfade", "decks", "keypoints", "time_base", "uniform_commit"], lock: null, effect: "aurora", fw: "1.24.0" };
  return [
    { ...base, id: "58:E6:C5:00:00:11", name: "Living Room", host: "living-room.local:8443", room: "Downstairs", connected: true, reach: "connected", last_seen: now, fps: { current: 60, target: 60, auto: true, lagging: false, achieved: 60 } },
    { ...base, id: "58:E6:C5:00:00:12", name: "Kitchen", host: "192.168.1.22", room: "Downstairs", connected: true, reach: "connected", last_seen: now, fps: { current: 55, target: 60, auto: true, lagging: false, achieved: 55 } },
    { ...base, id: "58:E6:C5:00:00:13", name: "Porch Arch", host: "192.168.1.23", room: "Outside", connected: false, reach: "seen", last_seen: now - 40_000 },
    { ...base, id: "58:E6:C5:00:00:14", name: "Stair Rail", host: "192.168.1.24", room: "Downstairs", connected: false, reach: "unreachable", reach_error: "no reply to two heartbeat pings after 9 s of silence: it rebooted, moved to another IP, or dropped off Wi-Fi", last_seen: now - 3_600_000 },
    { ...base, id: "58:E6:C5:00:00:15", name: "Garden Path", host: "192.168.1.25", room: "Outside", connected: false, reach: "unreachable", reach_error: "connect EHOSTUNREACH 192.168.1.25:443", last_seen: now - 7_200_000 },
    { ...base, id: "58:E6:C5:00:00:16", name: "Attic", host: "192.168.1.26", connected: false, reach: "unknown", effect: null },
  ];
}

const UNIFORMS = [
  { name: "speed", width: 1, ui: { kind: "slider", min: 0, max: 4, step: 0 }, default: [1], current: [1.4] },
  { name: "hue", width: 1, ui: { kind: "slider", min: 0, max: 1, step: 0 }, default: [0.6], current: [0.62] },
  { name: "sparkle", width: 1, ui: { kind: "toggle" }, default: [1], current: [1] },
];

class DemoBridgeSocket implements LiveSocket {
  readyState = 0;
  bufferedAmount = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  private readonly list = players(Date.now());

  constructor(private readonly variant: string) {
    if (variant === "reset") for (const p of this.list) if (p.name === "Porch Arch") p.new_identity = true;
    setTimeout(() => {
      if (variant === "off") {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = OPEN;
      this.onopen?.();
    }, 30);
  }

  private reply(m: unknown): void {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(m) }), 40);
  }

  private target(to: unknown): LivePlayer[] {
    const ids = Array.isArray(to) ? new Set(to as string[]) : null;
    return this.list.filter((p) => !ids || ids.has(p.id));
  }

  private down(p: LivePlayer): boolean {
    return p.reach === "unreachable";
  }

  send(data: string): void {
    if (data === "ping") return;
    const m = JSON.parse(data) as Record<string, unknown> & { t: string; id?: number; op?: string; to?: unknown };
    if (m.t === "hello") {
      this.reply({
        t: "welcome",
        v: 1,
        bridge: { id: "demo-bridge", ...(this.variant === "old" ? {} : { version: "1.20.0" }) },
        ...(this.variant === "old" ? {} : { frames: 1 }),
        via: "relay",
        lan: this.variant === "" ? null : { url: "wss://192.168.1.40:8443/live", page: "https://192.168.1.40:8443/", sha256: "" },
        players: this.list,
        rooms: { Downstairs: this.list.filter((p) => p.room === "Downstairs").map((p) => p.id), Outside: this.list.filter((p) => p.room === "Outside").map((p) => p.id) },
        tick_ms: 33,
      });
    } else if (m.t === "ping") {
      this.reply({ t: "pong", id: m.id });
    } else if (m.t === "c") {
      for (const p of this.target(m.to)) {
        if (this.down(p)) this.reply({ t: "err", code: "offline", message: `${p.name} isn't connected to the bridge: ${p.reach_error}`, player: p.id });
      }
    } else if (m.t === "q") {
      const results: PerPlayer[] = this.target(m.to).map((p) =>
        this.down(p)
          ? { player: { id: p.id, name: p.name }, ok: false, error: `${p.name}: the bridge couldn't reach it (${p.reach_error})` }
          : { player: { id: p.id, name: p.name }, ok: true, result: m.op === "effect" ? { effect_id: "aurora", uniforms: UNIFORMS, keypoints: [{ name: "Calm" }, { name: "Peak" }, { name: "Embers" }] } : { device_rtt_ms: 18 } },
      );
      this.reply({ t: "r", id: m.id, ok: true, results });
    }
  }

  close(): void {
    this.readyState = 3;
  }
}

export function setupBridgeLiveDemo(variant = ""): void {
  const options = { factory: () => new DemoBridgeSocket(variant), preferLan: false };
  setBridgeLiveClientOptions(options);
  bridgeHub.setOptions(options);
}
