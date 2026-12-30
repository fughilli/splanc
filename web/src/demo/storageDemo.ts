/**
 * `?demo=device,storage-<level>` (D-731 screenshots): the connected controller speaks
 * "storage" and answers get_storage with a C6-sized littlefs (1.375 MB, the default map
 * reserve) that is comfortably used (`ok`), nearly full (`low`) or full (`full`), or that
 * could not be read (`lost`; `lostlink`: an ESP32-P4 lamp's Wi-Fi chip only). `looks`: it
 * has no room for another look and keeps some for effects the app doesn't know.
 */

import { appState } from "../ui/app/state";
import { ServerErrorReply } from "../net/client";
import type { StorageInfoMessage } from "../net/proto";

const TOTAL = 1_441_792;
const RESERVE = 393_216;
const USED: Record<string, number> = { low: TOTAL - RESERVE - 9_000, full: TOTAL - RESERVE + 2_000 };

export function setupStorageDemo(level: string): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const welcome = { ...base, features: [...((base?.features as string[] | undefined) ?? []), "storage", "storage_reset", ...(level === "looks" ? ["keypoints", "look_cleanup"] : [])] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const reply: StorageInfoMessage = { type: "storage_info", usedBytes: USED[level] ?? 430_000, totalBytes: TOTAL, reserveBytes: RESERVE };
  if (level.startsWith("lost")) Object.assign(reply, { usedBytes: 0, totalBytes: 0, reserveBytes: 0, unavailable: true, linkOnly: level === "lostlink" });
  const c = client as unknown as Record<string, unknown>;
  c["getStorage"] = async () => reply;
  if (level === "looks") setupLooks(c);
}

/** Three effects with looks; every look save is refused until some are removed. */
function setupLooks(c: Record<string, unknown>): void {
  let sets = [
    { key: 0x1a2b3c4d, count: 3, looks: ["Warm", "Dim", "Party"], inUse: false },
    { key: 0x5e6f7081, count: 7, looks: ["Look 1", "Look 2", "Slow evening by the window"], inUse: false },
    { key: 0x92a3b4c5, count: 1, looks: ["Christmas"], inUse: false },
  ];
  let removedAny = false;
  const saved: { index: number; name: string; stale: boolean }[] = [];
  const list = () => ({ type: "keypoint_list", effectId: "demo", deck: 0, keypoints: [...saved], capacity: 16 });
  c["getSavedLooks"] = async () => ({ type: "saved_looks", sets, next: 0 });
  c["removeSavedLooks"] = async (keys: number[]) => {
    const removed = sets.filter((s) => keys.includes(s.key)).reduce((n, s) => n + s.count, 0);
    sets = sets.filter((s) => !keys.includes(s.key));
    removedAny ||= removed > 0;
    return { type: "saved_looks", removed, remaining: 0 };
  };
  c["listKeypoints"] = async () => list();
  c["saveKeypoint"] = async (name: string) => {
    if (!removedAny) throw new ServerErrorReply("keypoint_no_space", "no room for another look");
    saved.push({ index: saved.length, name, stale: false });
    return list();
  };
}
