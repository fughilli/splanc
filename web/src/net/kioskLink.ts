/**
 * The kiosk QR link (loop/kiosk spec §3.2, D-715):
 *
 *   https://splanc.io/app/#/kiosk?v=1&f=<BLE name>&m=<last 3 MAC bytes hex>&p=<pass>&g=<gen>&n=<label>
 *
 * Everything is after `#`, so the server and CDN only see `/app/`. `p` is the device's
 * 16-byte guest pass as base64url (22 chars) and `g` its generation: rotating the pass on
 * the lamp retires every printed QR. The pass is a play permission for that kiosk, never
 * an owner credential. For a mesh kiosk `f` is the shared name prefix and `m` is left out.
 *
 * Pure: build + parse (a damaged link is rejected, not half-read) and the address-bar
 * scrub, unit-tested in tests/kioskLink.test.ts.
 */

export const KIOSK_LINK_VERSION = 1;
export const KIOSK_LINK_BASE = "https://splanc.io/app/";
export const GUEST_PASS_BYTES = 16;
/** Labels are cut to this many characters (the QR stays small). */
export const KIOSK_LABEL_MAX = 40;

export interface KioskLink {
  /** BLE advertised name, or the mesh's shared name prefix. */
  fixture: string;
  /** Last 3 MAC bytes, lower-case hex ("a1b2c3"), or "" (mesh kiosk / unknown). */
  mac3: string;
  pass: Uint8Array;
  gen: number;
  /** What the visitor sees ("Lobby lights"), may be "". */
  label: string;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url (or plain base64, padded or not) -> bytes; null when it isn't. */
export function b64urlDecode(text: string): Uint8Array | null {
  const t = text.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t) || t.replace(/=+$/, "").length % 4 === 1) return null;
  try {
    const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** "aa:bb:cc:dd:ee:ff" / "AABBCCDDEEFF" -> "ddeeff"; "" when it isn't a MAC. */
export function mac3Of(mac: string | null | undefined): string {
  const hex = (mac ?? "").replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  return hex.length >= 6 ? hex.slice(-6) : "";
}

export function clampLabel(label: string): string {
  return [...label.trim()].slice(0, KIOSK_LABEL_MAX).join("");
}

/** The QR URL. `base` is for tests and the "Open as a visitor" link (this app's origin). */
export function buildKioskLink(l: KioskLink, base = KIOSK_LINK_BASE): string {
  if (l.pass.length !== GUEST_PASS_BYTES) throw new RangeError("guest pass must be 16 bytes");
  const q = new URLSearchParams();
  q.set("v", String(KIOSK_LINK_VERSION));
  q.set("f", l.fixture);
  if (/^[0-9a-f]{6}$/.test(l.mac3)) q.set("m", l.mac3);
  q.set("p", b64urlEncode(l.pass));
  q.set("g", String(Math.max(0, Math.floor(l.gen))));
  const label = clampLabel(l.label);
  if (label) q.set("n", label);
  // URLSearchParams writes spaces as "+": fine for parsing, but %20 reads better if typed.
  return `${base}#/kiosk?${q.toString().replace(/\+/g, "%20")}`;
}

/** Parse a kiosk link (a full URL, a `#/kiosk?...` hash, or just its query).
 * Null when it isn't one or is damaged: wrong version, no fixture, a pass that isn't 16
 * bytes, a bad generation or MAC. */
export function parseKioskLink(text: string): KioskLink | null {
  let query = text.trim();
  const hash = query.indexOf("#");
  if (hash >= 0) query = query.slice(hash + 1);
  if (query.startsWith("/kiosk")) query = query.slice("/kiosk".length);
  else if (query.includes("://") || query.startsWith("/")) return null;
  if (query.startsWith("?")) query = query.slice(1);
  const q = new URLSearchParams(query);
  if (q.get("v") !== String(KIOSK_LINK_VERSION)) return null;
  const fixture = (q.get("f") ?? "").trim();
  if (!fixture) return null;
  const pass = b64urlDecode(q.get("p") ?? "");
  if (!pass || pass.length !== GUEST_PASS_BYTES) return null;
  const g = q.get("g") ?? "";
  if (!/^\d{1,10}$/.test(g)) return null;
  const m = (q.get("m") ?? "").toLowerCase();
  if (m && !/^[0-9a-f]{6}$/.test(m)) return null;
  return { fixture, mac3: m, pass, gen: Number(g), label: clampLabel(q.get("n") ?? "") };
}

/** The address with the pass taken out (after reading it, as `#/share` does), so a
 * screenshot or a shared tab doesn't carry it. */
export function stripPassFromHash(hash: string): string {
  const i = hash.indexOf("?");
  if (i < 0) return hash;
  const q = new URLSearchParams(hash.slice(i + 1));
  q.delete("p");
  const rest = q.toString().replace(/\+/g, "%20");
  return rest ? `${hash.slice(0, i)}?${rest}` : hash.slice(0, i);
}
