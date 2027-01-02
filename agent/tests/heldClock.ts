/**
 * A `performance.now()` that stands still, for tests in which the hub and its fake players
 * share this process. However long a busy machine takes to deliver a frame, the time before
 * and after it is the same, so a measured clock offset is exact and "the same instant" is
 * decided by the code under test alone. Timers fire in real time.
 *
 * For a change that takes time there are two ways on:
 *  - {@link run}: the clock goes on at the real pace.
 *  - {@link runByTimers}: the next timer fires, and moves the clock to its due time, once no
 *    WebSocket frame is under way. Time then passes only while everybody waits for it, so a
 *    frame sent ahead of its instant also arrives ahead of it. Only for a change whose work
 *    between timers is frames (no file or worker, which this doesn't see).
 */

import { mock } from "node:test";

import { WebSocket } from "ws";

class HeldTimer {
  constructor(
    readonly due: number,
    readonly fire: () => void,
  ) {}
  ref = () => this;
  unref = () => this;
  hasRef = () => true;
}

export class HeldClock {
  private readonly real = performance.now.bind(performance);
  private readonly realTimeout = globalThis.setTimeout;
  private now = Math.ceil(this.real());
  private since: number | null = null;
  private timers: HeldTimer[] | null = null;
  private frames = 0;
  private readonly mocks: { mock: { restore(): void } }[] = [
    mock.method(performance, "now", () => this.now + (this.since === null ? 0 : this.real() - this.since)),
  ];

  /** Before the players connect: frames are counted from here on. */
  constructor() {
    const count = (n: number) => (this.frames += n);
    const { send, emit } = WebSocket.prototype;
    this.mocks.push(
      mock.method(WebSocket.prototype, "send", function (this: WebSocket, ...a: unknown[]) {
        count(1);
        return (send as (...x: unknown[]) => void).apply(this, a);
      } as typeof send),
      mock.method(WebSocket.prototype, "emit", function (this: WebSocket, ...a: unknown[]) {
        const r = (emit as (...x: unknown[]) => boolean).apply(this, a);
        if (a[0] === "message") count(-1);
        return r;
      } as typeof emit),
    );
  }

  run(): void {
    this.since ??= this.real();
    for (const t of this.timers?.splice(0) ?? []) this.realTimeout(t.fire, Math.max(0, t.due - this.now));
    this.timers = null;
  }

  runByTimers(): void {
    const timers: HeldTimer[] = (this.timers = []);
    const add = (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => {
      if (this.timers !== timers) return this.realTimeout(fn, ms, ...args);
      const t = new HeldTimer(this.now + Math.max(0, ms), () => fn(...args));
      timers.push(t);
      return t;
    };
    const realClear = globalThis.clearTimeout;
    const clear = (t: unknown) => {
      if (!(t instanceof HeldTimer)) return realClear(t as NodeJS.Timeout);
      const i = timers.indexOf(t);
      if (i >= 0) timers.splice(i, 1);
    };
    this.mocks.push(
      mock.method(globalThis, "setTimeout", add as unknown as typeof setTimeout),
      mock.method(globalThis, "clearTimeout", clear as typeof clearTimeout),
    );
    let quiet = 0;
    const turn = () => {
      if (this.timers !== timers) return;
      // A second quiet turn: what the last frame set off has run.
      quiet = this.frames === 0 ? quiet + 1 : 0;
      if (quiet >= 2 && timers.length > 0) {
        quiet = 0;
        const t = timers.reduce((a, b) => (b.due < a.due ? b : a));
        timers.splice(timers.indexOf(t), 1);
        this.now = Math.max(this.now, t.due);
        t.fire();
      }
      setImmediate(turn);
    };
    setImmediate(turn);
  }

  restore(): void {
    for (const m of this.mocks.reverse()) m.mock.restore();
  }
}
