// PNG and APNG share the same pixel and compression format. Keeping frame delays
// in the image lets the browser replay loops without waking the page.
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function chunk(
  type: string,
  byteLength: number,
  fill: (bytes: Uint8Array<ArrayBuffer>, view: DataView) => void,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(byteLength + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  const bytes = out.subarray(8, 8 + byteLength);
  fill(bytes, new DataView(out.buffer, 8, byteLength));
  let crc = -1;
  for (let i = 4; i < 8 + byteLength; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ out[i]!) & 255]!;
  view.setUint32(8 + byteLength, ~crc);
  return out;
}

async function compress({ width, height, data }: ImageData): Promise<Uint8Array<ArrayBuffer>> {
  // Previews are opaque. Drop alpha and use the PNG Sub filter so gradients
  // compress as small channel differences.
  const stride = width * 3 + 1;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    pixels[row] = 1;
    for (let x = 0; x < width; x++) {
      const rgb = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        pixels[row + 1 + x * 3 + c] = data[rgb + c]! - (x ? data[rgb + c - 4]! : 0);
      }
    }
  }
  const stream = new Blob([pixels]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodeThumbnailPng(
  frames: readonly ImageData[],
  fps: number,
  signal: AbortSignal,
): Promise<Blob> {
  const { width, height } = frames[0]!;
  const parts: BlobPart[] = [signature, chunk("IHDR", 13, (bytes, view) => {
    view.setUint32(0, width);
    view.setUint32(4, height);
    bytes[8] = 8; // Eight bits per channel.
    bytes[9] = 2; // RGB.
  })];
  const animated = frames.length > 1;
  if (animated) parts.push(chunk("acTL", 8, (_bytes, view) => view.setUint32(0, frames.length)));
  let sequence = 0;
  for (let i = 0; i < frames.length; i++) {
    signal.throwIfAborted();
    const data = await compress(frames[i]!);
    if (animated) parts.push(chunk("fcTL", 26, (_bytes, view) => {
      view.setUint32(0, sequence++);
      view.setUint32(4, width);
      view.setUint32(8, height);
      view.setUint16(20, 1);
      view.setUint16(22, fps);
    }));
    if (i === 0) parts.push(chunk("IDAT", data.length, (bytes) => bytes.set(data)));
    else parts.push(chunk("fdAT", data.length + 4, (bytes, view) => {
      view.setUint32(0, sequence++);
      bytes.set(data, 4);
    }));
  }
  parts.push(chunk("IEND", 0, () => {}));
  return new Blob(parts, { type: "image/png" });
}
