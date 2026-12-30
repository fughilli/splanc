/**
 * Lamps that missed a change made for the whole mesh (#2178). The connected lamp's answer
 * names only the lamps it has heard lately; this phone knows who belongs to the mesh
 * (store/meshStore.ts), so a lamp that is off is named too, and gets a quiet entry in its
 * own Events list with what helps. A later save that reaches it takes the entry away.
 */

import { GroupOutcome, type GroupClient } from "../../net/groupWrite";
import { deviceEvents, missedEvent, missedEventId, type MissedItem, type MissedRule } from "../../store/deviceEvents";
import { meshStore } from "../../store/meshStore";
import { BRIDGE_LABEL } from "./meshModel";

/** What was saved or deleted. */
export interface MissedWhat {
  item: MissedItem;
  itemId: string | number;
  name: string;
  deleted?: boolean;
  /** Schedule: the rules the change touches, as the connected lamp had them. */
  rules?: MissedRule[];
}

/** Add the mesh's lamps that `out` doesn't mention, and record each miss. `out` null: the
 * change went to the connected lamp alone; on a connection that controls the whole mesh
 * the others missed it all the same. Returns the outcome to show, or null when there is
 * none (a lamp on its own). Never throws: the change itself is saved. */
export async function noteMissed(
  c: Pick<Partial<GroupClient>, "meshAll" | "meshState">,
  out: GroupOutcome | null,
  what: MissedWhat,
  nowMs = Date.now(),
): Promise<GroupOutcome | null> {
  if (out?.error || (!out && !c.meshAll)) return out;
  try {
    const self = c.meshState?.node ?? 0;
    const rec = await meshStore.get((c.meshState?.meshId ?? 0) >>> 0);
    if (!rec || !self) return out;
    const lamps = rec.members.filter((m) => m.node !== self && m.label !== BRIDGE_LABEL && !rec.revoked.includes(m.keyHash));
    const o = out ?? new GroupOutcome();
    if (!out) o.add({ members: [] }, self);
    for (const m of lamps) if (!o.has(m.node)) o.miss(m.node, m.label);
    for (const m of lamps) {
      if (!m.deviceId) continue;
      const row = o.rows().find((r) => r.node === m.node);
      if (row?.missed) await deviceEvents.record(missedEvent(m.deviceId, what, nowMs));
      else if (row?.ok) await deviceEvents.drop(m.deviceId, missedEventId(m.deviceId, what));
    }
    return !out && o.allOk ? null : o;
  } catch {
    return out;
  }
}
