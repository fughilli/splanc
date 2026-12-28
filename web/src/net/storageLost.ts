/**
 * A lamp whose storage couldn't be read when it started (firmware feature "storage_reset",
 * docs: ledmapper.proto StorageInfo.unavailable). The lamp touched nothing: it runs, takes
 * updates and stays reachable, but can neither load nor save anything. Often the next start
 * reads it again, so the app offers a restart first and the reset only as the last step.
 *
 * What a reset costs depends on which storage it is. An ESP32-P4 lamp has two: its own and its
 * Wi-Fi chip's (`linkOnly`), and says nothing about its own while the chip's is lost.
 *
 * Pure.
 */

import type { StorageInfoMessage } from "./proto";

export function deviceHasStorageReset(w: { features?: string[] } | null | undefined): boolean {
  return (w?.features ?? []).includes("storage_reset");
}

export interface StorageLost {
  title: string;
  body: string;
  /** The question before the reset: what is lost, what stays. */
  confirm: string;
}

const RESTART_FIRST =
  "Restart it first: take away its power for a few seconds, then connect again. " +
  "If this message comes back, reset the storage.";

/** Whether the lamp's next start brings a new certificate: without the storage that keeps it, it
 * makes one at every start, and a reset clears it. */
export function certLost(m: Partial<StorageInfoMessage> | null | undefined, p4: boolean): boolean {
  return !!m?.unavailable && (!!m.linkOnly || !p4);
}

/** What to tell the owner, or null while the storage works. `p4`: an ESP32-P4 lamp, which keeps
 * its certificate and mesh membership in the other storage. */
export function storageLost(m: Partial<StorageInfoMessage> | null | undefined, p4 = false): StorageLost | null {
  if (!m?.unavailable) return null;
  if (m.linkOnly) {
    return {
      title: "The Wi-Fi chip's storage can't be read",
      body: `The lamp works, but it has left its mesh and may ask you to trust it again after every restart. ${RESTART_FIRST}`,
      confirm:
        "The lamp loses its place in the mesh and its certificate: add it to the mesh again, and trust it again when the app asks. " +
        "This doesn't touch its map and effects. The lamp restarts.",
    };
  }
  // Without storage the lamp makes a new certificate at every start.
  const asks = p4 ? "" : " Until the storage works again, the app asks you to trust the lamp after every restart.";
  const also = p4 ? "" : " It also loses its place in a mesh and its certificate, so the app asks you to trust it again.";
  return {
    title: "The lamp's storage can't be read",
    body:
      "Its map, effects and settings are not loaded, and nothing new can be saved. Nothing was deleted. " +
      `If it had a kiosk lock, the lock is off until then. ${RESTART_FIRST}${asks}`,
    confirm:
      `This deletes the lamp's map, effects and settings, a kiosk lock included.${also} ` +
      "Wi-Fi and the lamp's name stay, and so does everything saved in this app. The lamp restarts.",
  };
}

/** Why a reset did not happen, in words. */
export function storageResetFailed(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "storage_ok") return "The lamp can read its storage again. Nothing was deleted.";
  if (code === "kiosk_locked") return "Unlock the kiosk first, then reset the storage.";
  return "The lamp didn't answer. Connect again and check whether the message is still there.";
}
