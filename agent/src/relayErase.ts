/**
 * `splanc-agent relay-erase <bridge id>`: whoever runs a relay deletes everything it
 * stores for one bridge, on its owner's request (docs/design/cloud-relay.md,
 * "Erasing a bridge"). Counts first; deletes only with --yes.
 */

import { flag, type Parsed } from "./cliArgs";

interface EraseReply {
  erased?: boolean;
  connected?: boolean;
  stored?: { records: number; effects: number; paired_clients: number };
  error?: string;
}

export async function runRelayErase(
  p: Parsed,
  out: (line: string) => void = console.log,
  token = process.env["SPLANC_BRIDGE_ADMIN_TOKEN"] ?? "",
): Promise<number> {
  const bridge = p.positional[1];
  const relay = flag(p, "relay")?.replace(/\/+$/, "");
  // No default relay: deleting on the wrong one must not be a typo away.
  if (!bridge || !relay) throw new Error("relay-erase <bridge id> --relay <url> [--code ABCD-EFGH] [--yes]");
  if (!token) throw new Error("set SPLANC_BRIDGE_ADMIN_TOKEN (the relay's BRIDGE_ADMIN_TOKEN)");
  const code = flag(p, "code");
  const r = await fetch(`${relay}/bridge/erase`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ bridge_id: bridge, confirm: flag(p, "yes") === "true", ...(code ? { pairing_code: code } : {}) }),
  });
  const j = (await r.json().catch(() => ({}))) as EraseReply;
  if (!r.ok || !j.stored) {
    out(`nothing deleted: ${j.error ?? "unexpected answer"} (HTTP ${r.status})`);
    return 1;
  }
  const s = j.stored;
  out(`${j.erased ? "deleted" : "stored"}: ${s.records} records, among them ${s.effects} effects and ${s.paired_clients} paired apps or assistants`);
  if (j.connected) {
    out("the bridge is connected: while it is on, it registers again by itself, with a new id and no old data. To stay off this relay, its owner has to switch it off or point it elsewhere first.");
  }
  if (!j.erased) out("nothing deleted yet: add --yes to delete");
  return 0;
}
