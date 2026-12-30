/**
 * "Forgot the password?": the way back into a lamp in kiosk mode without the phone that set
 * it up. Lamps that have it (KioskStatus.power_unlock) leave kiosk mode after being switched
 * off and on in a set rhythm; older ones, or with that turned off, need a USB cable.
 */

import { Button, Sheet } from "../kit";
import { POWER_UNLOCK_NOTES, POWER_UNLOCK_STEPS } from "../../net/kioskSetup";

const USB_TEXT = "Connect the lamp to a computer with a USB cable and run `kiosk off` on its serial console.";

/** The help itself. `powerUnlock`: KioskV2.powerUnlock. */
export function kioskHelp(powerUnlock: boolean | undefined): HTMLElement {
  const el = document.createElement("div");
  el.className = "ks-help";
  const p = (text: string): void => {
    const e = document.createElement("p");
    e.textContent = text;
    el.append(e);
  };
  if (!powerUnlock) {
    p(
      powerUnlock === undefined
        ? "This lamp's firmware can only leave kiosk mode over USB without its password."
        : "Leaving kiosk mode with the power switch is turned off on this lamp, so it takes a USB cable.",
    );
    p(USB_TEXT);
    return el;
  }
  p("You can turn kiosk mode off with the lamp's power switch or plug:");
  const list = (tag: "ol" | "ul", items: readonly string[]): void => {
    const l = document.createElement(tag);
    for (const t of items) {
      const li = document.createElement("li");
      li.textContent = t;
      l.append(li);
    }
    el.append(l);
  };
  list("ol", POWER_UNLOCK_STEPS);
  list("ul", POWER_UNLOCK_NOTES);
  return el;
}

/** The button that opens it in a sheet. */
export function kioskHelpButton(powerUnlock: () => boolean | undefined): HTMLButtonElement {
  return Button({
    label: "Forgot the password?",
    variant: "quiet",
    block: true,
    onClick: () => {
      const s = Sheet("Forgot the password?");
      s.body.append(kioskHelp(powerUnlock()));
    },
  });
}
