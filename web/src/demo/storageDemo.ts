/**
 * `?demo=device,storage-<level>` (D-731 screenshots): the connected controller speaks
 * "storage" and answers get_storage with a C6-sized littlefs (1.375 MB, the default map
 * reserve) that is comfortably used (`ok`), nearly full (`low`) or full (`full`), or that
 * could not be read (`lost`; `lostlink`: an ESP32-P4 lamp's Wi-Fi chip only).
 */

import { appState } from "../ui/app/state";
import type { StorageInfoMessage } from "../net/proto";

const TOTAL = 1_441_792;
const RESERVE = 393_216;
const USED: Record<string, number> = { low: TOTAL - RESERVE - 9_000, full: TOTAL - RESERVE + 2_000 };

export function setupStorageDemo(level: string): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const welcome = { ...base, features: [...((base?.features as string[] | undefined) ?? []), "storage", "storage_reset"] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const reply: StorageInfoMessage = { type: "storage_info", usedBytes: USED[level] ?? 430_000, totalBytes: TOTAL, reserveBytes: RESERVE };
  if (level.startsWith("lost")) Object.assign(reply, { usedBytes: 0, totalBytes: 0, reserveBytes: 0, unavailable: true, linkOnly: level === "lostlink" });
  (client as unknown as Record<string, unknown>)["getStorage"] = async () => reply;
}
