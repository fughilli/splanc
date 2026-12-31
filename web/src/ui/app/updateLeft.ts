/** Whether the connected lamp still has the last part of an update to do (net/updaterStep.ts):
 * asked once per connection. */

import type { LedMapperClient } from "../../net/client";
import { deviceBoard, versionNumber } from "../../net/otaUpdate";
import { UPDATER_SINCE, updaterDue } from "../../net/updaterStep";

const answers = new WeakMap<object, boolean | "asking">();

/** False while it isn't known; `changed` is called when it is and there is something to do. */
export function updateLeft(client: LedMapperClient | null | undefined, changed: () => void): boolean {
  const w = client?.welcome;
  if (!client || !w || deviceBoard(w) !== "esp32c6" || (versionNumber(w.fwVersion ?? "") ?? 0) < UPDATER_SINCE) return false;
  const known = answers.get(w);
  if (known !== undefined) return known === true;
  answers.set(w, "asking");
  client.getOtaStatus().then(
    (st) => {
      const due = updaterDue(w, st);
      answers.set(w, due);
      if (due) changed();
    },
    () => answers.delete(w),
  );
  return false;
}
