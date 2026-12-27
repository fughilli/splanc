/**
 * A P4 lamp on firmware that may not come back from a restart with Ethernet on
 * (net/oldFirmware.ts): the sheet shown instead of sending such a change, and the card for
 * a lamp that already has these settings and hasn't restarted yet. Both lead to the
 * update, and the change the user was making carries on after it.
 */

import { Button, Sheet, toast } from "../kit";
import { appState } from "../app/state";
import type { LedMapperClient } from "../../net/client";
import { isOldP4Version, LampNeedsUpdateError, locksOut, P4_ALWAYS_REACHABLE, readSetup } from "../../net/oldFirmware";
import { deviceBoard, versionNumber } from "../../net/otaUpdate";
import type { FirmwareEntry, FirmwareIndex } from "../../flash/manifest";

const NO_UPDATE = "The update can't be loaded right now. Try again when this phone or computer is online.";

/** The newest released P4 firmware, if it has the fix. */
async function findFix(): Promise<{ index: FirmwareIndex; entry: FirmwareEntry } | null> {
  const [{ loadReleaseFirmwareIndex }, { newestForBoard }] = await Promise.all([
    import("../../flash/githubReleaseRepo"),
    import("../../flash/boardMatch"),
  ]);
  const index = await loadReleaseFirmwareIndex();
  const entry = index && newestForBoard(index.entries, "esp32p4");
  return index && entry && (versionNumber(entry.version ?? "") ?? 0) >= P4_ALWAYS_REACHABLE ? { index, entry } : null;
}

/** Buttons under each other, spaced like the rest of a sheet. */
export function buttonStack(...buttons: HTMLElement[]): HTMLElement {
  const el = document.createElement("div");
  el.className = "sheet-stack";
  el.append(...buttons);
  return el;
}

/** The Update button, or why there is none. `after` runs once the lamp is updated. */
function updateSlot(start: () => void, after?: () => Promise<string>): HTMLElement {
  const slot = document.createElement("div");
  slot.textContent = "Looking for the update…";
  void findFix()
    .catch(() => null)
    .then((fix) => {
      if (!fix) {
        slot.textContent = NO_UPDATE;
        return;
      }
      slot.replaceChildren(
        Button({
          label: "Update",
          variant: "primary",
          block: true,
          onClick: () => {
            start();
            void import("./flashSheet").then((m) => m.openFlashSheet({ install: fix, ...(after ? { after } : {}) }));
          },
        }),
      );
    });
  return slot;
}

/** True when `err` is the refusal: shows it with the update. `after` makes the change again
 * on the updated lamp and says what it did. */
export function offerUpdateFirst(err: unknown, after: () => Promise<string>): boolean {
  if (!(err instanceof LampNeedsUpdateError)) return false;
  const sheet = Sheet("Update this lamp first");
  const p = document.createElement("p");
  p.className = "flash-intro";
  p.textContent = err.message;
  sheet.body.append(
    p,
    buttonStack(
      updateSlot(() => sheet.close(), after),
      Button({ label: "Not now", variant: "quiet", block: true, onClick: () => sheet.close() }),
    ),
  );
  return true;
}

export async function ethernetOff(client: LedMapperClient): Promise<void> {
  const st = await client.getEthernetState();
  const now = await client.setEthernetConfig({ ...st.config, enabled: false });
  if (now.config.enabled) throw new Error("The lamp didn't turn Ethernet off.");
}

/** Filled with a warning when the connected lamp has settings it can't restart with;
 * stays empty otherwise. `name` where the screen doesn't already show the lamp's. */
export function restartRiskCard(client: LedMapperClient, opts: { name?: string; onChange?: () => void } = {}): HTMLElement {
  const slot = document.createElement("div");
  const version = versionNumber(client.welcome?.fwVersion ?? "");
  if (deviceBoard(client.welcome) !== "esp32p4" || !isOldP4Version(version)) return slot;
  void readSetup(client)
    .then((s) => {
      if (!locksOut(version, s)) return;
      const card = document.createElement("div");
      card.className = "k-card restart-risk-card";
      card.setAttribute("role", "alert");
      card.style.borderColor = "var(--warn)";
      card.style.marginBottom = "var(--sp-3)";
      const head = document.createElement("strong");
      head.textContent = `Update ${opts.name ?? "this lamp"} before it restarts`;
      const p = document.createElement("div");
      p.textContent =
        "With Ethernet on, you might not be able to reach it after a restart. " +
        "Don't unplug the lamp: update it now, or turn Ethernet off.";
      p.style.margin = "var(--sp-1) 0 var(--sp-2)";
      card.append(
        head,
        p,
        buttonStack(
          updateSlot(() => undefined),
          Button({
            label: "Turn Ethernet off",
            variant: "quiet",
            block: true,
            onClick: () =>
              void ethernetOff(client).then(
                () => {
                  slot.replaceChildren();
                  toast("Ethernet off");
                  opts.onChange?.();
                },
                () => toast("Couldn't turn Ethernet off", { error: true }),
              ),
          }),
        ),
      );
      slot.append(card);
    })
    .catch(() => undefined);
  return slot;
}

/** The connected client, for the cards. */
export function connectedLamp(): LedMapperClient | null {
  const c = appState.client;
  return c?.isConnected ? c : null;
}
