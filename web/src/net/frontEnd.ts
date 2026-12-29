/** An ESP32-P4 lamp's C6 front end (its Wi-Fi/BLE chip's firmware), from the Welcome's
 * features: "fe:<hex>" names the image it runs (the first 4 bytes of its ELF SHA-256), and
 * "fe_stale" says it isn't the one the lamp's firmware carries: the lamp couldn't update it
 * (link_transport.cpp: no flasher on its layout and no IO9 wire). Until it is updated, fixes
 * that live in the front end (whole-mesh control on 1.19-era chips, for one) don't apply,
 * so the app says so instead of failing quietly. Other lamps (a C6 player) send neither. */

export interface FrontEndInfo {
  /** The image the front end runs: 8 hex digits. */
  image: string;
  /** It isn't the image the lamp's firmware carries, and the lamp couldn't install it. */
  stale: boolean;
  /** The lamp is going to update it by itself once nobody is connected ("fe_update"). */
  updateDue: boolean;
  /** Out of date, and the lamp has no way to update it: only USB does ("fe_usb"). */
  usbOnly: boolean;
}

export function frontEndOf(w: { features?: string[] } | null | undefined): FrontEndInfo | null {
  const f = w?.features ?? [];
  const tag = f.find((x) => /^fe:[0-9a-f]{8}$/.test(x));
  if (!tag) return null;
  return { image: tag.slice(3), stale: f.includes("fe_stale"), updateDue: f.includes("fe_update"), usbOnly: f.includes("fe_usb") };
}

/** The device sheet's row value: "8f1ef52f" or "e360d973 (out of date)". */
export function frontEndLabel(fe: FrontEndInfo): string {
  return fe.updateDue ? `${fe.image} (update pending)` : fe.stale ? `${fe.image} (out of date)` : fe.image;
}

/** What the device screens say while the lamp waits to update the chip itself. */
export const FRONT_END_UPDATE_NOTICE =
  "This lamp will try to update its Wi-Fi chip by itself once no phone is connected. It keeps its effect, " +
  "but can't be reached for a few minutes while it does.";

/** The warning the device screens show while the front end is out of date: the lamp couldn't
 * update it, or put the previous one back because the new one didn't start. */
export const FRONT_END_STALE_NOTICE =
  "This lamp's Wi-Fi chip runs older firmware than the lamp. The lamp works, but fixes in that chip, such as " +
  "controlling the whole mesh from this lamp, don't apply yet. It will try again by itself with the next firmware " +
  "update.";

/** The same, for a lamp that has found no way to update the chip itself. */
export const FRONT_END_USB_NOTICE =
  "This lamp's Wi-Fi chip can only be updated over USB. The lamp keeps working as it is.";

/** What the device screens say about the front end, or null when it is current. */
export function frontEndNotice(fe: FrontEndInfo | null): string | null {
  if (fe?.updateDue) return FRONT_END_UPDATE_NOTICE;
  if (!fe?.stale) return null;
  return fe.usbOnly ? FRONT_END_USB_NOTICE : FRONT_END_STALE_NOTICE;
}
