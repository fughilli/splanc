/**
 * `?demo=kiosk-visitor…`: the kiosk visitor screen (`#/kiosk`, loop/kiosk spec §3.6) with
 * a simulated kiosk v2 fixture "Lobby Lamp" (layout guard: tools/ui_layout/kiosk_scenarios.py).
 *
 *   kiosk-visitor          connected with a valid pass, loop "Evening" part 3 of 5
 *   kiosk-visitor-connect  not connected yet (the big Connect button)
 *   kiosk-visitor-ios      an iPhone browser: "Get the Splanc app"
 *   kiosk-visitor-desktop  a desktop browser without Bluetooth: "Scan this with your phone"
 *   kiosk-visitor-busy     the fixture is taken: "Someone else is playing"
 *   kiosk-visitor-refused  the QR's pass is out of date
 *   kiosk-visitor-nopass   an old QR without a pass, the lamp requires one
 *   kiosk-visitor-make     connected, the compiler stubbed (the layout guard opens "Make your own")
 */

import { appState } from "../ui/app/state";
import { deviceStore } from "../store/deviceStore";
import { LedMapperClient, ServerErrorReply } from "../net/client";
import { setConnectAttemptForDemo } from "../net/kioskSession";
import { setKioskPlatformOverride } from "../ui/screens/kioskVisitor";

const MANIFEST = new TextEncoder().encode(
  JSON.stringify([
    { name: "speed", slot: 0, width: 1, ui: { kind: "slider", min: 0, max: 2, step: 0 }, default: [0.6] },
    { name: "hue", slot: 1, width: 1, ui: { kind: "slider", min: 0, max: 1, step: 0 }, default: [0.55] },
    { name: "tint", slot: 2, width: 3, ui: { kind: "color" }, default: [0.4, 0.2, 1] },
  ]),
);

export function setupKioskVisitorDemo(kind: string): void {
  const variant = kind.slice("kiosk-visitor".length).replace(/^-/, "");
  if (variant === "ios") return setKioskPlatformOverride("ios-web");
  if (variant === "desktop") return setKioskPlatformOverride("desktop-nobt");
  setKioskPlatformOverride("ble");
  if (variant === "connect") return;
  if (variant === "busy") return setConnectAttemptForDemo({ state: "busy" });

  const dev = deviceStore.upsert("ble:demo-lobby", "Lobby Lamp");
  const client = new LedMapperClient(dev.wssUrl);
  Object.defineProperty(client, "isConnected", { configurable: true, get: () => true });
  const welcome = {
    type: "welcome",
    sessionId: "demo",
    deviceName: "Lobby Lamp",
    mac: "58:E6:C5:A1:B2:C3",
    features: ["effects", "decks", "crossfade", "kiosk", "kiosk_pass", "effect_store", "loop", "xf_ramp"],
    codeParams: { ledCount: 240 },
    brightness: 0.7,
    crossfade: 0,
  };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const status = {
    type: "kiosk_status",
    enabled: true,
    idleTimeoutS: 120,
    idleRemainingS: 0,
    attractActive: true,
    guestPassRequired: true,
    guestPassGen: 4,
    kioskEffectMask: 0b1110111,
    visitorAi: true,
    visitorOk: variant !== "nopass",
    loop: { loopId: 2, entryIndex: 2, nEntries: 5, effectId: "aurora", showingDeck: 0, endsInMs: 161_000 },
  };
  const names = ["Aurora", "Embers", "Ocean drift", "Private", "Fireflies", "Candy stripes", "Sunrise"];
  const ok = { type: "result_ready", mapId: "" };
  const c = client as unknown as Record<string, unknown>;
  c["kioskVisitorHello"] = async () => {
    if (variant === "refused") throw new ServerErrorReply("kiosk_bad_pass", "bad pass");
    return status;
  };
  c["getKioskStatus"] = async () => status;
  c["onKioskStatus"] = () => () => undefined;
  c["listStoredEffects"] = async () => ({
    type: "stored_effect_list",
    effects: names.map((n) => ({ effectId: n.toLowerCase().replace(/\s+/g, "-"), name: n })),
    capacity: 16,
  });
  c["getEffectUniforms"] = async (_id: unknown, deck = 0) => ({
    type: "effect_uniforms",
    effectId: "aurora",
    manifest: MANIFEST,
    current: [
      { slot: 0, value: [0.6] },
      { slot: 1, value: [0.55] },
      { slot: 2, value: [0.4, 0.2, 1] },
    ],
    deck,
    ...(variant === "many" ? { manifest: new Uint8Array(), current: [], unavailable: { fxbBytes: 0 } } : {}),
  });
  c["getLoops"] = async () => ({ type: "loop_state", loops: [{ id: 2, name: "Evening", nEntries: 5, cycleS: 600 }], now: status.loop });
  c["loadStoredEffect"] = async () => ok;
  c["submitEffect"] = async () => ok;
  c["setCrossfade"] = async () => welcome;
  c["setBrightness"] = async () => welcome;
  c["loopControl"] = async () => ({ type: "loop_state", loops: [], now: status.loop });
  c["setUniform"] = () => true;
  appState.setDemoConnection(client, { state: "connected", text: "connected", certUrl: null, error: null });
  setConnectAttemptForDemo({ state: "started", conn: { url: dev.wssUrl, label: "Lobby Lamp", known: false } });
}
