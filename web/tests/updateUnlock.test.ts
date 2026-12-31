/** An update never leaves a lamp in kiosk mode unlocked (net/updateUnlock.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WelcomeMessage } from "@ledmapper/protocol";
import { unlockedForUpdate, updateUnlock, type UnlockDevice } from "../src/net/updateUnlock";
import { ServerErrorReply } from "../src/net/client";
import { pushWallClock } from "../src/net/wallClock";

/** The lock as the firmware keeps it: per connection, gone when that ends. */
class ShowLamp implements UnlockDevice {
  readonly stored = { enabled: true, secret: "pw", guestPassGen: 3 };
  welcome: WelcomeMessage | null = this.hello("app");
  open = false;
  drops = 0;
  silent = false;
  hello(mode: "app" | "loader"): WelcomeMessage {
    return { type: "welcome", mac: "AA:BB:CC:00:11:22", ...(mode === "loader" ? { ota: { mode: "MODE_LOADER" } } : {}) } as unknown as WelcomeMessage;
  }
  get isConnected(): boolean {
    return this.welcome !== null;
  }
  reconnect(mode: "app" | "loader" = "app"): void {
    this.open = false;
    this.welcome = this.hello(mode);
  }
  async kioskUnlock(secret: string): Promise<{ ownerUnlocked: boolean }> {
    if (secret !== this.stored.secret) throw new ServerErrorReply("kiosk_bad_secret", "wrong owner secret");
    this.open = true;
    if (this.silent) throw new Error("timed out");
    return { ownerUnlocked: true };
  }
  async getKioskStatus(): Promise<{ ownerUnlocked: boolean }> {
    if (this.silent) throw new Error("timed out");
    return { ownerUnlocked: this.open };
  }
  expectRestart(): void {
    this.drops++;
    this.reconnect();
  }
}

test("an update that ends without a restart leaves the lamp locked, its settings untouched", async () => {
  const lamp = new ShowLamp();
  const before = JSON.stringify(lamp.stored);
  const u = updateUnlock(lamp, () => "pw");
  assert.equal(await u.unlock(), true);
  assert.equal(lamp.open, true);
  await u.lock();
  assert.equal(lamp.open, false);
  assert.equal(lamp.drops, 1);
  assert.equal(JSON.stringify(lamp.stored), before);
  await u.lock();
  assert.equal(lamp.drops, 1, "once");
});

test("restarted since: locked already, its connection stays", async () => {
  const lamp = new ShowLamp();
  const u = updateUnlock(lamp, () => "pw");
  await u.unlock();
  lamp.reconnect();
  await u.lock();
  assert.equal(lamp.open, false);
  assert.equal(lamp.drops, 0);
  // Unlocked again on the new connection (the second part): locked at the end too.
  await u.unlock();
  await u.lock();
  assert.equal(lamp.open, false);
  assert.equal(lamp.drops, 1);
});

test("the unlock's answer was lost, or the lamp doesn't say: locked all the same", async () => {
  const lamp = new ShowLamp();
  lamp.silent = true;
  const u = updateUnlock(lamp, () => "pw");
  await assert.rejects(u.unlock(), /timed out/);
  await u.lock();
  assert.equal(lamp.open, false);
});

test("the owner's own unlock is left alone, and so is a lamp in its updater or gone", async () => {
  const lamp = new ShowLamp();
  await lamp.kioskUnlock("pw");
  await updateUnlock(lamp, () => "pw").lock();
  assert.equal(lamp.open, true);
  assert.equal(lamp.drops, 0);
  for (const gone of [() => lamp.reconnect("loader"), () => (lamp.welcome = null)]) {
    lamp.reconnect();
    const u = updateUnlock(lamp, () => "pw");
    await u.unlock();
    gone();
    await u.lock();
    assert.equal(lamp.drops, 0);
  }
});

test("no password here, or a wrong one: not unlocked", async () => {
  const lamp = new ShowLamp();
  assert.equal(await updateUnlock(lamp, () => undefined).unlock(), false);
  assert.equal(await updateUnlock(lamp, () => "other").unlock(), false);
  assert.equal(lamp.open, false);
});

test("while unlocked for the update, the app's clock push leaves the lamp's time zone alone", async () => {
  const lamp = new ShowLamp();
  const u = updateUnlock(lamp, () => "pw");
  const sent: { tz?: string; unixMs?: number }[] = [];
  const clock = {
    welcome: { features: ["wall_clock"] },
    syncClock: async () => ({ offsetMs: 0, rttMs: 4 }),
    setWallClock: async (req: { tz?: string; unixMs?: number }) => (sent.push(req), {} as never),
  };
  const push = (): Promise<unknown> =>
    pushWallClock(clock, { zone: { tz: "EST5EDT,M3.2.0,M11.1.0", zone: "America/New_York", exact: true }, keepZone: () => unlockedForUpdate(lamp) });
  await push();
  await u.unlock();
  lamp.reconnect(); // the lamp restarts, and is unlocked again
  await u.unlock();
  await push();
  await u.lock();
  await push();
  assert.deepEqual(sent.map((r) => r.tz !== undefined), [true, false, true]);
  assert.ok(sent.every((r) => (r.unixMs ?? 0) > 0), "the time is still sent");
});
