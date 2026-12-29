/**
 * The paired Splanc bridge in Devices: its own sheet (name, connection, software, Wi-Fi,
 * unpair) and pairing with the code on its screen. Its fixtures are in the devices list
 * like any other (deviceSheet.ts).
 */

import { bridgeHub, DEFAULT_RELAY, defaultName } from "../../net/bridgeHub";
import { PairError } from "../../net/bridgeLive";
import { Button, Field, IconButton, Sheet, SheetRow, confirmDialog } from "../kit";
import { openLibraryTextEditor } from "./libraryTextEditor";

/** The bridge's own state, for its row and its sheet. */
export function bridgeStatus(): { state: string; text: string } {
  switch (bridgeHub.state) {
    case "live":
      return { state: "connected", text: "connected" };
    case "offline":
      return { state: "offline", text: "Can't reach it" };
    case "revoked":
      return { state: "error", text: "Not paired any more" };
    default:
      return { state: "offline", text: "Looking for it…" };
  }
}

/** A bridge whose software can't pass a fixture's messages on yet. It doesn't ask for an update:
 * this app can be out before that software is. */
const OLDER_BRIDGE_TEXT =
  "Away from its Wi-Fi, control this bridge's fixtures under Live via bridge. They also work from here once the " +
  "bridge has software 1.20.0 or later. It shows updates on its own screen, under Updates.";

/** The way to the fixtures of such a bridge; null when they work like any other. */
export function liveViaBridgeButton(beforeLeave: () => void): HTMLElement | null {
  if (bridgeHub.passesFrames !== false) return null;
  return Button({
    label: "Open Live via bridge",
    icon: "bridge",
    variant: "quiet",
    onClick: () => {
      beforeLeave();
      location.hash = "#/bridge";
    },
  });
}

function para(text: string, cls = "device-stale-text"): HTMLElement {
  const p = document.createElement("p");
  p.className = cls;
  p.textContent = text;
  return p;
}

function section(...items: HTMLElement[]): HTMLElement {
  const s = document.createElement("div");
  s.className = "sheet-stack sheet-section";
  s.append(...items);
  return s;
}

export function openBridgeSheet(beforeLeave?: () => void): void {
  const release = bridgeHub.use();
  const sheet = Sheet(bridgeHub.title, {
    desktop: "details",
    onClose: () => {
      unsub();
      release();
    },
  });
  sheet.body.className = "sheet-stack device-summary bridge-sheet";
  sheet.subtitle.classList.add("sheet-status");
  sheet.subtitle.setAttribute("role", "status");
  const dot = document.createElement("span");
  dot.className = "device-dot";
  dot.setAttribute("aria-hidden", "true");
  const status = document.createElement("span");
  sheet.subtitle.append(dot, status);
  sheet.actions.append(
    IconButton("edit", {
      title: "Rename bridge",
      onClick: () =>
        openLibraryTextEditor("Rename bridge", "Name in this app", bridgeHub.title, async (name) => {
          if (name) bridgeHub.rename(name);
        }),
    }),
    IconButton("trash", { title: "Unpair bridge", className: "k-sheet-danger", onClick: () => void unpair() }),
  );

  async function unpair(): Promise<void> {
    const ok = await confirmDialog({
      title: "Unpair bridge",
      message: `Remove “${bridgeHub.title}” and its access from this app? To use it again, pair it with a new code.`,
      confirmLabel: "Unpair",
      danger: true,
    });
    if (!ok) return;
    sheet.close();
    await bridgeHub.unpair();
  }

  /** What the direct connection's last try said; null: not tried. */
  let tried: string | null = null;
  let shown = "";
  function render(): void {
    if (!bridgeHub.paired) {
      sheet.close();
      return;
    }
    const st = bridgeStatus();
    sheet.title.textContent = bridgeHub.title;
    dot.dataset["state"] = st.state;
    const text = st.text.charAt(0).toUpperCase() + st.text.slice(1);
    if (status.textContent !== text) status.textContent = text;
    // Only when something in it changed: a tap mustn't lose its button.
    const key = [bridgeHub.state, bridgeHub.passesFrames, bridgeHub.via, bridgeHub.version, bridgeHub.lanPage, tried].join("|");
    if (key === shown) return;
    shown = key;
    const parts: HTMLElement[] = [];
    if (bridgeHub.state === "revoked") {
      parts.push(
        para("This app's access was removed on the bridge. Pair it again with a new code."),
        Button({ label: "Pair again", icon: "link", block: true, onClick: () => (sheet.close(), openPairBridge()) }),
      );
    } else if (bridgeHub.state === "offline") {
      parts.push(
        para("Check that the bridge is on and online. Its fixtures keep playing, and this app reconnects by itself."),
      );
    }
    const outdated = bridgeHub.passesFrames === false;
    if (outdated) {
      const open = liveViaBridgeButton(() => {
        sheet.close();
        beforeLeave?.();
      });
      parts.push(para(OLDER_BRIDGE_TEXT), ...(open ? [open] : []));
    }
    if (bridgeHub.state === "live" && bridgeHub.via === "relay" && bridgeHub.lanPage) {
      const page = bridgeHub.lanPage;
      const go = Button({
        label: "Connect directly",
        icon: "wifi",
        block: true,
        variant: "quiet",
        onClick: () => {
          go.disabled = true;
          void bridgeHub.goDirect().then((ok) => {
            tried = ok ? null : "That didn't work. Trust the bridge first, and check that you're on its Wi-Fi.";
            shown = "";
            render();
          });
        },
      });
      const trust = Button({
        label: "Trust the bridge",
        icon: "check",
        block: true,
        variant: "quiet",
        onClick: () => window.open(page, "_blank", "noopener"),
      });
      parts.push(
        section(
          para("On the bridge's Wi-Fi? A direct connection reacts faster. This browser has to trust the bridge once."),
          trust,
          go,
          ...(tried ? [para(tried)] : []),
        ),
      );
    }
    const rows: HTMLElement[] = [];
    if (!outdated) {
      const v = bridgeHub.version;
      rows.push(para(`${v ? `Software ${v}. ` : ""}Updates are shown and installed on the bridge's own screen, under Updates.`));
    }
    rows.push(
      SheetRow({
        label: "Change its Wi-Fi",
        icon: "wifi",
        onClick: () => {
          sheet.close();
          beforeLeave?.();
          location.hash = "#/bridge/setup";
        },
      }),
    );
    parts.push(section(...rows));
    sheet.body.replaceChildren(...parts);
  }
  const unsub = bridgeHub.subscribe(render);
  render();
}

/** Pair with a bridge that is already on the network, by the code on its screen. */
export function openPairBridge(beforeLeave?: () => void): void {
  const sheet = Sheet("Pair a bridge", { desktop: "details" });
  sheet.body.className = "sheet-stack bridge-pair";
  const code = Field({ label: "Pairing code on the bridge's screen", placeholder: "ABCD-EFGH" });
  code.input.autocapitalize = "characters";
  code.input.autocomplete = "off";
  const name = Field({ label: "This device's name, as others at the bridge see it", value: defaultName() });
  const relay = Field({ label: "Relay", value: DEFAULT_RELAY });
  const adv = document.createElement("details");
  adv.className = "sheet-details";
  const sum = document.createElement("summary");
  sum.textContent = "Advanced";
  adv.append(sum, relay.el);
  const error = para("", "bridge-pair-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const go = Button({ label: "Pair", icon: "link", block: true, onClick: () => void pair() });
  async function pair(): Promise<void> {
    go.disabled = true;
    error.hidden = true;
    try {
      await bridgeHub.pair(code.input.value, name.input.value, relay.input.value);
      sheet.close();
    } catch (e) {
      error.textContent =
        e instanceof PairError
          ? e.code === "invalid_grant"
            ? "That code isn't valid (any more). Show a new one on the bridge and type it in."
            : `The bridge couldn't be paired: ${e.message}`
          : "No connection to the internet. Pairing needs it once.";
      error.hidden = false;
    } finally {
      go.disabled = false;
    }
  }
  code.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void pair();
  });
  const setup = Button({
    label: "Set up a new bridge",
    icon: "bridge",
    variant: "quiet",
    block: true,
    onClick: () => {
      sheet.close();
      beforeLeave?.();
      location.hash = "#/bridge/setup";
    },
  });
  sheet.body.append(
    para("A bridge connects this app to all fixtures on its Wi-Fi at once, from anywhere."),
    code.el,
    name.el,
    adv,
    error,
    go,
    section(para("Is the bridge not on your Wi-Fi yet?"), setup),
  );
}
