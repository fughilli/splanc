/**
 * Show mode and updates. A lamp in show mode refuses an update until the connection has given
 * the owner password. That unlock belongs to the one connection: the lamp forgets it when the
 * connection ends, and its stored show mode settings and guest code are not touched. This keeps
 * it to the update: `lock` ends a connection that is still unlocked because of it.
 */

import type { WelcomeMessage } from "@ledmapper/protocol";
import { inLoader } from "./otaUpdate";

export interface UnlockDevice {
  readonly welcome: WelcomeMessage | null;
  readonly isConnected: boolean;
  kioskUnlock(secret: string): Promise<{ ownerUnlocked?: boolean }>;
  getKioskStatus(): Promise<{ ownerUnlocked?: boolean }>;
  expectRestart(): void;
}

export interface UpdateUnlock {
  /** False: this app doesn't know the lamp's password. */
  unlock(): Promise<boolean>;
  /** The update is over, however it ended. */
  lock(): Promise<void>;
}

const updating = new WeakSet<object>();

/** Unlocked only for an update: what the app sends by itself then must not change the lamp's
 * settings, as it couldn't while the lamp was locked (this phone's time zone, for one). */
export const unlockedForUpdate = (dev: object): boolean => updating.has(dev);

export function updateUnlock(dev: UnlockDevice, secretFor: (mac: string) => string | undefined): UpdateUnlock {
  let used = false;
  return {
    async unlock() {
      const secret = secretFor(dev.welcome?.mac ?? "");
      if (!secret) return false;
      used = true; // also when the answer is lost
      updating.add(dev);
      try {
        return (await dev.kioskUnlock(secret)).ownerUnlocked === true;
      } catch (e) {
        if ((e as { code?: string } | null)?.code === "kiosk_bad_secret") return false;
        throw e;
      }
    },
    async lock() {
      if (!used) return;
      used = false;
      try {
        await end();
      } finally {
        updating.delete(dev);
      }
    },
  };
  async function end(): Promise<void> {
    if (!dev.isConnected || inLoader(dev.welcome)) return;
    const s = await dev.getKioskStatus().catch(() => null);
    // A connection made since then is locked already. No answer: end it to be sure.
    if (s?.ownerUnlocked !== false && dev.isConnected) dev.expectRestart();
  }
}
