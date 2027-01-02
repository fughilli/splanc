/**
 * A lamp that is busy for a moment (with its storage, say) may miss a change sent to its mesh.
 * A let-go value or a one-off change some lamps didn't confirm is sent again, to those lamps
 * only, about every 2 s (the gateway waits {@link MESH_REPLY_MS} for the answers), at most
 * {@link RESEND_TRIES} times and not longer than {@link RESEND_FOR_MS} after the change.
 *
 * Only changes that say what the value should be ({@link RESENDABLE}): a lamp may have made the
 * change and only its answer got lost, so nothing that acts twice.
 *
 * The last choice wins, whoever made it. What this app has set since is left out. For everyone
 * else's changes the connected lamp is asked what it has now before each repeat (it is in the
 * mesh, so it took them too): another value there than the one sent, another effect, a scene or
 * a loop, and the repeat is dropped. Not seen are changes the connected lamp doesn't get: one
 * made for some other lamps only, or one it missed itself.
 *
 * A change the gateway refused as busy (MESH_SEND_BUSY: its queue was full for a moment) and
 * nobody waits for went nowhere: it goes again sooner ({@link BUSY_RETRY_MS}), to all it was
 * for, with what no newer change has set since. Still refused after {@link BUSY_GIVE_UP_MS},
 * the lamp's Events say so.
 *
 * The gateway's report is held back until the last try is answered, so the app only says a lamp
 * missed something when it still has.
 */

import type { ClientMessage } from "@ledmapper/protocol";
import { MESH_TARGET_NODES_MAX, isMeshReceipt, meshResultCode, type MeshResultInfo, type MeshStateInfo } from "./mesh";
import type { UniformValueFlat } from "./proto";
import { chunkUniformValues } from "./uniformWire";

/** How often a change is sent again. */
export const RESEND_TRIES = 3;
/** No repeat later than this after the change (the third is due after 6 s). */
export const RESEND_FOR_MS = 6500;
/** How long the gateway waits for the lamps' answers (MeshSend.timeout_ms unset). */
export const MESH_REPLY_MS = 2000;
/** Changes the gateway collects answers for at once (splanc_mesh::gateway::OPS): one more, and
 * it reports the oldest early. */
const GATEWAY_OPS = 4;
/** Clocks and timers may be off by this much. */
const SLACK_MS = 100;
/** After this long the connected lamp has made a change too (it may be scheduled a little
 * ahead, or wait behind the lamp's own work): only then does its value say anything. */
const SETTLED_MS = MESH_REPLY_MS - SLACK_MS;
/** The connected lamp couldn't be asked (another question is open): once more after this. */
const ASK_AGAIN_MS = 300;
/** No report on a repeat this long after its deadline: there won't be one. */
const NO_REPORT_MS = 3000;

/** The waits before a change refused as busy goes again (the last one repeats). */
export const BUSY_RETRY_MS = [200, 400, 800, 1000];
/** Refused for this long, it is given up. */
export const BUSY_GIVE_UP_MS = 5000;
/** Unawaited changes remembered for that (a refusal comes at once). */
const UNAWAITED_KEEP = 32;
/** In {@link MeshResend.newest}: a change for the connected lamp alone. No node has this id. */
const HERE = -1;

/** The changes that may be sent twice: each sets something to a given value. */
const RESENDABLE: ReadonlySet<string> = new Set(["set_uniforms", "set_effect", "load_stored_effect", "set_brightness", "set_crossfade"]);

/** Whom a change went to: every member, or these nodes (none: the connected lamp alone). */
export type MeshTo = "all" | readonly number[];

type Fields = { type: string; deck?: number; hold?: boolean; values?: UniformValueFlat[]; effectId?: string; brightness?: number; position?: number; durationMs?: number; applyAtMs?: number };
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

/** What the connected lamp should have for a control, by this app's own changes. */
interface Expected {
  value: string | number[];
  /** Asked after this, the lamp has it. */
  from: number;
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
  /** When the change was made, and when it was last sent. */
  first: number;
  at: number;
  tries: number;
  /** Set on a repeat. */
  repeat?: { report: Report; nodes: number[] };
}

/** A change nobody waits for, until its refusal can't come any more. */
interface Unawaited {
  msg: ClientMessage;
  to: MeshTo;
  n: number;
  /** When it was first sent, and how often it went again. */
  first: number;
  tries: number;
}

export interface MeshResendHost {
  now(): number;
  schedule(fn: () => void, ms: number): void;
  /** Ask the connected lamp what it has now for what `msg` sets; the answer comes in through
   * {@link MeshResend.saw} first. Rejects when it can't be asked. */
  ask(msg: ClientMessage): Promise<void>;
  /** Send `msg` to these lamps only, for now (not at its old time), asking for their answers.
   * Its op id, or null when it couldn't be sent. */
  repeat(msg: ClientMessage, nodes: number[]): number | null;
  /** Send `msg` as a new change to those it was for. Its op id, or null when it couldn't be. */
  again(msg: ClientMessage, to: MeshTo): number | null;
  /** A change didn't get through, and this won't try again. */
  lost(why: string): void;
  /** Hand a report to whoever shows it. */
  report(r: MeshResultInfo): void;
}

const missing = (s: string | number | undefined): boolean => s === "MESH_MEMBER_MISSING" || s === 1;
const effectName = (id: string | undefined): string => (!id || id === "off" ? "" : id);

function same(a: string | number[], b: string | number[], tolerance: number): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.every((x, i) => Math.abs(x - (b[i] ?? 0)) <= tolerance * Math.max(1, Math.abs(x)));
}

export class MeshResend {
  private n = 0;
  /** Per control, the newest change that reached each node ("all": every one). */
  private readonly newest = new Map<string, Map<number | "all", number>>();
  private readonly expected = new Map<string, Expected>();
  /** When the last request with this reply type went out. */
  private readonly asked = new Map<string, number | null>();
  private readonly ops = new Map<number, Op>();
  private readonly alone = new Map<number, Unawaited>();
  /** Every change the gateway collects answers for, and until when at most. */
  private readonly collecting = new Map<number, number>();
  /** Counts the connections. */
  private life = 0;
  private scene: string | null = null;
  private newerLook: string | null = null;

  constructor(private readonly host: MeshResendHost) {}

  /** `msg` went out to `to`; `here`: the connected lamp makes the change too (an effect program
   * takes it `durationMs` at most to get and load). */
  sent(msg: ClientMessage, to: MeshTo, here = true): void {
    this.n++;
    const keys = settings(msg);
    for (const k of keys) this.mark(k, to);
    if (!here) return;
    const m = fields(msg);
    const from = this.host.now() + SETTLED_MS + (m.durationMs ?? 0);
    for (const k of keys) if (k === "*" || /^u:\d+$/.test(k)) this.forget(k);
    if (m.hold) return;
    if (m.type === "set_uniforms") {
      for (const v of chunkUniformValues(m.values ?? [])) this.expected.set(slotKey(m.deck, v.slot), { value: v.value, from });
    } else if (keys[0]?.startsWith("e:")) this.expected.set(keys[0], { value: effectName(m.effectId), from });
    else if (m.type === "set_brightness") this.expected.set("b", { value: [m.brightness ?? 0], from });
    else if (m.type === "set_crossfade") this.expected.set("x", { value: [m.position ?? 0], from });
  }

  /** A request answered by `reply` went out; `other`: its answer isn't about what is running. */
  asks(reply: string, other = false): void {
    this.asked.set(reply, other ? null : this.host.now());
  }

  /** The change just noted with {@link sent} asked for the lamps' answers, as `opId`. */
  awaits(opId: number, msg: ClientMessage): void {
    this.collect(opId, MESH_REPLY_MS);
    const now = this.host.now();
    if (RESENDABLE.has(fields(msg).type)) this.ops.set(opId, { msg, n: this.n, first: now, at: now, tries: 0 });
  }

  /** The change just noted with {@link sent} went out as `opId`, and nobody waits for it. */
  unawaited(opId: number, msg: ClientMessage, to: MeshTo): void {
    if (!RESENDABLE.has(fields(msg).type)) return;
    this.alone.set(opId, { msg, to, n: this.n, first: this.host.now(), tries: 0 });
    if (this.alone.size > UNAWAITED_KEEP) this.alone.delete(this.alone.keys().next().value!);
  }

  /** The gateway refused `opId` as busy. True: it is dealt with here. */
  busy(opId: number, why: string): boolean {
    const c = this.alone.get(opId);
    if (!c) return false;
    this.alone.delete(opId);
    // A scheduled change's moment has passed.
    if (fields(c.msg).applyAtMs !== undefined || this.host.now() - c.first >= BUSY_GIVE_UP_MS) {
      this.host.lost(why);
      return true;
    }
    const life = this.life;
    this.host.schedule(() => {
      if (this.life !== life) return; // a new connection starts from what the lamp has
      const { msg, undoes } = this.unset(c);
      if (undoes) this.host.lost(why);
      const id = msg && this.host.again(msg, c.to);
      const next = id ? this.alone.get(id) : undefined;
      if (next) Object.assign(next, { first: c.first, tries: c.tries + 1 });
    }, BUSY_RETRY_MS[Math.min(c.tries, BUSY_RETRY_MS.length - 1)]!);
    return true;
  }

  /** What of a refused change nothing newer has set since. `undoes`: some of it was set again
   * for other lamps only, and sending the old value would undo that on the connected one. */
  private unset(c: Unawaited): { msg: ClientMessage | null; undoes: boolean } {
    let undoes = false;
    const free = (keys: string[]): boolean => {
      const since = keys.flatMap((k) => [...(this.newest.get(k) ?? [])].filter(([, n]) => n > c.n).map(([node]) => node));
      if (since.length === 0) return true;
      const { to } = c;
      if (!since.includes("all") && (to === "all" || !to.every((node) => since.includes(node)))) undoes = true;
      return false;
    };
    const m = fields(c.msg);
    if (m.type !== "set_uniforms") return { msg: free([...settings(c.msg), "*"]) ? c.msg : null, undoes };
    const values = (m.values ?? []).filter((v) => free([...chunkUniformValues([v]).map((x) => slotKey(m.deck, x.slot)), `u:${m.deck ?? 0}`, "*"]));
    return { msg: values.length > 0 ? ({ ...m, values } as unknown as ClientMessage) : null, undoes };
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
    this.life++;
    this.newest.clear();
    // (The effects stay: a slider moved right after a reconnect belongs to the one known then.)
    for (const k of this.expected.keys()) if (!k.startsWith("e:")) this.expected.delete(k);
    this.asked.clear();
    this.ops.clear();
    this.alone.clear();
    this.collecting.clear();
    this.scene = null;
    this.newerLook = null;
  }

  /** Every message from the connected lamp: does it have something this app didn't set? */
  saw(msg: { type: string }): void {
    const m = msg as { type: string } & Record<string, unknown>;
    switch (m.type) {
      case "effect_uniforms": {
        const deck = (m.deck as number | undefined) ?? 0;
        const effect = effectName(m.effectId as string | undefined);
        this.has("effect_uniforms", `e:${deck}`, effect, 0, true);
        for (const v of chunkUniformValues((m.current as UniformValueFlat[] | undefined) ?? [])) {
          this.has("effect_uniforms", slotKey(deck, v.slot), v.value, 1e-3);
        }
        return;
      }
      case "fx_debug": {
        const s = m.state as { brightness?: number; crossfade?: number; decks?: { deck?: number }[] } | undefined;
        if (!s) return;
        this.has("fx_debug", "b", [(s.brightness ?? 0) / 255], 1 / 200);
        if (s.decks?.some((d) => d.deck === 1)) this.has("fx_debug", "x", [s.crossfade ?? 0], 1e-3);
        return;
      }
      case "welcome":
        if (typeof m.brightness === "number") this.has("welcome", "b", [m.brightness], 1e-3);
        if (typeof m.crossfade === "number") this.has("welcome", "x", [m.crossfade], 1e-3);
        return;
      case "loop_state": // a loop started, went on, ended
        if (m.event && m.event !== "LOOP_EVENT_NONE") this.foreign("*");
        return;
      case "kiosk_status": // back to its own show
        if (m.event === 1 || m.event === "KIOSK_EVENT_REVERTED") this.foreign("*");
        return;
      case "scene_state": {
        const now = (m.current as string | undefined) ?? "";
        if (this.scene !== null && now !== this.scene) this.foreign("*");
        this.scene = now;
        return;
      }
      case "mesh": {
        const look = (m.state as MeshStateInfo & { newerLook?: { atS?: number; id?: unknown } } | undefined)?.newerLook;
        const id = look ? `${look.atS ?? 0} ${String(look.id)}` : null;
        if (id !== null && id !== this.newerLook) this.foreign("*");
        if (m.state) this.newerLook = id;
      }
    }
  }

  /** The lamp has `value` for control `key`, says its answer `reply`. */
  private has(reply: string, key: string, value: string | number[], tolerance: number, learn = false): void {
    const asked = this.asked.get(reply);
    if (asked === null) return;
    const mine = this.expected.get(key);
    if (mine && (asked ?? -Infinity) < mine.from) return; // it may not have made the change yet
    if (mine && !same(mine.value, value, tolerance)) {
      this.foreign(key);
      if (key.startsWith("e:")) this.foreign(`u${key.slice(1)}`);
    }
    if (mine || learn) this.expected.set(key, { value, from: -Infinity });
    if (key.startsWith("e:") && value === "") this.foreign(`u${key.slice(1)}`); // nothing runs: no sliders
  }

  /** Someone else changed it. */
  private foreign(key: string): void {
    this.n++;
    this.mark(key, "all");
    this.forget(key);
  }

  private mark(key: string, to: MeshTo): void {
    let by = this.newest.get(key);
    if (!by) this.newest.set(key, (by = new Map()));
    for (const node of to === "all" ? (["all"] as const) : to.length > 0 ? to : [HERE]) by.set(node, this.n);
  }

  /** The connected lamp's value for `key` (a deck's sliders, "*") isn't known any more. */
  private forget(key: string): void {
    for (const k of this.expected.keys()) if (key === "*" || k === key || k.startsWith(`${key}:`)) this.expected.delete(k);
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
      if (code !== null) return false;
      const silent = this.silent(r);
      if (silent.length === 0 || this.away(op)) return false;
      this.next(op, silent, { result: { ...r, members: [...(r.members ?? [])] }, open: 0 });
      return true;
    }
    const { report, nodes } = op.repeat;
    // Busy: its queue was full for a moment. That try is used up, the next one keeps the pace.
    let again = code === "MESH_SEND_BUSY" ? nodes : [];
    if (code === null) {
      const got = new Map((r.members ?? []).map((m) => [m.node, m]));
      report.result.members = report.result.members!.map((m) => got.get(m.node) ?? m);
      // (A lamp the gateway no longer names has left.)
      if (!this.away(op)) again = this.silent(r);
    }
    report.open--;
    this.next(op, again, report);
    return true;
  }

  private silent(r: MeshResultInfo): number[] {
    return (r.members ?? []).filter((m) => missing(m.status)).map((m) => m.node);
  }

  /** The gateway didn't wait for the answers, and not for lack of room: it counts the silent
   * lamps as gone (switched off, restarting). */
  private away(op: Op): boolean {
    return this.host.now() - op.at < SETTLED_MS && this.collecting.size < GATEWAY_OPS;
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
      const values = (m.values ?? []).filter((v) => !this.newer([...chunkUniformValues([v]).map((c) => slotKey(m.deck, c.slot)), `u:${m.deck ?? 0}`, "*"], node, op.n));
      return values.length > 0 ? ({ ...m, values } as unknown as ClientMessage) : null;
    }
    if (this.newer([settings(op.msg)[0]!, "*"], node, op.n)) return null;
    if (m.type === "load_stored_effect") {
      const sliders = [...this.newest.keys()].filter((k) => k.startsWith(`u:${m.deck ?? 0}`));
      if (this.newer(sliders, node, op.n)) return "stale";
    }
    return op.msg;
  }

  /** The next try for `nodes`, 2 s after the last one; then the report is one step further. */
  private next(op: Op, nodes: number[], report: Report): void {
    report.open++;
    const life = this.life;
    const over = (): void => {
      if (this.life === life) this.close(report);
    };
    if (nodes.length === 0 || op.tries >= RESEND_TRIES) {
      this.split(op, nodes, report);
      return over();
    }
    const ask = async (again: boolean): Promise<void> => {
      if (this.life !== life) return;
      if (this.split(op, nodes, report).length === 0) return over(); // nothing left to ask about
      try {
        await this.host.ask(op.msg);
      } catch {
        // Not known what the lamp has: rather not than over someone's newer choice.
        if (again) this.host.schedule(() => void ask(false), ASK_AGAIN_MS);
        else over();
        return;
      }
      if (this.life !== life) return;
      if (this.host.now() - op.first <= RESEND_FOR_MS) this.again(op, nodes, report);
      over();
    };
    const wait = op.at + SETTLED_MS - this.host.now();
    if (wait > 0) this.host.schedule(() => void ask(true), wait);
    else void ask(true);
  }

  /** `op` for `nodes`, by what is still the newest for each. A lamp with nothing left goes off
   * the report: a newer change speaks for it. */
  private split(op: Op, nodes: number[], report: Report): { msg: ClientMessage; nodes: number[] }[] {
    const groups = new Map<string, { msg: ClientMessage; nodes: number[] }>();
    for (const node of nodes) {
      const msg = this.left(op, node);
      if (msg === null) report.result.members = report.result.members!.filter((m) => m.node !== node);
      if (msg === null || msg === "stale") continue;
      const key = JSON.stringify(fields(msg).values?.map((v) => v.slot ?? 0) ?? null);
      const g = groups.get(key);
      if (g) g.nodes.push(node);
      else groups.set(key, { msg, nodes: [node] });
    }
    return [...groups.values()];
  }

  private again(op: Op, nodes: number[], report: Report): void {
    for (const g of this.split(op, nodes, report)) {
      for (let i = 0; i < g.nodes.length; i += MESH_TARGET_NODES_MAX) {
        const to = g.nodes.slice(i, i + MESH_TARGET_NODES_MAX);
        const id = this.host.repeat(g.msg, to);
        if (id === null) continue;
        const next: Op = { msg: g.msg, n: op.n, first: op.first, at: this.host.now(), tries: op.tries + 1, repeat: { report, nodes: to } };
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
