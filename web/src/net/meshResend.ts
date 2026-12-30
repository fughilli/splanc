/**
 * A lamp that is busy with its storage (net/savedLooks.ts removeLooks) may miss a change sent
 * to its mesh. While looks are being removed and for a while after ({@link looksCleanUp}), a
 * let-go value or a one-off change some lamps didn't confirm is sent again, to those lamps
 * only: at once when the gateway reports them missing (it waits {@link MESH_REPLY_MS} for the
 * answers, so a silent lamp gets it about every 2 s), at most {@link RESEND_TRIES} times.
 *
 * Only changes that say what the value should be ({@link RESENDABLE}): a lamp may have made the
 * change and only its answer got lost, so nothing that acts twice. What a newer change has set
 * since is left out. The gateway's report is held back until the last try is answered, so the
 * app only says a lamp missed something when it still has.
 */

import type { ClientMessage } from "@ledmapper/protocol";
import { MESH_TARGET_NODES_MAX, isMeshReceipt, meshResultCode, type MeshResultInfo } from "./mesh";

/** How often a change is sent again. */
export const RESEND_TRIES = 3;
/** How long the gateway waits for the lamps' answers (MeshSend.timeout_ms unset). */
export const MESH_REPLY_MS = 2000;
/** Still on for this long after the last removal. */
export const RESEND_AFTER_MS = 10_000;
/** Changes the gateway collects answers for at once (splanc_mesh::gateway::OPS): one more, and
 * it reports the oldest early. */
const GATEWAY_OPS = 4;
/** Clocks and timers may be off by this much. */
const SLACK_MS = 100;
/** No report on a repeat this long after its deadline: there won't be one. */
const NO_REPORT_MS = 3000;

/** The changes that may be sent twice: each sets something to a given value. */
const RESENDABLE: ReadonlySet<string> = new Set(["set_uniforms", "set_effect", "load_stored_effect", "set_brightness", "set_crossfade"]);

/** Whether looks are being removed, or were a moment ago; for every connection of this app. */
export class ResendWindow {
  private open = 0;
  private until = -Infinity;
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A removal begins; call the result when it is over. */
  begin(): () => void {
    this.open++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.open--;
      this.until = this.now() + RESEND_AFTER_MS;
    };
  }

  get active(): boolean {
    return this.open > 0 || this.now() < this.until;
  }
}
export const looksCleanUp = new ResendWindow();

/** Whom a change went to: every member, or these nodes (none: the connected lamp alone). */
export type MeshTo = "all" | readonly number[];

type Fields = { type: string; deck?: number; hold?: boolean; values?: { slot?: number }[] };
const fields = (m: ClientMessage): Fields => m as unknown as Fields;
const slotKey = (deck: number | undefined, slot: number | undefined): string => `u:${deck ?? 0}:${slot ?? 0}`;

/** What a change sets: a control each, "u:<deck>" for all of a deck's sliders, "*" for all. */
function settings(msg: ClientMessage): string[] {
  const m = fields(msg);
  if (m.hold) return []; // changes nothing yet
  switch (m.type) {
    case "set_uniforms":
      return (m.values ?? []).map((v) => slotKey(m.deck, v.slot));
    case "set_effect":
    case "load_stored_effect":
    case "submit_effect": // the sliders of another effect mean something else
      return [`e:${m.deck ?? 0}`, `u:${m.deck ?? 0}`];
    case "blend_keypoints":
      return [`u:${m.deck ?? 0}`];
    case "set_brightness":
      return ["b"];
    case "set_crossfade":
      return ["x"];
    case "loop_control":
    case "cue_scene":
    case "submit_module":
      return ["*"];
    default:
      return [];
  }
}

/** The report on one change, until every lamp it is sent to again has answered. */
interface Report {
  result: MeshResultInfo;
  open: number;
}
interface Op {
  msg: ClientMessage;
  /** Its place in the order of all changes. */
  n: number;
  at: number;
  tries: number;
  /** Set on a repeat. */
  repeat?: { report: Report; nodes: number[] };
}

export interface MeshResendHost {
  now(): number;
  schedule(fn: () => void, ms: number): void;
  /** Send `msg` to these lamps only, for now (not at its old time), asking for their answers.
   * Its op id, or null when it couldn't be sent. */
  repeat(msg: ClientMessage, nodes: number[]): number | null;
  /** Hand a report to whoever shows it. */
  report(r: MeshResultInfo): void;
}

const missing = (s: string | number | undefined): boolean => s === "MESH_MEMBER_MISSING" || s === 1;

export class MeshResend {
  private n = 0;
  /** Per control, the newest change that reached each node ("all": every one). */
  private readonly newest = new Map<string, Map<number | "all", number>>();
  private readonly ops = new Map<number, Op>();
  /** Every change the gateway collects answers for, and until when at most. */
  private readonly collecting = new Map<number, number>();

  constructor(
    private readonly host: MeshResendHost,
    private readonly window: { readonly active: boolean } = looksCleanUp,
  ) {}

  /** `msg` went out to `to`. */
  sent(msg: ClientMessage, to: MeshTo): void {
    this.n++;
    for (const k of settings(msg)) {
      let by = this.newest.get(k);
      if (!by) this.newest.set(k, (by = new Map()));
      for (const node of to === "all" ? (["all"] as const) : to) by.set(node, this.n);
    }
  }

  /** The change just noted with {@link sent} asked for the lamps' answers, as `opId`. */
  awaits(opId: number, msg: ClientMessage): void {
    this.collect(opId, MESH_REPLY_MS);
    if (RESENDABLE.has(fields(msg).type)) this.ops.set(opId, { msg, n: this.n, at: this.host.now(), tries: 0 });
  }

  /** The gateway collects answers for `opId`, at most this long. */
  collect(opId: number, timeoutMs: number): void {
    const now = this.host.now();
    for (const [id, until] of this.collecting) {
      if (now <= until) continue;
      this.collecting.delete(id);
      if (!this.ops.get(id)?.repeat) this.ops.delete(id);
    }
    this.collecting.set(opId, now + timeoutMs + NO_REPORT_MS);
  }

  /** The connection changed, or whole-mesh control was switched off: forget everything. */
  reset(): void {
    this.newest.clear();
    this.ops.clear();
    this.collecting.clear();
  }

  /** A report from the gateway. True: it is dealt with here, don't pass it on. */
  onResult(r: MeshResultInfo): boolean {
    const id = (r.opId ?? 0) >>> 0;
    const op = this.ops.get(id);
    const code = meshResultCode(r);
    if (op?.repeat && isMeshReceipt(r)) return true;
    this.collecting.delete(id);
    if (!op) return false;
    this.ops.delete(id);
    if (!op.repeat) {
      if (code !== null || !this.window.active) return false;
      const silent = this.silent(r);
      if (silent.length === 0 || this.away(op)) return false;
      const report: Report = { result: { ...r, members: [...(r.members ?? [])] }, open: 1 };
      this.again(op, silent, report);
      this.close(report);
      return true;
    }
    const { report, nodes } = op.repeat;
    if (code === "MESH_SEND_BUSY") {
      // Its queue was full for a moment: that try is used up, the next one keeps the pace.
      this.host.schedule(() => {
        if (this.ops.get(id) !== op) return; // the connection changed
        this.ops.delete(id);
        this.again(op, nodes, report);
        this.close(report);
      }, MESH_REPLY_MS);
      this.ops.set(id, op);
      return true;
    }
    if (code === null) {
      const got = new Map((r.members ?? []).map((m) => [m.node, m]));
      report.result.members = report.result.members!.map((m) => got.get(m.node) ?? m);
      // (A lamp the gateway no longer names has left.)
      if (!this.away(op)) this.again(op, this.silent(r), report);
    }
    this.close(report);
    return true;
  }

  private silent(r: MeshResultInfo): number[] {
    return (r.members ?? []).filter((m) => missing(m.status)).map((m) => m.node);
  }

  /** The gateway didn't wait for the answers, and not for lack of room: it counts the silent
   * lamps as gone (switched off, restarting). */
  private away(op: Op): boolean {
    return this.host.now() - op.at < MESH_REPLY_MS - SLACK_MS && this.collecting.size < GATEWAY_OPS;
  }

  /** Whether a change after `n` that reached `node` set one of `keys`. */
  private newer(keys: string[], node: number, n: number): boolean {
    return keys.some((k) => {
      const by = this.newest.get(k);
      return !!by && Math.max(by.get("all") ?? 0, by.get(node) ?? 0) > n;
    });
  }

  /** What of `op` is still the newest for `node`: null = nothing; "stale" = its effect is, but
   * loading it again would undo a slider moved since. */
  private left(op: Op, node: number): ClientMessage | null | "stale" {
    const m = fields(op.msg);
    if (m.type === "set_uniforms") {
      const values = (m.values ?? []).filter((v) => !this.newer([slotKey(m.deck, v.slot), `u:${m.deck ?? 0}`, "*"], node, op.n));
      return values.length > 0 ? ({ ...m, values } as unknown as ClientMessage) : null;
    }
    if (this.newer([settings(op.msg)[0]!, "*"], node, op.n)) return null;
    if (m.type === "load_stored_effect") {
      const sliders = [...this.newest.keys()].filter((k) => k.startsWith(`u:${m.deck ?? 0}`));
      if (this.newer(sliders, node, op.n)) return "stale";
    }
    return op.msg;
  }

  private again(op: Op, nodes: number[], report: Report): void {
    const groups = new Map<string, { msg: ClientMessage; nodes: number[] }>();
    for (const node of nodes) {
      const msg = this.left(op, node);
      if (msg === null) {
        // The newer change reports on this lamp.
        report.result.members = report.result.members!.filter((m) => m.node !== node);
        continue;
      }
      if (msg === "stale" || op.tries >= RESEND_TRIES) continue;
      const key = JSON.stringify(fields(msg).values?.map((v) => v.slot ?? 0) ?? null);
      const g = groups.get(key);
      if (g) g.nodes.push(node);
      else groups.set(key, { msg, nodes: [node] });
    }
    for (const g of groups.values()) {
      for (let i = 0; i < g.nodes.length; i += MESH_TARGET_NODES_MAX) {
        const to = g.nodes.slice(i, i + MESH_TARGET_NODES_MAX);
        const id = this.host.repeat(g.msg, to);
        if (id === null) continue;
        const next: Op = { msg: g.msg, n: op.n, at: this.host.now(), tries: op.tries + 1, repeat: { report, nodes: to } };
        report.open++;
        this.ops.set(id, next);
        this.collect(id, MESH_REPLY_MS);
        this.host.schedule(() => {
          if (this.ops.get(id) !== next) return;
          this.ops.delete(id);
          this.close(report);
        }, MESH_REPLY_MS + NO_REPORT_MS);
      }
    }
  }

  private close(report: Report): void {
    if (--report.open > 0) return;
    const r = report.result;
    r.complete = !this.silent(r).length;
    this.host.report(r);
  }
}
