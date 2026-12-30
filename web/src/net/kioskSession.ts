/**
 * The visitor's connect attempt (`#/kiosk`): picking (the chooser / the iPhone scan),
 * started, cancelled, busy or failed. A module singleton, so the attempt outlives a
 * screen re-render and the "Make your own" sheet.
 */

import { connectKioskFixture, isChooserCancel, KioskBusyError, type KioskConnectOptions, type KioskConnection } from "./kioskConnect";
import type { KioskTarget } from "./kioskVisitor";

export type ConnectAttempt =
  | { state: "idle" }
  | { state: "picking" }
  | { state: "started"; conn: KioskConnection }
  | { state: "cancelled" }
  | { state: "busy" }
  | { state: "failed"; message: string };

let attempt: ConnectAttempt = { state: "idle" };
const listeners = new Set<() => void>();

export function connectAttempt(): ConnectAttempt {
  return attempt;
}
export function onConnectAttempt(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function set(a: ConnectAttempt): void {
  attempt = a;
  for (const fn of listeners) fn();
}
/** The demo seam (web/src/demo/kioskVisitorDemo.ts) puts the screen in a state. */
export function setConnectAttemptForDemo(a: ConnectAttempt): void {
  set(a);
}
/** Back to idle (a new visit, or the visitor left). */
export function resetConnectAttempt(): void {
  set({ state: "idle" });
}

/** The connect filter for a target: the exact name (the QR had `m`), the name prefix (a
 * mesh kiosk), or any kiosk fixture nearby (no target). */
export function connectOptionsFor(t: KioskTarget | null): KioskConnectOptions {
  if (!t) return { kioskMarker: true };
  return t.prefix ? { namePrefix: t.fixture } : { name: t.fixture };
}

/**
 * Start a fixture connect. Call SYNCHRONOUSLY from a click handler on the web (the
 * chooser needs the gesture): `connectKioskFixture` reaches `requestDevice` before its
 * first await.
 */
export function startKioskConnect(t: KioskTarget | null): Promise<void> {
  const p = connectKioskFixture(connectOptionsFor(t));
  set({ state: "picking" });
  return p.then(
    (conn) => set({ state: "started", conn }),
    (e: unknown) => {
      // The chooser dismissed, or the iPhone scan saw nothing (a fixture with a visitor
      // connected stops advertising): "not found", which may mean someone is playing.
      if (isChooserCancel(e) || (e instanceof Error && /^Couldn't find/.test(e.message))) set({ state: "cancelled" });
      else if (e instanceof KioskBusyError) set({ state: "busy" });
      else set({ state: "failed", message: e instanceof Error ? e.message : String(e) });
    },
  );
}
