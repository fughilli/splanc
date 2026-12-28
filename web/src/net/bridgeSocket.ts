/**
 * A lamp behind a Splanc bridge as a socket (docs/design/live-vj-relay.md, "Lamp frames"):
 * the third transport beside wss and Bluetooth (bleTransport.ts). LedMapperClient runs the
 * normal lamp protocol over it, so every screen works the same as with a direct link.
 *
 * All sockets of one bridge share its live connection (bridgeLive.ts), which sends every
 * frame of a tick in one message.
 */

import type { SocketFactory, SocketLike } from "./client";
import type { BridgeLiveClient } from "./bridgeLive";
import type { AppFrame } from "./liveProtocol";

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

/** What the sockets need from the live connection. */
export interface FrameLink {
  /** Frames can be sent now. */
  readonly framesReady: boolean;
  attachSocket(s: BridgeSocket): void;
  detachSocket(s: BridgeSocket): void;
  queueFrame(f: AppFrame): void;
  /** Characters queued in the app or in the browser's socket. */
  readonly frameBacklog: number;
}

let nextChannel = 1;

export class BridgeSocket implements SocketLike {
  readyState = CONNECTING;
  readonly channel = nextChannel++;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  /** SocketLike.nextReply: goes with the next frame, so the bridge knows whose turn ends when. */
  nextReply: string | null = null;
  /** Requests sent and not answered (the link changes path only while there are none). */
  awaiting = 0;
  lastActive = 0;

  constructor(
    private readonly link: FrameLink,
    readonly playerId: string,
  ) {
    // Attached after the caller has set its handlers, like a WebSocket.
    queueMicrotask(() => {
      if (this.readyState === CONNECTING) this.link.attachSocket(this);
    });
  }

  get bufferedAmount(): number {
    return this.link.frameBacklog;
  }

  /** The way to the lamp is longer than a direct link: a few live updates may be under way. */
  get controlDepth(): number {
    return 4;
  }

  /** The link is up (now, or once the bridge is reached). */
  opened(): void {
    if (this.readyState !== CONNECTING) return;
    this.readyState = OPEN;
    this.onopen?.();
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== OPEN || typeof data === "string") return;
    const r = this.nextReply;
    this.nextReply = null;
    if (r) this.awaiting++;
    this.lastActive = Date.now();
    this.link.queueFrame({ c: this.channel, d: toBase64(data), ...(r ? { r } : {}) });
  }

  /** A frame from the lamp. */
  receive(d: string): void {
    if (this.readyState !== OPEN) return;
    this.awaiting = Math.max(0, this.awaiting - 1);
    this.lastActive = Date.now();
    this.onmessage?.({ data: fromBase64(d).buffer });
  }

  close(): void {
    if (this.readyState === CLOSED) return;
    this.link.detachSocket(this);
    this.lost(1000, "closed");
  }

  /** The channel ended: the client reconnects (or, taken over, says so). */
  lost(code: number, reason: string): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code, reason, wasClean: code === 1000 });
  }
}

/** Sockets to one of the bridge's lamps, for LedMapperClient. */
export function bridgeSocketFactory(link: () => BridgeLiveClient, playerId: string): SocketFactory {
  return () => new BridgeSocket(link(), playerId);
}

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(d: string): Uint8Array<ArrayBuffer> {
  const s = atob(d);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
