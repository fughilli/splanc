/**
 * Schedule rules a lamp missed while it was off (#2178), sent to it once it is heard again:
 * over the connection this phone has to another lamp of the mesh, never by connecting to it.
 * Unasked only when the lamp still has the version from before the change (net/catchUp.ts);
 * anything else waits for the user's tap in the lamp's Events, and holds nothing else up.
 */

import type { ClientMessage } from "@ledmapper/protocol";
import { catchUp, ruleSum } from "../net/catchUp";
import type { DeviceLogClient } from "../net/deviceLog";
import type { GroupClient } from "../net/groupWrite";
import { meshPeers, meshResultError, type MeshResultInfo, type MeshStateInfo } from "../net/mesh";
import { getMemberRules } from "../net/meshMember";
import { readSchedule, ruleToWire, type ScheduleClient } from "../net/schedule";
import { deviceEvents, type MissedEvent } from "./deviceEvents";
import { meshStore } from "./meshStore";

export interface CatchUpClient extends Omit<GroupClient, "meshSend">, Pick<ScheduleClient, "getSchedule">, DeviceLogClient {
  readonly isConnected: boolean;
  getMesh(): Promise<MeshStateInfo>;
  meshSend(inner: ClientMessage, opts: { nodes: number[]; skipGateway: boolean; timeoutMs: number }): Promise<MeshResultInfo>;
}

/** Looked at this often while a change is outstanding. */
export const CATCH_UP_EVERY_MS = 60_000;
/** A lamp that is there but didn't take it is tried again after this. */
export const RETRY_MS = 5 * 60_000;

export class MeshCatchUp {
  private client: CatchUpClient | null = null;
  /** Lamps heard at the last look: when they were last tried. A lamp not heard is taken out. */
  private readonly tried = new Map<string, number>();
  private busy = false;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The connection to use (null: none). */
  use(c: CatchUpClient | null): void {
    if (c !== this.client) this.tried.clear();
    this.client = c;
  }

  private async outstanding(meshId: number, self: number): Promise<{ deviceId: string; node: number; events: MissedEvent[] }[]> {
    const rec = await meshStore.get(meshId);
    const out = [];
    for (const m of rec?.members ?? []) {
      if (!m.deviceId || m.node === self || rec!.revoked.includes(m.keyHash)) continue;
      const events = (await deviceEvents.list(m.deviceId)).filter((e): e is MissedEvent => e.kind === "missed" && !!e.rules?.length);
      if (events.length) out.push({ deviceId: m.deviceId, node: m.node, events });
    }
    return out;
  }

  /** One look. Asks the lamps nothing while no change is outstanding. */
  async tick(): Promise<void> {
    const c = this.client;
    if (this.busy || !c?.isConnected || !c.meshAll || !c.meshState?.member) return;
    this.busy = true;
    try {
      const todo = await this.outstanding((c.meshState.meshId ?? 0) >>> 0, c.meshState.node ?? 0);
      if (!todo.length) return;
      const peers = new Map(meshPeers(await c.getMesh()).map((m) => [m.node, m]));
      for (const t of todo) {
        const peer = peers.get(t.node);
        if (!peer) {
          this.tried.delete(t.deviceId);
          continue;
        }
        // The mesh lists a lamp for another 30 s after its last word: it is back only once
        // heard since the change it missed.
        const missedAt = Math.max(...t.events.map((e) => e.at));
        if (this.now() - (peer.seenMsAgo ?? 0) <= missedAt) continue;
        const last = this.tried.get(t.deviceId);
        if (last !== undefined && last > missedAt && this.now() - last < RETRY_MS) continue;
        this.tried.set(t.deviceId, this.now());
        await this.lamp(c, t.node, t.events, false).catch(() => undefined);
      }
    } catch {
      // The link went, or the lamp was busy: the next look.
    } finally {
      this.busy = false;
    }
  }

  /** The user's tap: the version of the connected lamp goes to this one. Returns why not. */
  async sendNow(e: MissedEvent): Promise<string | null> {
    const c = this.client;
    if (!c?.isConnected || !c.meshAll || !c.meshState?.member) return "Connect to another lamp of this mesh first";
    const rec = await meshStore.get((c.meshState.meshId ?? 0) >>> 0);
    const m = rec?.members.find((x) => x.deviceId === e.deviceId);
    if (!m || m.node === c.meshState.node) return "Connect to another lamp of this mesh first";
    if (!meshPeers(await c.getMesh()).some((x) => x.node === m.node)) return "The lamp isn't heard yet: is it on?";
    return (await this.lamp(c, m.node, [e], true)) ? null : "The lamp didn't take it";
  }

  /** Bring one lamp up to date; whether everything has reached it. */
  private async lamp(c: CatchUpClient, node: number, events: MissedEvent[], tapped: boolean): Promise<boolean> {
    const now = await getMemberRules(c, 0);
    // Without the connected lamp's there is nothing to compare: the user is asked anyway.
    const there = now && (await getMemberRules(c, node));
    let all = true;
    let rules: Awaited<ReturnType<typeof readSchedule>>["rules"] | null = null;
    for (const e of events) {
      const plans = e.rules!.map((r) => ({ id: r.id, plan: catchUp(r.before, ruleSum(now, r.id), ruleSum(there, r.id)) }));
      const open = plans.filter((p) => p.plan !== "done");
      if (open.length && !tapped && open.some((p) => p.plan === "ask")) {
        all = false;
        if (!e.ask) await deviceEvents.record({ ...e, ask: there && now ? "differs" : "unknown" });
        continue;
      }
      let ok = true;
      if (open.length) rules ??= (await readSchedule(c)).rules;
      for (const p of open) {
        const rule = rules!.find((r) => r.id === p.id);
        const inner = rule ? { type: "set_schedule", rules: [ruleToWire(rule)] } : { type: "delete_schedule", id: p.id };
        const r = await c.meshSend(inner as unknown as ClientMessage, { nodes: [node], skipGateway: true, timeoutMs: 4000 });
        const m = r.members?.find((x) => x.node === node);
        // No status on the wire: OK (the enum's zero).
        ok &&= !meshResultError(r) && !!m && (m.status === undefined || m.status === 0 || m.status === "MESH_MEMBER_OK");
      }
      if (ok) await deviceEvents.drop(e.deviceId, e.id);
      else all = false;
    }
    return all;
  }
}

export const meshCatchUp = new MeshCatchUp();
