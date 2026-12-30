/**
 * A fake Splanc mesh over FakePlayers (docs/design/mesh.md §8, mesh-m6.md): whichever
 * member gets `get_mesh` / `mesh_send` acts as the gateway, as any fixture can. It answers
 * get_mesh with the member list, relays allow-listed control to the members (applied on
 * arrival, like the FakePlayer's own scheduled changes, and recorded with their instant),
 * shares effects (M6: every target loads it; "mesh_cue": `hold` fetches only, a share with
 * `applyAtMs` switches), and pushes the per-member mesh.result. Members follow the
 * gateway's time base (the show clock, mesh.md §6.3). The agent must never open a member.
 */

import { decodeClient } from "../../web/src/net/proto";
import { firmwareWord, nodeOfMac } from "../src/meshDeploy";
import type { FakePlayer } from "./fakePlayer";

type Msg = Record<string, unknown> & { type: string };

const bytes = (v: unknown): Uint8Array => (typeof v === "string" ? new Uint8Array(Buffer.from(v, "base64")) : (v as Uint8Array));

export interface MeshOp {
  gateway: string;
  inner: string;
  hold: boolean;
  applyAtMs: number | undefined;
  innerApplyAtMs: number | undefined;
  deck: number | undefined;
  activate: boolean | undefined;
  /** The inner message's effectId (a share's, a set_effect's, set_uniforms{effectId}). */
  effectId: string | undefined;
  /** A set_crossfade glide's length (0: a cut). */
  durationMs: number;
  nodes: number[];
  at: number;
}

export class FakeMesh {
  readonly ops: MeshOp[] = [];
  /** Members that miss a cue's fetch: they answer MISSING to the hold, and load the
   * effect late on the switch (code LATE). */
  readonly missBlob = new Set<FakePlayer>();
  /** Members that never answer (off, out of range). */
  readonly silent = new Set<FakePlayer>();
  private held: { inner: string; nodes: string } | null = null;

  constructor(
    readonly members: FakePlayer[],
    readonly meshId = 0x5350_4c39,
  ) {
    for (const p of members) {
      p.handlers.set("get_mesh", () => this.state(p));
      p.handlers.set("mesh_send", (m) => this.send(p, m));
      p.handlers.set("get_device_log", (m) => this.deviceLog(p, m));
    }
  }

  /** Each member's telemetry record (#1424), when a test sets one: by node. */
  readonly telemetry = new Map<number, Uint8Array>();

  /** Each fixture's member records (DEVICE_LOG_MEMBER, 40 B each), when a test sets them:
   * by node (the gateway's own under its node; asked for as node 0). */
  readonly records = new Map<number, Uint8Array>();
  /** Member records a page (the firmware: 3 over the mesh, 6 directly). */
  recordsPerPage = 3;

  /** get_device_log through the gateway: a member's telemetry record (part 3) or its
   * member records (part 4, paged). */
  private deviceLog(g: FakePlayer, m: Msg): Msg {
    const node = Number(m["node"] ?? 0);
    const part = m["part"];
    const base = { type: "device_log", part, source: Number(m["source"] ?? 0), node };
    if (part === "DEVICE_LOG_MEMBER" || part === 4) {
      const rec = this.records.get(node === 0 ? this.node(g) : node);
      if (!rec || (node !== 0 && !this.members.some((p) => p !== g && this.node(p) === node))) return { ...base, error: "unknown_node" };
      const total = rec.length / 40;
      const from = Number(m["offset"] ?? 0);
      const n = Math.min(this.recordsPerPage, total - from);
      const data = rec.subarray(from * 40, (from + n) * 40);
      return { ...base, start: "0", end: String(total), offset: String(from), next: String(from + n), data: Buffer.from(data).toString("base64"), layout: 1, recordSize: 40 };
    }
    const rec = this.telemetry.get(node);
    if ((part !== "DEVICE_LOG_TELEMETRY" && part !== 3) || !rec || !this.members.some((p) => p !== g && this.node(p) === node)) {
      return { ...base, error: rec ? "unsupported" : "unknown_node" };
    }
    return { ...base, end: "1", next: "1", data: Buffer.from(rec).toString("base64"), layout: 1, recordSize: rec.length };
  }

  node(p: FakePlayer): number {
    return nodeOfMac(p.mac)!;
  }

  private state(g: FakePlayer): Msg {
    return {
      type: "mesh",
      state: {
        on: true,
        member: true,
        node: this.node(g),
        meshId: this.meshId,
        gateway: true,
        // Each member's build word (MeshMember.firmware), as its status reports it.
        members: this.members.filter((p) => p !== g).map((p) => ({ node: this.node(p), firmware: firmwareWord(p.fwVersion) })),
      },
    };
  }

  /** The members follow the gateway's time base (the show clock maps it). */
  private syncTime(g: FakePlayer): void {
    if (g.timeBase === null) return;
    for (const p of this.members) if (p !== g) p.timeBase = g.timeBase - g.clockOffsetMs + p.clockOffsetMs;
  }

  private send(g: FakePlayer, m: Msg): Msg | null {
    this.syncTime(g);
    const inner = decodeClient(bytes(m["inner"])) as unknown as Msg;
    const t = (m["targets"] ?? {}) as { nodes?: number[]; skipGateway?: boolean };
    const nodes = t.nodes ?? [];
    const targets = this.members.filter((p) => p !== g && (nodes.length === 0 || nodes.includes(this.node(p))));
    const opId = Number(m["opId"] ?? 0);
    const hold = m["hold"] === true;
    const applyAtMs = typeof m["applyAtMs"] === "number" ? (m["applyAtMs"] as number) : undefined;
    this.ops.push({
      gateway: g.name,
      inner: inner.type,
      hold,
      applyAtMs,
      innerApplyAtMs: typeof inner["applyAtMs"] === "number" ? (inner["applyAtMs"] as number) : undefined,
      deck: inner["deck"] as number | undefined,
      activate: inner["activate"] as boolean | undefined,
      effectId: inner["effectId"] as string | undefined,
      durationMs: (inner["durationMs"] as number) ?? 0,
      nodes,
      at: performance.now(),
    });
    const cue = g.features.includes("mesh_cue");
    const answers: { node: number; status: string; code?: number }[] = [];
    let direct: Msg | null;
    if (inner.type === "submit_effect") {
      const key = { inner: String(m["inner"]), nodes: nodes.join(",") };
      const timed = cue && applyAtMs !== undefined ? { applyAtMs } : {};
      if (cue && hold) {
        // A cue: fetched everywhere, loaded nowhere.
        this.held = key;
        for (const p of targets) {
          if (this.silent.has(p)) continue;
          answers.push({ node: this.node(p), status: this.missBlob.has(p) ? "MESH_MEMBER_MISSING" : "MESH_MEMBER_OK" });
        }
      } else {
        // M6: every target loads it (on its time, the fake on arrival); a timed switch of
        // the cue carries the caller's instant.
        const switching = cue && applyAtMs !== undefined && this.held?.inner === key.inner && this.held.nodes === key.nodes;
        this.held = null;
        if (!t.skipGateway) g.applyRelayed({ ...inner, ...timed });
        for (const p of targets) {
          if (this.silent.has(p)) continue;
          p.applyRelayed({ ...inner, ...timed });
          const late = switching && this.missBlob.has(p);
          answers.push({ node: this.node(p), status: "MESH_MEMBER_OK", ...(late ? { code: 0xb011 } : {}) });
        }
      }
      direct = { type: "result_ready", mapId: inner["effectId"] };
    } else if (inner.type === "submit_driver" || inner.type === "submit_module") {
      // A module / driver share (mesh_blob.rs share_module): the gateway answers at once,
      // a driver with result_ready{"drv:<FNV-1a of the fxb>"}, and loads it only if named.
      const prog = bytes(inner["fxb"] ?? inner["fxm"]);
      let h = 0x811c9dc5;
      for (const b of prog) h = Math.imul(h ^ b, 0x01000193) >>> 0;
      const local = t.skipGateway ? null : g.applyRelayed(inner);
      direct = inner.type === "submit_driver" ? { type: "result_ready", mapId: `drv:${h.toString(16).padStart(8, "0")}` } : local;
      for (const p of targets) {
        if (this.silent.has(p)) continue;
        p.applyRelayed(inner);
        answers.push({ node: this.node(p), status: "MESH_MEMBER_OK" });
      }
    } else {
      direct = t.skipGateway ? null : g.applyRelayed(inner);
      for (const p of targets) {
        if (this.silent.has(p)) continue;
        p.applyRelayed(inner);
        answers.push({ node: this.node(p), status: "MESH_MEMBER_OK" });
      }
    }
    for (const p of targets) if (this.silent.has(p)) answers.push({ node: this.node(p), status: "MESH_MEMBER_MISSING" });
    setTimeout(() => g.pushAll({ type: "mesh", result: { opId, members: answers, complete: true } }), 5);
    return direct;
  }
}
