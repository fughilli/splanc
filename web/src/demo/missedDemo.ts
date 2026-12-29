/** `?demo=device,missed`: the lamp was off while several changes were saved for its whole mesh
 * (#2178), for the Events sheet's pictures. */

import { deviceEvents, missedEvent } from "../store/deviceEvents";
import { deviceStore } from "../store/deviceStore";

export function setupMissedDemo(): void {
  const dev = deviceStore.active();
  if (!dev) return;
  const min = 60_000;
  const now = Date.now();
  void (async () => {
    await deviceEvents.clear(dev.id);
    await deviceEvents.record(missedEvent(dev.id, { item: "loop", itemId: 1, name: "Evening", deleted: true }, now - 26 * 60 * min));
    await deviceEvents.record(missedEvent(dev.id, { item: "scene", itemId: "s1", name: "Dinner" }, now - 42 * min));
    await deviceEvents.record(missedEvent(dev.id, { item: "look", itemId: 0, name: "" }, now - 20 * min));
    const rule = (id: number, name: string, deleted = false) =>
      missedEvent(dev.id, { item: "schedule", itemId: id, name, deleted, rules: [{ id }] }, now - (10 - id) * min);
    await deviceEvents.record({ ...rule(4, "Porch off", true), ask: "unknown" });
    await deviceEvents.record({ ...rule(5, "Night light"), ask: "differs" });
    await deviceEvents.record(rule(6, "Tree on"));
  })();
}
