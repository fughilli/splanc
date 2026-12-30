/**
 * New-fixture watcher (D-259). On each fresh connection:
 *
 *  1. A name typed while flashing or setting up the fixture (store/newFixture.ts
 *     pendingName) is pushed to it, if this is that fixture (by MAC from the
 *     flasher, or the next fixture within the window).
 *  2. A fixture nobody has set up (fixtureIsNew) that hasn't been offered setup yet opens the
 *     new-fixture flow (#/new-fixture: name, LED count, colour order), unless the
 *     user is busy somewhere that owns the screen.
 */

import { appState } from "./state";
import type { Router } from "./router";
import { deviceStore } from "../../store/deviceStore";
import { fixtureIsNew, namedWhenAdded, pendingMatches, pendingName, setupSeen, shouldOfferSetup } from "../../store/newFixture";

export function installNewFixtureWatch(router: Router): () => void {
  let handled: unknown = null;
  return appState.subscribe(() => {
    const c = appState.client;
    if (!c || appState.status.state !== "connected" || !c.welcome || handled === c) return;
    handled = c;
    void (async () => {
      const devId = deviceStore.activeId();
      const w = c.welcome!;
      // 1. A name waiting for this fixture.
      const p = pendingName.get();
      if (devId && pendingMatches(p, w.mac, Date.now())) {
        pendingName.clear();
        namedWhenAdded.mark(devId);
        if (p!.name !== w.deviceName) {
          deviceStore.rename(devId, p!.name);
          try {
            const nw = await c.setDeviceName(p!.name);
            deviceStore.applyWelcome(devId, { mac: nw.mac, deviceName: nw.deviceName });
            deviceStore.takePending(devId);
          } catch {
            // stays queued on the record: applied at the next connection
          }
        }
      }
      // 2. A brand-new fixture: offer setup once.
      if (!devId || setupSeen.has(devId)) return;
      const isNew = await fixtureIsNew(c, namedWhenAdded.has(devId));
      const route = location.hash.replace(/^#/, "");
      if (appState.client !== c) return;
      if (shouldOfferSetup({ deviceId: devId, isNew, seen: setupSeen.has(devId), route })) {
        router.navigate("/new-fixture");
      }
    })();
  });
}
