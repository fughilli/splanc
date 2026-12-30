/**
 * QR rendering for the kiosk sign: a module matrix from the bundled encoder
 * (vendor/qrcodegen.ts, ECC Q), as SVG text, an <svg> element, a PNG (canvas) and a
 * printable sign page. The matrix + SVG are pure and unit-tested (tests/kioskQr.test.ts
 * decodes the matrix back with jsQR).
 */

import { QrCode, type QrEcc } from "../vendor/qrcodegen";

export interface QrMatrix {
  size: number;
  version: number;
  /** Row-major, true = dark. */
  dark: boolean[];
}

/** Quiet zone in modules (the standard asks for 4). */
export const QR_QUIET = 4;

export function qrMatrix(text: string, ecc: QrEcc = "Q"): QrMatrix {
  const qr = QrCode.encodeBytes(new TextEncoder().encode(text), ecc);
  const dark: boolean[] = [];
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) dark.push(qr.dark(x, y));
  return { size: qr.size, version: qr.version, dark };
}

/** One path of unit squares (with the quiet zone), crisp at any scale. */
export function qrSvgText(m: QrMatrix, opts: { quiet?: number; title?: string } = {}): string {
  const q = opts.quiet ?? QR_QUIET;
  const n = m.size + q * 2;
  let d = "";
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) if (m.dark[y * m.size + x]) d += `M${x + q} ${y + q}h1v1h-1z`;
  }
  const title = opts.title ? `<title>${escapeXml(opts.title)}</title>` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">` +
    `${title}<rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
  );
}

export function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? c);
}

/** RGBA pixels (with the quiet zone) at `scale` px per module, for a canvas or a decoder. */
export function qrPixels(m: QrMatrix, scale: number, quiet = QR_QUIET): { width: number; data: Uint8ClampedArray } {
  const width = (m.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (!m.dark[y * m.size + x]) continue;
      for (let dy = 0; dy < scale; dy++) {
        const row = ((y + quiet) * scale + dy) * width;
        for (let dx = 0; dx < scale; dx++) {
          const i = (row + (x + quiet) * scale + dx) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    }
  }
  return { width, data };
}

/** The QR as an element (an inline <svg> in a sized holder, for the setup sheet). */
export function qrElement(m: QrMatrix, label: string): HTMLElement {
  const holder = document.createElement("div");
  holder.className = "qr-svg";
  holder.setAttribute("role", "img");
  holder.setAttribute("aria-label", label);
  holder.innerHTML = qrSvgText(m);
  return holder;
}

/** A PNG of the QR, about `px` wide. */
export async function qrPngBlob(m: QrMatrix, px = 1024): Promise<Blob> {
  const scale = Math.max(1, Math.floor(px / (m.size + QR_QUIET * 2)));
  const { width, data } = qrPixels(m, scale);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = width;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  const img = ctx.createImageData(width, width);
  img.data.set(data);
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG failed"))), "image/png"));
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "Lobby lights" -> "splanc-kiosk-lobby-lights". */
export function qrFileStem(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug ? `splanc-kiosk-${slug}` : "splanc-kiosk";
}

/** The printable sign (letter or A4, the browser picks the page): the QR big, the
 * label, a short "how to" and the iPhone line. Self-contained HTML (no app CSS). */
export function signHtml(m: QrMatrix, opts: { label: string; headline?: string }): string {
  const headline = opts.headline ?? "Scan to play with the lights";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(opts.label || "Splanc kiosk")}</title>
<style>
@page { margin: 18mm; }
html, body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; background: #fff; }
main { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10mm; padding-top: 6mm; }
h1 { font-size: 30pt; margin: 0; line-height: 1.15; }
.label { font-size: 18pt; margin: 0; color: #333; }
.qr { width: 120mm; height: 120mm; }
.qr svg { width: 100%; height: 100%; }
ol { font-size: 14pt; text-align: left; margin: 0; padding-left: 7mm; line-height: 1.5; max-width: 150mm; }
.ios { font-size: 12pt; color: #444; max-width: 150mm; margin: 0; }
</style></head><body><main>
<h1>${escapeXml(headline)}</h1>
${opts.label ? `<p class="label">${escapeXml(opts.label)}</p>` : ""}
<div class="qr">${qrSvgText(m, { title: headline })}</div>
<ol><li>Point your phone's camera at the code.</li><li>Open the link and tap Connect.</li><li>Pick an effect. The lights go back to their show when you're done.</li></ol>
<p class="ios">iPhone: you'll be asked to get the free Splanc app. Then scan the code again.</p>
</main></body></html>`;
}

/** Print the sign from a hidden frame (no pop-up window). */
export function printSign(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (!doc || !frame.contentWindow) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  const win = frame.contentWindow;
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 50);
}
