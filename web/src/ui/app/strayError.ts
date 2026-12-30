/**
 * A server `error` nobody awaited (net/client.ts onServerError): the answer to a
 * fire-and-forget message, such as a slider batch a busy mesh refused, a set_uniforms
 * racing an effect change, or a P4 front end answering player_unavailable for a moment.
 *
 * It says one change didn't apply. It says nothing about the connection, which is still
 * up and still carrying the next slider move. It used to set the connection state to
 * "error" until the next reconnect, and every screen that needs a "connected" lamp then
 * hid its controls ("No fixture connected"): a whole-mesh slider drag on a busy gateway
 * looked to the user exactly like a dropped link. Now it is a toast, at most one per
 * STRAY_ERROR_TOAST_MS, and the connection state is left alone.
 */

export const STRAY_ERROR_TOAST_MS = 5000;

export interface StrayErrorNotice {
  /** The toast to show, or null while an earlier one is recent. */
  toast: string | null;
  /** When the last toast went up (the caller keeps it for the next call). */
  toastAt: number;
}

export function strayErrorNotice(code: string, message: string, now: number, lastToastAt: number): StrayErrorNotice {
  if (now - lastToastAt < STRAY_ERROR_TOAST_MS) return { toast: null, toastAt: lastToastAt };
  const why = message || code;
  // A lamp that couldn't take the request just now (its fixed Bluetooth answer, D-962).
  if (code === "busy") return { toast: "The lamp is busy, try again.", toastAt: now };
  const text = code === "mesh" ? `That change didn't go through: ${why}` : `The lamp didn't apply that change: ${why}`;
  return { toast: text, toastAt: now };
}
