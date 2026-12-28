/** Did the connected lamp read its storage at the start? One answer per start: a storage that
 * is lost can't come back without a restart. */

import type { LedMapperClient } from "../../net/client";
import { frontEndOf } from "../../net/frontEnd";
import type { StorageInfoMessage } from "../../net/proto";
import { certLost, deviceHasStorageReset } from "../../net/storageLost";
import { deviceStore } from "../../store/deviceStore";

const asked = new WeakMap<object, Promise<StorageInfoMessage | null>>();

/** Null: this firmware can't say, or it didn't answer (then the next call asks again). */
export function storageAtStart(client: LedMapperClient): Promise<StorageInfoMessage | null> {
  const w = client.welcome;
  if (!client.isConnected || !w || !deviceHasStorageReset(w)) return Promise.resolve(null);
  let a = asked.get(w);
  if (!a) {
    a = client.getStorage().catch(() => {
      asked.delete(w);
      return null;
    });
    asked.set(w, a);
  }
  return a;
}

/** Remember for the next connect that lamp `devId` will have a new certificate then. */
export async function noteCertLost(client: LedMapperClient, devId: string | null): Promise<void> {
  const w = client.welcome;
  const m = await storageAtStart(client);
  if (devId && w && certLost(m, frontEndOf(w) !== null)) deviceStore.expectNewCert(devId);
}
