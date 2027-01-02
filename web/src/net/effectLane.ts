/**
 * What plays next, one change at a time, and the newest choice wins.
 *
 * The lamp the app is connected to shares one effect with its mesh at a time: every lamp fetches
 * it, then all switch together (docs/design/mesh-m6.md). A second one meanwhile is refused
 * (MESH_SEND_BUSY), and a small change passed on meanwhile (a stored look, a loop) is overtaken by
 * the effect still on its way. So while one change is on its way, the newest choice for each deck
 * waits here; what is replaced before it was sent never goes out. What plays stays on until then.
 * A lamp that is out of reach holds the others up for {@link FETCH_MS} only, and a newer effect
 * doesn't wait for the report that it is missing.
 *
 * A choice doesn't wait for long ({@link WAIT_MS}), and not past the connection: then it is dropped
 * and its caller is told. Nothing starts playing minutes after the tap.
 */

import type { MeshResultInfo } from "./mesh";

/** How long the lamps that answer wait for one that doesn't, before they switch without it. One
 * that is only slow keeps fetching and switches when it has it. Measured on three lamps: an
 * effect is fetched by all within 0.6 s (3 KB, docs/design/mesh-m6.md). */
export const FETCH_MS = 1500;
/** The same where the app doesn't say (the firmware's own limit). */
export const FETCH_LONGEST_MS = 12_000;
/** After the fetch the lamps have 3 s to say they took it (the firmware's limit). The report is
 * waited for a little longer than that. */
export const REPORT_MS = 4000;
/** How long a choice waits for its turn: one whole share, and a few more tries. */
export const WAIT_MS = 20_000;
/** The lamps switch this long after they all said they have it (0.25 s, and a frame). */
export const SWITCH_MS = 300;
/** Refused as busy (another phone's change, say): again after this. */
export const AGAIN_MS = 500;
/** No result by now: maybe no other lamp is there to answer. */
export const ALONE_MS = 3000;

/** A newer choice took its place. */
export class EffectReplaced extends Error {
  constructor() {
    super("a newer choice took its place");
    this.name = "EffectReplaced";
  }
}

/** It waited too long for its turn and was dropped: it won't play. */
export class EffectNotPlayed extends Error {
  constructor() {
    super("It didn't play: the lamps were still busy with the change before. Try again.");
    this.name = "EffectNotPlayed";
  }
}

/** The user chose what plays on a deck: taken at the tap, so a choice that takes longer to
 * prepare never overtakes a newer one. */
export interface EffectChoice {
  /** False once something else was chosen for the deck, or the connection ended. */
  readonly current: boolean;
  /** When it was made (the lane's clock). */
  readonly at: number;
}

/** How a change is getting on, for the control that started it. */
export interface EffectProgress {
  deck: 0 | 1;
  effectId: string;
  choice: EffectChoice;
  /** "waiting": its turn comes after the change before it; "starting": on its way to the lamps;
   * "sent": the lamps have it; "failed": it won't play; "replaced": something else will. */
  phase: "waiting" | "starting" | "sent" | "failed" | "replaced";
  /** Lamps it goes to, the connected one included; 1 = that one alone. */
  lamps: number;
  /** "sent": how many said they took it (absent: no report came), and the mesh nodes that
   * didn't (`answered`: it said it can't). */
  took?: number;
  missed?: { node: number; answered: boolean }[];
}

/** Whether `e` only says that the user has chosen something else meanwhile. */
export const isReplaced = (e: unknown): boolean => e instanceof EffectReplaced;

/** Something else that must not run at the same time (effects/devicePerf.ts: a measurement). */
export interface Gate {
  /** Settles when it is free; null: it is now. */
  busy(): Promise<unknown> | null;
  run<R>(fn: () => Promise<R>): Promise<R>;
}

export interface LaneHost {
  now(): number;
  schedule(fn: () => void, ms: number): void;
  /** The gateway refused it because it is still sharing another effect. */
  isBusy(e: unknown): boolean;
  /** No other lamp takes part in the connection's mesh session now. */
  alone(): Promise<boolean>;
}

/** One change. */
export interface LaneJob<T> {
  /** What it changes: the decks it replaces a choice for, and is replaced by one. */
  decks: readonly (0 | 1)[];
  choice?: EffectChoice;
  /** An effect whose progress is shown, and the mesh nodes it goes to besides this lamp. */
  show?: { effectId: string; nodes: () => number[] };
  /** `shared(op)`: it goes to the mesh as `op`, whose report says who took it (0: after all only
   * to this lamp; null: to the mesh, but no report will come). */
  send(shared: (op: number | null) => void): Promise<T>;
  /** How long the lamps were given to fetch it ({@link FETCH_MS}); absent: {@link FETCH_LONGEST_MS}.
   * After it the gateway takes the next effect, which needn't wait for the report on this one. */
  fetchMs?: number;
  /** One packet, not a program the lamps fetch: the next needn't wait for its report, and its
   * reply resolves {@link EffectLane.run}. */
  small?: boolean;
  /** Its caller only needs the connected lamp to have it (a measurement on that one). */
  early?: boolean;
  gate?: Gate | undefined;
}

interface Choice extends EffectChoice {
  decks: readonly (0 | 1)[];
}

interface Entry {
  job: LaneJob<unknown>;
  choice: Choice;
  at: number;
  sent: boolean;
  over: boolean;
  /** Refused as busy: not again before this. */
  notBefore: number;
  /** On its way: the lamps that answer have switched by then, whoever is missing. */
  switchedBy: number;
  op: number | null;
  report: MeshResultInfo | null;
  reported: ((r: Report) => void) | null;
  resolve(v: unknown): void;
  reject(e: unknown): void;
}

type Report = MeshResultInfo | "alone" | null;

export class EffectLane {
  private waiting: Entry[] = [];
  private current: Entry | null = null;
  /** Waiting for the report on their op. */
  private readonly out = new Set<Entry>();
  private readonly ops: number[] = [];
  /** An effect's lamps switch at this time: a change passed on before it would be overtaken. */
  private switchAt = -Infinity;
  private life = 0;
  private readonly gen = [0, 0];
  private readonly subs = new Set<(p: EffectProgress) => void>();

  constructor(private readonly host: LaneHost) {}

  /** The user chose something for these decks: what still waits for them won't be sent. */
  choose(...decks: (0 | 1)[]): EffectChoice {
    for (const d of decks) this.gen[d]!++;
    for (const e of this.unsent()) if (!e.choice.current) this.drop(e, new EffectReplaced(), "replaced");
    return this.ticket(decks);
  }

  /** Something the app does by itself on `deck`: a choice replaces it, it replaces none. */
  background(deck: 0 | 1): EffectChoice {
    return this.ticket([deck]);
  }

  private ticket(decks: readonly (0 | 1)[]): Choice {
    const { life } = this;
    const gen = decks.map((d) => this.gen[d]!);
    const now = (): boolean => life === this.life && decks.every((d, i) => this.gen[d] === gen[i]);
    return { decks, at: this.host.now(), get current() { return now(); } };
  }

  private unsent(): Entry[] {
    return [...(this.current ? [this.current] : []), ...this.waiting].filter((e) => !e.sent);
  }

  /** Make a change when its turn comes (at once if nothing is on its way). Rejects with
   * {@link EffectReplaced} or {@link EffectNotPlayed} if it never went out. */
  run<T>(job: LaneJob<T>): Promise<T> {
    const choice = (job.choice ?? this.choose(...job.decks)) as Choice;
    if (!choice.current) return Promise.reject(new EffectReplaced());
    return new Promise<T>((resolve, reject) => {
      const e: Entry = {
        job: job as LaneJob<unknown>, choice, at: this.host.now(), sent: false, over: false, notBefore: -Infinity, switchedBy: Infinity, op: 0, report: null, reported: null,
        resolve: resolve as (v: unknown) => void, reject,
      };
      this.waiting.push(e);
      this.pump();
      if (e.sent || e.over) return;
      if (this.waiting.includes(e)) this.tell(e, "waiting");
      const { life } = this;
      this.host.schedule(() => {
        if (life === this.life && !e.sent) this.drop(e, new EffectNotPlayed(), "failed");
      }, WAIT_MS);
    });
  }

  /** The connection ended: nothing that waited is sent on the next one. */
  reset(why: unknown): void {
    const all = [...(this.current ? [this.current] : []), ...this.waiting, ...this.out];
    this.life++;
    this.waiting = [];
    this.current = null;
    this.out.clear();
    this.switchAt = -Infinity;
    for (const e of all) this.drop(e, why, "failed");
  }

  /** A report from the gateway. */
  onResult(r: MeshResultInfo): void {
    for (const e of this.out) {
      if ((r.opId ?? 0) >>> 0 !== e.op) continue;
      e.report = r;
      e.reported?.(r);
    }
  }

  /** Whether `r` is about an effect whose progress somebody shows. */
  shows(r: MeshResultInfo): boolean {
    return this.subs.size > 0 && this.ops.includes((r.opId ?? 0) >>> 0);
  }

  onProgress(fn: (p: EffectProgress) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  private tell(e: Entry, phase: EffectProgress["phase"], more: Partial<EffectProgress> = {}): void {
    const s = e.job.show;
    if (!s) return;
    const lamps = s.nodes().length + 1;
    for (const fn of [...this.subs]) fn({ deck: e.job.decks[0] ?? 0, effectId: s.effectId, choice: e.choice, phase, lamps, ...more });
  }

  private drop(e: Entry, why: unknown, phase: "failed" | "replaced"): void {
    if (e.over) return;
    e.over = true;
    this.waiting = this.waiting.filter((x) => x !== e);
    this.tell(e, phase);
    e.reject(why);
  }

  /** A phone that slept runs its timers late: what waited through that isn't sent either. */
  private tooOld(e: Entry): boolean {
    return this.host.now() - e.at >= WAIT_MS;
  }

  /** The newer choice that takes `e`'s place on its deck, if `e` needn't be waited for any more.
   * Only an effect: a lamp still fetching `e` drops it for that, but not for a small change. */
  private overtaker(e: Entry): Entry | undefined {
    if (e.choice.current || this.host.now() < e.switchedBy) return undefined;
    return this.waiting.find((x) => x.job.show && !x.job.small && e.job.decks.every((d) => x.job.decks.includes(d)));
  }

  private pump(): void {
    if (this.current) {
      const e = this.current;
      const newer = this.overtaker(e);
      if (!newer) return;
      // Nobody asks any more who took `e`.
      this.current = null;
      this.out.delete(e);
      this.drop(e, new EffectReplaced(), "replaced");
      e.reported?.(null);
      this.waiting = [newer, ...this.waiting.filter((x) => x !== newer)];
    }
    const now = this.host.now();
    const { life } = this;
    for (const e of [...this.waiting]) {
      if (this.tooOld(e)) {
        this.drop(e, new EffectNotPlayed(), "failed");
        continue;
      }
      const again = (): void => {
        if (life === this.life) this.pump();
      };
      // The next effect replaces one about to start; anything else would be overtaken by it.
      const from = Math.max(e.notBefore, e.job.show && !e.job.small ? -Infinity : this.switchAt);
      const gate = e.job.gate?.busy();
      if (gate) {
        // Whoever holds it may be waiting for a turn here: let others pass.
        void gate.then(again, again);
        continue;
      }
      if (now < from) {
        this.host.schedule(again, from - now);
        return;
      }
      this.waiting = this.waiting.filter((x) => x !== e);
      this.current = e;
      void this.go(e, life);
      return;
    }
  }

  private async go(e: Entry, life: number): Promise<void> {
    const { job } = e;
    const send = (): Promise<unknown> => {
      if (e.over) return Promise.resolve();
      if (this.tooOld(e)) return Promise.reject(new EffectNotPlayed());
      e.sent = true;
      this.tell(e, "starting");
      return job.send((op) => this.shared(e, op));
    };
    try {
      const reply = await (job.gate ? job.gate.run(send) : send());
      if (life !== this.life || e.over) return;
      if (job.small || job.early) e.resolve(reply);
      if (job.small) this.next(e);
      if (e.op && job.fetchMs !== undefined) {
        const ms = job.fetchMs + SWITCH_MS;
        e.switchedBy = this.host.now() + ms;
        this.host.schedule(() => life === this.life && this.current === e && this.pump(), ms);
      }
      const r = e.op === null ? null : e.op ? await this.answer(e, life) : "alone";
      if (life !== this.life || e.over) return;
      const more: Partial<EffectProgress> = {};
      if (r === "alone") Object.assign(more, { lamps: 1, took: 1, missed: [] });
      else if (r) {
        const took = (r.members ?? []).filter((m) => ok(m.status)).map((m) => m.node);
        const others = new Set([...(job.show?.nodes() ?? []), ...(r.members ?? []).map((m) => m.node)]);
        const answered = new Set((r.members ?? []).filter((m) => m.status !== 1 && m.status !== "MESH_MEMBER_MISSING").map((m) => m.node));
        const here = !r.gatewayStatus;
        Object.assign(more, { lamps: others.size + 1, took: took.length + (here ? 1 : 0), missed: [...others].filter((n) => !took.includes(n)).map((node) => ({ node, answered: answered.has(node) })) });
        if (!job.small) this.switchAt = this.host.now() + SWITCH_MS;
      }
      this.next(e);
      // (What follows it, its values, waits until it runs: they would change what still plays.)
      if (r && r !== "alone" && !job.small) this.host.schedule(() => life === this.life && this.end(e, reply, more), SWITCH_MS);
      else this.end(e, reply, more);
    } catch (err) {
      if (life !== this.life || e.over) return;
      if (!job.show || !this.host.isBusy(err)) this.drop(e, err, "failed");
      else if (!e.choice.current) this.drop(e, new EffectReplaced(), "replaced");
      else if (this.host.now() - e.at + AGAIN_MS >= WAIT_MS) this.drop(e, new EffectNotPlayed(), "failed");
      else {
        e.sent = false;
        e.notBefore = this.host.now() + AGAIN_MS;
        this.waiting.unshift(e);
        this.tell(e, "waiting");
      }
    } finally {
      this.out.delete(e);
      if (life === this.life) this.next(e);
    }
  }

  private end(e: Entry, reply: unknown, more: Partial<EffectProgress>): void {
    if (e.over) return;
    e.over = true;
    this.tell(e, "sent", more);
    e.resolve(reply);
  }

  private next(e: Entry): void {
    if (this.current !== e) return;
    this.current = null;
    this.pump();
  }

  /** `e` goes out as mesh op `op`. */
  private shared(e: Entry, op: number | null): void {
    if (e.over) return;
    e.op = op && op >>> 0;
    e.report = null;
    if (!op) {
      this.out.delete(e);
      return;
    }
    this.out.add(e);
    this.ops.push(op >>> 0);
    if (this.ops.length > 8) this.ops.shift();
  }

  /** The lamps' answers to what `e` shared; null: none came. */
  private answer(e: Entry, life: number): Promise<Report> {
    if (e.report) return Promise.resolve(e.report);
    return new Promise((resolve) => {
      e.reported = resolve;
      const waits = (): boolean => life === this.life && this.out.has(e) && !e.report;
      this.host.schedule(() => {
        if (waits()) void this.host.alone().then((alone) => alone && waits() && resolve("alone"), () => undefined);
      }, ALONE_MS);
      this.host.schedule(() => waits() && resolve(null), (e.job.fetchMs ?? FETCH_LONGEST_MS) + REPORT_MS);
    });
  }
}

const ok = (s: string | number | undefined): boolean => s === undefined || s === 0 || s === "MESH_MEMBER_OK";
