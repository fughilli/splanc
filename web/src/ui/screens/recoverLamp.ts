/**
 * "Bring the lamp back": what to do when a lamp's update was interrupted and the lamp can't be
 * reached. First over Bluetooth (bluetoothRescue.ts): newer updaters have it. An older one has
 * none and only joins its stored Wi-Fi, so when that network is gone, a network with the same name and password brings it back
 * (shown on a board with 1.19.5). An Android phone's own hotspot does it too, with the app on that
 * same phone and no internet (one model, Android 14). The app can't find the lamp there by itself,
 * and an iPhone's hotspot is untested: the text promises neither.
 */

import { appState } from "../app/state";
import { openScreen } from "../app/openScreen";
import { Button, Sheet } from "../kit";
import { deviceStore, type KnownDevice } from "../../store/deviceStore";
import { installId, passwordToOffer } from "../../store/lampRecovery";
import { savedNetworks } from "../../store/savedNetworks";
import { canRescueOverBluetooth, finishOverBluetooth } from "./bluetoothRescue";

export interface RecoverText {
  intro: string;
  bluetooth: string;
  noBluetooth: string;
  wifi: string;
  /** The numbered steps; the network's name and password go below `network`. */
  power: string;
  usual: string;
  network: string;
  hotspot: string;
  join: string;
  address: string;
  connect: string;
  after: string;
}

export function recoverText(lamp: Pick<KnownDevice, "label" | "unfinishedUpdate">): RecoverText {
  const version = lamp.unfinishedUpdate?.version;
  return {
    intro:
      `The update${version ? ` to ${version}` : ""} was interrupted. ${lamp.label} is probably waiting in its updater ` +
      "and can finish the update from there.",
    bluetooth:
      "The simplest way: stand next to the lamp and pick it from the Bluetooth list. This needs no Wi-Fi on the lamp. " +
      "Only newer updaters have Bluetooth: if the lamp is on and close by but not in the list, use the steps below.",
    noBluetooth:
      "Newer updaters can also finish over Bluetooth, which this browser doesn't have. Chrome or Edge on a computer or " +
      "an Android phone has it, and so does the Splanc app on an iPhone.",
    wifi: "Over the Wi-Fi network it already knows",
    power: "Switch the lamp on and leave it on.",
    usual:
      "If that Wi-Fi network still works, try to connect. If that doesn't help, wait 5 minutes and try again: " +
      "if the update hadn't really started yet, the lamp returns by itself in that time.",
    network:
      "If that network is gone, set up one with exactly the same name and password, for example on another router. " +
      "It has to be a 2.4 GHz network with WPA2 (or WPA2/WPA3, but not WPA3 alone).",
    hotspot:
      "An Android phone's hotspot can do it too: set its name and password in the hotspot settings. If it has no " +
      "internet, first open this app on the phone you'll use while it's still online, so that it has the new firmware.",
    join:
      "Connect this phone or computer to that network too, unless it's this phone's own hotspot. Allow the lamp about " +
      "two minutes to join.",
    address:
      "Look up the lamp's address: in the router's list of connected devices, or in the phone's hotspot settings (for " +
      "example under Manage devices). The lamp may be called Unknown there. An address looks like 192.168.1.20; leave " +
      "out a slash and what follows it.",
    connect:
      "Enter the address here. If the browser warns about the connection, choose Trust & connect, then Advanced and " +
      "Proceed. Then open the lamp under Devices and update it again: the update continues.",
    after: "When the lamp is back, set it up with your new Wi-Fi network. Only then switch the temporary one off.",
  };
}

export function openRecoverLamp(id: string): void {
  const lamp = deviceStore.get(id);
  if (!lamp) return;
  const sheet = Sheet(`Bring ${lamp.label} back`);
  const t = recoverText(lamp);
  const intro = document.createElement("p");
  intro.textContent = t.intro;

  const steps = document.createElement("ol");
  steps.className = "recover-steps";
  const step = (text: string, ...more: HTMLElement[]): void => {
    const li = document.createElement("li");
    const p = document.createElement("p");
    p.textContent = text;
    li.append(p, ...more);
    steps.append(li);
  };

  step(t.power);
  const bluetoothButton = (): HTMLElement =>
    Button({
      label: "Finish over Bluetooth",
      icon: "bluetooth",
      variant: "primary",
      block: true,
      onClick: () => finishOverBluetooth(id, () => sheet.close()),
    });
  const url = lamp.wssUrl.startsWith("ble:") ? lamp.lanUrl : lamp.wssUrl;
  step(
    t.usual,
    ...(url
      ? [Button({
          label: "Try to connect",
          icon: "plug",
          variant: "quiet",
          onClick: () => {
            sheet.close();
            appState.connect(url, lamp.label);
          },
        })]
      : []),
  );
  const hotspot = document.createElement("p");
  hotspot.textContent = t.hotspot;
  step(t.network, networkCard(lamp), hotspot);
  step(t.join);
  step(t.address);
  step(
    t.connect,
    Button({
      label: "Enter its address",
      variant: "quiet",
      onClick: () => {
        sheet.close();
        void openScreen(() => import("./addDevice"), (m) => m.openAddDevice("manual"));
      },
    }),
  );
  step(t.after);
  const viaBluetooth = document.createElement("p");
  const wifi = document.createElement("h3");
  wifi.textContent = t.wifi;
  const able = canRescueOverBluetooth();
  viaBluetooth.textContent = able ? t.bluetooth : t.noBluetooth;
  sheet.body.append(intro, viaBluetooth, ...(able ? [bluetoothButton()] : []), wifi, steps);
}

/** The network's name, and its password behind a Show button where this phone may show it. */
export function networkCard(lamp: KnownDevice): HTMLElement {
  const card = document.createElement("div");
  card.className = "k-card recover-network";
  const ssid = lamp.unfinishedUpdate?.ssid || lamp.wifiSetup?.ssid || "";
  card.append(row("Name", value(ssid || "The network the lamp was set up with")));
  // Asked for again at the press: the password itself is never put on the page before that.
  const offered = (): string | null => passwordToOffer(lamp.wifiSetup, ssid, savedNetworks.list(), installId());
  if (offered() === null) {
    card.append(row("Password", value("The one the lamp was set up with. If you changed it since, use the old one.")));
    return card;
  }
  const hidden = "••••••••";
  const text = value(hidden);
  let shown = false;
  const show = Button({
    label: "Show",
    variant: "quiet",
    onClick: () => {
      shown = !shown;
      text.textContent = shown ? (offered() ?? hidden) : hidden;
      const label = show.querySelector("span");
      if (label) label.textContent = shown ? "Hide" : "Show";
      show.setAttribute("aria-label", shown ? "Hide password" : "Show password");
    },
  });
  show.setAttribute("aria-label", "Show password");
  card.append(row("Password", text, show));
  return card;
}

function value(text: string): HTMLElement {
  const v = document.createElement("span");
  v.className = "recover-value";
  v.textContent = text;
  return v;
}

function row(label: string, ...content: HTMLElement[]): HTMLElement {
  const r = document.createElement("div");
  r.className = "recover-row";
  const l = document.createElement("span");
  l.className = "recover-label";
  l.textContent = label;
  r.append(l, ...content);
  return r;
}
