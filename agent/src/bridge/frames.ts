/**
 * Lamp frames through the bridge (docs/design/live-vj-relay.md, "Lamp frames"): the app
 * talks the normal lamp protocol to a player behind the bridge, over the ONE /ws session
 * the bridge holds to it. A channel is one app's session with one player; to the app it is
 * a socket (web/src/net/bridgeSocket.ts), so every screen works as with a direct link.
 *
 * - Turns: the lamp's replies don't say whose they are, so frames that get a reply go one
 *   at a time per player, through the session's queue (agents' calls and the live controls
 *   take their turns in the same one). The app names the reply it waits for. An upload in
 *   windows keeps its turn until its last window is answered.
 * - A reply goes to the app that asked. What the lamp announces ({@link PUSHED}) goes to
 *   every channel of the player.
 * - The bridge's limits hold: no re-map, wiring or firmware update over a channel, not even
 *   inside an upload or a mesh_send, and a Show Mode lock refuses other apps' changes.
 * - A player that restarted or was lost closes its channels, so the apps say hello again
 *   and see its real state. A session released because it was idle doesn't: the next frame
 *   reopens it.
 */

import { decodeClient, decodeServer, encodeServer } from "../../../web/src/net/proto";
import type { AppFrame, PlayerFrame } from "../../../web/src/net/liveProtocol";
import type { Hub } from "../hub";
import type { PlayerRecord } from "../registry";
import { FORBIDDEN_TYPES, type DeviceSession } from "../session";

type Msg = { type: string } & Record<string, unknown>;

/** Server messages the lamp sends unasked: they go to every app. Not the welcome that answers
 * another app's change: an app waiting for its own would take it for that. */
export const PUSHED = new Set(["fps_state", "perf_report", "power_state", "kiosk_status", "mesh"]);
/** Client messages that change nothing on the lamp: allowed while another app holds the lock. */
const reads = (t: string): boolean => t === "hello" || t === "time_sync_ping" || t.startsWith("get_") || t.startsWith("list_");
/** Changes to what a deck holds or shows: the session's own record of it is out of date after. */
const DECK_CHANGES = new Set(["submit_effect", "upload_chunk", "set_effect", "load_stored_effect", "delete_stored_effect", "cue_scene", "loop_control", "mesh_send"]);
/** A lamp's firmware is updated over a direct connection only. */
const DIRECT_ONLY = new Set(["ota_begin", "ota_chunk", "ota_finish", "ota_abort", "ota_reboot"]);
/** Uploads that may cross in windows (the rest are maps and wiring). */
const UPLOAD_KINDS = new Set(["EFFECT", "MODULE"]);

/** Replies to frames the app sends without waiting for one. */
function repliesTo(m: Msg): string[] {
  switch (m.type) {
    case "hello":
      return ["welcome"];
    case "time_sync_ping":
      return ["time_sync_pong"];
    case "set_uniforms":
      return [m["seq"] ? "control_ack" : "playback_state"];
    case "set_crossfade":
      return [m["seq"] ? "control_ack" : "welcome"];
    case "blend_keypoints":
      return ["playback_state"];
    default:
      return [];
  }
}

/** Why the bridge doesn't pass this message on, or null. */
export function refusedFrame(m: Msg): string | null {
  const direct = "connect to the fixture directly to change this";
  if (FORBIDDEN_TYPES.has(m.type) || DIRECT_ONLY.has(m.type)) return direct;
  if (m.type === "upload_chunk" && !UPLOAD_KINDS.has(String(m["kind"] ?? ""))) return direct;
  if (m.type === "mesh_send" && m["inner"]) {
    const raw = m["inner"] as Uint8Array | string;
    try {
      return refusedFrame(decodeClient(typeof raw === "string" ? Buffer.from(raw, "base64") : raw) as unknown as Msg);
    } catch {
      return "this bridge doesn't know that message; update the bridge";
    }
  }
  return null;
}

export const REPLY_TIMEOUT_MS = 6000;
/** An effect may take the lamp seconds to load. */
export const RESULT_TIMEOUT_MS = 20_000;
/** An upload whose next window doesn't come gives its turn back after this. */
export const UPLOAD_GAP_MS = 5000;
/** Frames waiting per channel: past this the app isn't pacing itself, and gets closed. */
const MAX_QUEUED = 256;

export interface FrameOwner {
  /** Frames for this app (batched by the caller). */
  frame(f: PlayerFrame): void;
  shut(ch: number, code: number, reason: string): void;
  /** Who holds this player's Show Mode lock, when it isn't this app. */
  lockedBy(playerId: string): string | null;
  /** This player is in use by this app (keeps its session). */
  used(playerId: string): void;
}

interface Channel {
  id: number;
  owner: FrameOwner;
  player: PlayerRecord;
  queue: AppFrame[];
  pumping: boolean;
  open: boolean;
  /** An upload in windows is under way: the channel keeps its turn. */
  uploading: boolean;
  session: DeviceSession | null;
  /** Wakes an upload waiting for its next window. */
  wake: (() => void) | null;
}

interface Turn {
  ch: Channel;
  expect: string[];
  done: (type: string) => void;
}

/** What one device session is doing for the channels. */
interface Bound {
  channels: Set<Channel>;
  turn: Turn | null;
  /** mesh_send op ids are each app's own: whose is it. */
  meshOps: Map<number, Channel>;
}

export class FrameMux {
  private readonly owners = new Map<FrameOwner, Map<number, Channel>>();
  /** Why each player's channels were last ended, so that an app's retries log it once. */
  private readonly ended = new Map<string, string>();
  private readonly bound = new WeakMap<DeviceSession, Bound>();

  constructor(
    private readonly hub: Hub,
    private readonly timeouts: { replyMs?: number; resultMs?: number; uploadGapMs?: number } = {},
    private readonly log: (...a: unknown[]) => void = () => undefined,
  ) {}

  open(owner: FrameOwner, ch: number, playerId: string): void {
    const player = this.hub.registry.get(playerId);
    let mine = this.owners.get(owner);
    if (!mine) this.owners.set(owner, (mine = new Map()));
    const old = mine.get(ch);
    if (old) this.drop(old);
    if (!player) {
      owner.shut(ch, 4404, "the bridge doesn't know this fixture");
      return;
    }
    mine.set(ch, { id: ch, owner, player, queue: [], pumping: false, open: true, uploading: false, session: null, wake: null });
  }

  /** The app closed a channel. */
  shut(owner: FrameOwner, ch: number): void {
    const c = this.owners.get(owner)?.get(ch);
    if (c) this.drop(c);
  }

  /** The app went away. */
  shutAll(owner: FrameOwner): void {
    for (const c of [...(this.owners.get(owner)?.values() ?? [])]) this.drop(c);
    this.owners.delete(owner);
  }

  push(owner: FrameOwner, f: AppFrame): void {
    const c = this.owners.get(owner)?.get(f.c);
    if (!c) {
      owner.shut(f.c, 4404, "no such channel");
      return;
    }
    if (c.queue.length >= MAX_QUEUED) {
      this.end(c, 1013, "too many messages waiting");
      return;
    }
    c.queue.push(f);
    c.wake?.();
    void this.pump(c);
  }

  private drop(c: Channel): void {
    c.open = false;
    c.queue.length = 0;
    c.wake?.();
    if (c.session) this.bound.get(c.session)?.channels.delete(c);
    const mine = this.owners.get(c.owner);
    if (mine?.get(c.id) === c) mine.delete(c.id);
  }

  /** Close a channel from this side: the app reconnects it. */
  private end(c: Channel, code: number, reason: string): void {
    if (!c.open) return;
    this.drop(c);
    if (this.ended.get(c.player.id) !== reason) this.log(`live: ${c.player.name}: ${reason}`);
    this.ended.set(c.player.id, reason);
    c.owner.shut(c.id, code, reason);
  }

  private async pump(c: Channel): Promise<void> {
    if (c.pumping) return;
    c.pumping = true;
    try {
      while (c.open && c.queue.length > 0) {
        const s = await this.hub.session(this.hub.registry.get(c.player.id) ?? c.player);
        if (!c.open) return;
        if (c.session && c.session !== s) {
          this.end(c, 1012, "the fixture reconnected");
          return;
        }
        c.session = s;
        this.ended.delete(c.player.id);
        this.bind(s).channels.add(c);
        await s.run(() => this.turn(s, c));
      }
    } catch (e) {
      this.end(c, 1011, (e as Error).message);
    } finally {
      c.pumping = false;
    }
  }

  /** One frame, or a whole upload. */
  private async turn(s: DeviceSession, c: Channel): Promise<void> {
    do {
      const f = c.queue.shift() ?? (c.uploading ? await this.nextOfUpload(c) : undefined);
      if (!f || !c.open) break;
      await this.exchange(s, c, f);
    } while (c.uploading);
    c.uploading = false;
  }

  private async nextOfUpload(c: Channel): Promise<AppFrame | undefined> {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, this.timeouts.uploadGapMs ?? UPLOAD_GAP_MS);
      c.wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
    c.wake = null;
    return c.queue.shift();
  }

  private error(c: Channel, code: string, message: string): void {
    this.send(c, encodeServer({ type: "error", code, message } as never));
  }

  private send(c: Channel, data: Uint8Array): void {
    if (c.open) c.owner.frame({ c: c.id, d: Buffer.from(data).toString("base64") });
  }

  private async exchange(s: DeviceSession, c: Channel, f: AppFrame): Promise<void> {
    const bytes = new Uint8Array(Buffer.from(f.d, "base64"));
    let m: Msg;
    try {
      m = decodeClient(bytes) as unknown as Msg;
    } catch {
      this.error(c, "unsupported", "this bridge doesn't know that message; update the bridge");
      return;
    }
    const why = refusedFrame(m);
    if (why) {
      this.error(c, "direct_only", why);
      return;
    }
    const holder = reads(m.type) ? null : c.owner.lockedBy(c.player.id);
    if (holder) {
      this.error(c, "locked", `${c.player.name} is controlled by ${holder}`);
      return;
    }
    // A clock sync alone isn't use: it would hold a lamp nobody controls.
    if (m.type !== "time_sync_ping") {
      c.owner.used(c.player.id);
      this.hub.markUsed(c.player.id);
    }
    const b = this.bind(s);
    if (m.type === "mesh_send" && m["opId"]) {
      b.meshOps.set(Number(m["opId"]), c);
      if (b.meshOps.size > 64) b.meshOps.delete(b.meshOps.keys().next().value!);
    }
    const expect = f.r ? [f.r] : repliesTo(m);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = expect.length
      ? new Promise<string | null>((resolve) => {
          const ms = expect[0] === "result_ready" ? (this.timeouts.resultMs ?? RESULT_TIMEOUT_MS) : (this.timeouts.replyMs ?? REPLY_TIMEOUT_MS);
          timer = setTimeout(() => resolve(null), ms);
          b.turn = { ch: c, expect, done: resolve };
        })
      : null;
    try {
      if (!s.client.sendFrame(bytes)) throw new Error("the fixture isn't connected to the bridge");
      const got = answered ? await answered : "";
      if (m.type === "upload_chunk") c.uploading = !m["last"] && got === "chunk_ack";
    } finally {
      clearTimeout(timer);
      b.turn = null;
      if (DECK_CHANGES.has(m.type)) s.noteAppChange();
      if (m.type === "set_crossfade") s.noteAppCrossfade(Number(m["position"] ?? 0), Number(m["mode"] ?? 0));
    }
  }

  private bind(s: DeviceSession): Bound {
    const have = this.bound.get(s);
    if (have) return have;
    const b: Bound = { channels: new Set(), turn: null, meshOps: new Map() };
    this.bound.set(s, b);
    const ev = s.client.events;
    const prevFrame = ev.onFrame;
    ev.onFrame = (data) => {
      prevFrame?.(data);
      this.onFrame(b, data);
    };
    const prevDown = ev.onDisconnected;
    ev.onDisconnected = () => {
      prevDown?.();
      // Whether another client took the lamp over is known once the close is handled.
      queueMicrotask(() => {
        const taken = s.released === "taken_over";
        b.turn?.done("");
        for (const c of [...b.channels]) {
          this.end(c, taken ? 4001 : 1012, taken ? "taken over by another client" : "the fixture's connection dropped");
        }
      });
    };
    return b;
  }

  private onFrame(b: Bound, data: unknown): void {
    if (b.channels.size === 0 || typeof data === "string") return;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    let m: Msg;
    try {
      m = decodeServer(bytes) as unknown as Msg;
    } catch {
      return; // newer than this bridge: nobody can be waiting for it by name
    }
    const t = b.turn;
    if (m.type === "mesh") {
      const op = Number((m["result"] as { opId?: number } | undefined)?.opId ?? 0);
      const c = op ? b.meshOps.get(op) : undefined;
      if (c) this.send(c, bytes);
      else for (const x of b.channels) this.send(x, bytes);
    } else if (PUSHED.has(m.type)) {
      for (const c of b.channels) this.send(c, bytes);
    } else if (t) {
      this.send(t.ch, bytes);
    }
    if (t && (t.expect.includes(m.type) || m.type === "error")) t.done(m.type);
  }
}
