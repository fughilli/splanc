/**
 * Send backpressure for a WebSocket to a Splanc player.
 *
 * Node's TLS socket hands everything queued behind a full TCP send buffer to
 * OpenSSL as one write once the buffer drains, and OpenSSL cuts that write into
 * records of up to 16 KB. A C6 player takes TLS records up to 6144 bytes
 * (MBEDTLS_SSL_IN_CONTENT_LEN) and closes the connection on a bigger one. So while
 * the player's window is full (a lossy link, a texture stream), the agent must not
 * pile messages up behind the socket: this pacer holds them and releases the next
 * one only when what is already queued at the socket plus that message stays
 * within `maxPending` (4 KB, the clients' shard size), or the socket has drained.
 * A single message larger than that (none should be: uploads are sharded into
 * 4 KB windows) still goes out, alone.
 */

/** Most bytes allowed queued at the socket at once (one coalesced TLS write). */
export const MAX_PENDING_BYTES = 4096;

export type Outgoing = string | Uint8Array;

export function byteLength(data: Outgoing): number {
  return typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
}

export class SendPacer {
  private readonly q: Outgoing[] = [];
  private queued = 0;

  constructor(private readonly maxPending = MAX_PENDING_BYTES) {}

  /** Bytes held here, not yet given to the socket. */
  get queuedBytes(): number {
    return this.queued;
  }

  push(data: Outgoing): void {
    this.q.push(data);
    this.queued += byteLength(data);
  }

  clear(): void {
    this.q.length = 0;
    this.queued = 0;
  }

  /**
   * Give the socket as many held messages, in order, as the limit allows.
   * `buffered()` is the socket's current backlog (ws.bufferedAmount); `send` hands
   * one message over and must arrange for `pump` to run again once it is written.
   */
  pump(buffered: () => number, send: (data: Outgoing) => void): void {
    while (this.q.length > 0) {
      const next = this.q[0] as Outgoing;
      const n = byteLength(next);
      const b = buffered();
      if (b > 0 && b + n > this.maxPending) return;
      this.q.shift();
      this.queued -= n;
      send(next);
    }
  }
}
