/**
 * Mono 16-bit PCM WAV files (record_audio's captures).
 */

/** A RIFF/WAVE file of `samples` at `rateHz`. */
export function encodeWav(samples: Int16Array, rateHz: number): Uint8Array {
  const data = samples.length * 2;
  const out = new Uint8Array(44 + data);
  const dv = new DataView(out.buffer);
  const tag = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i);
  };
  tag(0, "RIFF");
  dv.setUint32(4, 36 + data, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, rateHz, true);
  dv.setUint32(28, rateHz * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  tag(36, "data");
  dv.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) dv.setInt16(44 + 2 * i, samples[i]!, true);
  return out;
}

/**
 * Reassemble a raw-sample stream (each push's first sample index + samples) into one
 * buffer of `want` samples from index 0: a gap is filled with zeros and counted, an
 * overlap (a resent push) is skipped.
 */
export class PcmAssembler {
  readonly buf: Int16Array;
  /** Samples placed (the next index expected). */
  next = 0;
  gaps = 0;
  lost = 0;
  constructor(readonly want: number) {
    this.buf = new Int16Array(want);
  }
  get done(): boolean {
    return this.next >= this.want;
  }
  push(first: number, samples: Int16Array): void {
    if (this.done) return;
    if (first > this.next) {
      this.gaps++;
      this.lost += Math.min(first, this.want) - this.next;
      this.next = Math.min(first, this.want);
    }
    const skip = Math.max(0, this.next - first);
    const n = Math.min(samples.length - skip, this.want - this.next);
    if (n <= 0) return;
    this.buf.set(samples.subarray(skip, skip + n), this.next);
    this.next += n;
  }
}
