/**
 * A field capture session (net/fieldCapture.ts): record several fixtures at once until
 * stopped. Each fixture gets a connection (the app's own when it is that fixture, else its
 * own wss client) subscribed to raw audio + the beat node's debug view. The subscription
 * is renewed every few seconds: that restores it after a reconnect (it lasts one
 * connection) and keeps the session busy (a fixture hands an idle session to a newcomer).
 * What arrives is flushed to the store every few seconds.
 */

import { BoardTrack } from "./fieldCapture";
import type { TelemetryHandlers } from "./client";
import type { TelemetrySubscriptionMessage } from "./proto";
import type { FieldBoardMeta, FieldSessionMeta } from "../store/fieldCaptureStore";

/** What a session needs of a connection. */
export interface CaptureClient {
  readonly isConnected: boolean;
  subscribeTelemetry(r: { pcm?: boolean; beatHz?: number; sensorHz?: number; audioHz?: number; powerHz?: number }): Promise<TelemetrySubscriptionMessage>;
  onTelemetry(h: TelemetryHandlers): () => void;
}

export interface CaptureTarget {
  key: string;
  name: string;
}

export type CaptureOpener = (t: CaptureTarget) => Promise<{ client: CaptureClient; release: () => void }>;

export interface CaptureStoreLike {
  put(meta: FieldSessionMeta): Promise<void>;
  append(session: string, board: string, audio: Uint8Array, events: string): Promise<void>;
}

/** Beat views per second asked of each fixture (its node analyses every 250 ms). */
export const BEAT_HZ = 5;
const RENEW_MS = 5000;
const FLUSH_MS = 5000;
const RATE_HZ = 16000;

export type BoardState = "connecting" | "recording" | "no audio" | "lost" | "unreachable";

export interface BoardStatus {
  key: string;
  name: string;
  state: BoardState;
  detail: string;
  track: BoardTrack;
  /** Recent audio rate, bytes/s (16000 = all of it). */
  rate: number;
}

interface Board extends BoardStatus {
  client: CaptureClient | null;
  release: (() => void) | null;
  off: (() => void) | null;
  rateMark: { at: number; samples: number };
}

export class FieldSession {
  readonly id: string;
  private boards: Board[];
  private timers: ReturnType<typeof setInterval>[] = [];
  private t0 = 0;
  private stopped = false;
  private meta: FieldSessionMeta;

  constructor(
    targets: CaptureTarget[],
    label: string,
    private readonly opener: CaptureOpener,
    private readonly store: CaptureStoreLike,
    private readonly now: () => number = () => performance.now(),
  ) {
    const started = new Date();
    this.id = `fc-${started.getTime().toString(36)}`;
    this.boards = targets.map((t) => ({
      key: t.key,
      name: t.name,
      state: "connecting",
      detail: "",
      track: new BoardTrack(t.key, t.name),
      rate: 0,
      client: null,
      release: null,
      off: null,
      rateMark: { at: 0, samples: 0 },
    }));
    this.meta = {
      id: this.id,
      startedAt: started.toISOString(),
      endedAt: null,
      label,
      boards: [],
      bytes: 0,
      rateHz: RATE_HZ,
      marks: [],
    };
  }

  private rx(): number {
    return this.now() - this.t0;
  }

  private stopAt = 0;
  get elapsedMs(): number {
    return this.stopped ? this.stopAt : this.rx();
  }

  get status(): readonly BoardStatus[] {
    return this.boards;
  }

  get bytes(): number {
    return this.meta.bytes;
  }

  async start(): Promise<void> {
    this.t0 = this.now();
    this.meta.boards = this.boardMeta();
    await this.store.put(this.meta);
    for (const b of this.boards) void this.connect(b);
    this.timers.push(setInterval(() => this.renewAll(), RENEW_MS));
    this.timers.push(setInterval(() => void this.flush(), FLUSH_MS));
  }

  private async connect(b: Board): Promise<void> {
    if (this.stopped) return;
    b.state = "connecting";
    try {
      const { client, release } = await this.opener(b);
      if (this.stopped) {
        release();
        return;
      }
      b.client = client;
      b.release = release;
      b.off = client.onTelemetry({
        pcm: (p) => b.track.onPcm(p, this.rx()),
        beat: (m) => b.track.onBeat(m, this.rx()),
      });
      b.track.link(this.rx(), "connected");
      await this.renew(b);
    } catch (e) {
      b.state = "unreachable";
      b.detail = (e as Error).message;
      b.track.link(this.rx(), "unreachable", { error: b.detail });
    }
  }

  private renewAll(): void {
    for (const b of this.boards) {
      if (b.client === null) {
        if (b.state === "unreachable") void this.connect(b);
        continue;
      }
      void this.renew(b);
    }
  }

  private async renew(b: Board): Promise<void> {
    const c = b.client;
    if (c === null || this.stopped) return;
    const now = this.rx();
    // Rate over the last renew period.
    if (b.rateMark.at > 0) b.rate = ((b.track.stats.samples - b.rateMark.samples) * 1000) / Math.max(1, now - b.rateMark.at);
    b.rateMark = { at: now, samples: b.track.stats.samples };
    if (!c.isConnected) {
      if (b.state !== "lost") b.track.link(now, "lost");
      b.state = "lost";
      return;
    }
    try {
      const g = await c.subscribeTelemetry({ pcm: true, beatHz: BEAT_HZ });
      const was = b.state;
      b.state = g.pcm ? "recording" : "no audio";
      b.detail = g.pcm ? "" : "this fixture can't stream its microphone (no mic, too little free memory, or older firmware)";
      if (was !== b.state) b.track.link(this.rx(), "subscribed", { pcm: g.pcm ?? false, beat_hz: g.beatHz ?? 0 });
    } catch (e) {
      const msg = (e as Error).message;
      // "already pending": the previous renew is still out; not a failure.
      if (/already pending/.test(msg)) return;
      b.detail = msg;
      if (b.state !== "lost") b.track.link(this.rx(), "subscribe_failed", { error: msg });
      b.state = "lost";
    }
  }

  /** A marker on every fixture's timeline (phone time). */
  mark(label: string): void {
    const rx = this.rx();
    this.meta.marks.push({ rx: Math.round(rx), label });
    for (const b of this.boards) b.track.mark(rx, label);
  }

  private boardMeta(): FieldBoardMeta[] {
    return this.boards.map((b) => ({
      key: b.key,
      name: b.name,
      samples: b.track.stats.samples,
      gaps: b.track.stats.gaps,
      lostSamples: b.track.stats.lostSamples,
      beats: b.track.stats.beats,
    }));
  }

  private flushing: Promise<void> = Promise.resolve();

  /** Persist what arrived (serialised: chunks stay in order). */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      for (const b of this.boards) {
        const { audio, events } = b.track.drain();
        this.meta.bytes += audio.length + events.length;
        await this.store.append(this.id, b.key, audio, events);
      }
      this.meta.boards = this.boardMeta();
      await this.store.put(this.meta);
    });
    return this.flushing;
  }

  async stop(): Promise<FieldSessionMeta> {
    if (this.stopped) return this.meta;
    this.stopAt = this.rx();
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const b of this.boards) {
      b.track.link(this.rx(), "stopped");
      b.off?.();
      if (b.client?.isConnected) {
        await b.client.subscribeTelemetry({}).catch(() => undefined);
      }
      b.release?.();
      b.client = null;
    }
    this.meta.endedAt = new Date().toISOString();
    await this.flush();
    return this.meta;
  }
}
