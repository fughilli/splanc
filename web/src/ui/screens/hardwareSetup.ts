/**
 * Hardware Setup (FUG-123). A per-device surface for the LED strip's HARDWARE
 * wiring: which GPIO drives each output channel, the LED chip family (WS281x
 * today), and the wire color order (RGB / GRB / …).
 *
 * Color order is the tricky one — you can't read a strip's wiring, you have to
 * SEE it. The "check color order" flow forces the channel to identity RGB (so
 * the raw wire bytes reach the strip) and lights three short runs at the START
 * of the strip: N pixels intent-red, then N green, then N blue (N is picked next
 * to the button). Anchoring at index 0 keeps them visible no matter how many
 * LEDs are physically wired — the old "even thirds of the configured length"
 * lit the whole strip red when the strip was shorter than a third of that count.
 * Whatever the strip physically shows is a permutation of R/G/B; the user taps
 * the swatch (of the six) whose dots match what they see, and that permutation
 * IS the wire order. Committing it makes the same on-device pattern snap to a
 * correct R/G/B — instant confirmation.
 *
 * Each channel also records how many LEDs are wired to it. The channels form ONE
 * global LED index space in channel order (channel 0's LEDs first, then channel
 * 1's), which is what mapping and effects address — so a two-output fixture maps
 * as a single strip of n0 + n1 LEDs, and the device splits each frame across its
 * outputs at the channel boundary. The color-order probe is per channel: its
 * blocks start at THAT channel's first LED.
 *
 * The config round-trips through set_hardware_config; the device persists it to
 * NVS and replies hardware_config_state, and get_hardware_config hydrates this
 * page on open.
 */

import { Button, Card, Chip, confirmDialog, toast } from "../kit";
import { ANTENNA_CHOICES, antennaOf, antennaSwitchWarning, type RfAntenna } from "../../net/antenna";
import type { Router, Screen } from "../app/router";
import { appState } from "../app/state";
import {
  deviceStore,
  clampCaptureStride,
  DEFAULT_CAPTURE_STRIDE,
  MIN_CAPTURE_STRIDE,
  MAX_CAPTURE_STRIDE,
} from "../../store/deviceStore";
import { RequestTimeoutError } from "../../net/client";
import { prefs } from "../../store/prefs";
import {
  COLOR_ORDERS,
  type BoardCapabilitiesFlat,
  type ColorOrder,
  type GpioPinFlat,
  type HardwareChannel,
  type PinSafety,
} from "../../net/proto";
import type { ColorBlock } from "@ledmapper/protocol";
import { installHardwareSetupStyles } from "./hardwareSetup.css";
import { deviceHasPower } from "../../power/power";
import { wireFpsCeiling } from "../../net/ledWire";
import { openCurtainLayoutSheet } from "../../halloween/layoutSheet";
import { busyPins, capsFromWire, describeOutput, type EthernetCaps, type EthernetState } from "../../net/ethernet";
import {
  addOutputCard,
  ethernetCard,
  networkChannels,
  outputCard,
  resetNetworkSection,
  type NetworkDeps,
} from "./hardwareSetupNetwork";

/** Network output channels (WLED over DDP, docs/design/p4-ethernet-ddp.md)
 * report this LED type and have no GPIO. */
const NET_LED_TYPE = "ddp";
const isNet = (c: HardwareChannel): boolean => c.ledType === NET_LED_TYPE;

// Output-capable C6 GPIOs for LED data, grouped by how safe they are to use.
// Categories + caveats follow the ESP32-C6 SuperMini pinout published at
// espboards.dev/esp32/esp32-c6-super-mini: "Recommended" is that page's exact
// no-caveat set; every other pin is OVERLOADED — usable for WS281x data (the GPIO
// matrix routes RMT anywhere) but with a caveat, so picking one pops a confirm.
// The device also range-checks; a currently-configured pin that's off this list is
// still shown (see gpioGroups) so hydration always has a matching option.
interface GpioGroup {
  label: string;
  gpios: number[];
  /** Non-null → picking any pin in this group needs a confirm; text explains why. */
  caution?: (gpio: number) => string;
}

// The four JTAG debug pins (MTMS/MTDI/MTCK/MTDO) that also carry internal-flash
// clock/data on internal-flash C6 SuperMini models (espboards.dev, above).
const JTAG_FLASH: Record<number, { sig: string; flash: string }> = {
  4: { sig: "MTMS", flash: "flash data" },
  5: { sig: "MTDI", flash: "flash data" },
  6: { sig: "MTCK", flash: "flash clock" },
  7: { sig: "MTDO", flash: "flash data" },
};

const GPIO_GROUPS: GpioGroup[] = [
  // espboards.dev's "safe/general-purpose (no caveats)" list, plus 10/11 — plain
  // C6 GPIOs with no strapping/flash/USB/JTAG role (just not enumerated on that
  // page). NOTE: 6/7 were wrongly here before — they're JTAG/flash pins (below).
  // This whole catalog is a FALLBACK; a board that reports its pin config over RPC
  // should override it (see hardware_config_state / TODO board-capabilities).
  { label: "Recommended", gpios: [0, 1, 2, 3, 10, 11, 14, 20, 21, 22, 23] },
  {
    label: "JTAG / internal-flash — use with care",
    gpios: [4, 5, 6, 7],
    caution: (g) => {
      const { sig, flash } = JTAG_FLASH[g] ?? { sig: `IO${g}`, flash: "flash data" };
      return (
        `GPIO ${g} (${sig}) is a JTAG debug pin and carries ${flash} on internal-flash ` +
        `C6 SuperMini models. Using it for LED data disables JTAG debugging and, on those ` +
        `boards, will disrupt the internal flash — only pick it if your board doesn't ` +
        `route flash to this pin.`
      );
    },
  },
  {
    label: "Boot strapping — use with care",
    gpios: [8, 9, 15],
    caution: (g) =>
      `GPIO ${g} is an ESP32-C6 boot strapping pin (boot mode / download mode / JTAG ` +
      `source). It's sampled at reset, so whatever is wired to it can stop the board ` +
      `booting normally. Usable for LED data once booted, but wire it with care.`,
  },
  {
    label: "USB-Serial-JTAG — use with care",
    gpios: [12, 13],
    caution: (g) =>
      `GPIO ${g} is the C6's built-in USB-Serial-JTAG line. Driving it for LED data ` +
      `gives up USB flashing and serial monitoring over that port until the pin is freed.`,
  },
  {
    label: "Internal SPI flash — avoid",
    gpios: [18, 19],
    caution: (g) =>
      `GPIO ${g} (${g === 18 ? "FSPIQ" : "FSPID"}) is connected to the C6 SuperMini's ` +
      `internal SPI flash. Driving it will disrupt flash operations and very likely hang ` +
      `or corrupt the board — avoid it.`,
  },
];

// Fallback LED driver modes when the board reports none (only WS281x today).
const LED_TYPES: Array<{ value: string; label: string }> = [{ value: "ws281x", label: "WS281x" }];

// The GPIO picker + LED-type list are driven by a PinCatalog. It comes from the
// board itself when the firmware reports BoardCapabilities (hardware_config_state
// .board); older firmware that reports none falls back to FALLBACK_CATALOG below.
interface PinCatalog {
  /** Ordered optgroups for the dropdown. */
  groups: Array<{ label: string; gpios: number[] }>;
  /** Confirm text for a pin, or undefined when it needs no confirmation. */
  caution: (gpio: number) => string | undefined;
  /** LED driver-mode options for the LED-type dropdown. */
  ledTypes: Array<{ value: string; label: string }>;
}

// The built-in fallback, from the hardcoded ESP32-C6 SuperMini catalog above.
const FALLBACK_CATALOG: PinCatalog = {
  groups: GPIO_GROUPS.map((g) => ({ label: g.label, gpios: g.gpios })),
  caution: (gpio) => {
    for (const grp of GPIO_GROUPS) {
      if (grp.gpios.includes(gpio)) return grp.caution?.(gpio);
    }
    return undefined;
  },
  ledTypes: LED_TYPES,
};

// PinSafety (proto enum name) -> dropdown group. UNSPECIFIED is treated as
// recommended (a board that lists a pin without tagging it isn't flagging risk);
// any unknown value is treated as caution, the safe default.
const CAUTION_GROUP = { order: 1, label: "Use with care" };
const SAFETY_GROUP: Record<string, { order: number; label: string }> = {
  PIN_SAFETY_RECOMMENDED: { order: 0, label: "Recommended" },
  PIN_SAFETY_UNSPECIFIED: { order: 0, label: "Recommended" },
  PIN_SAFETY_CAUTION: CAUTION_GROUP,
  PIN_SAFETY_AVOID: { order: 2, label: "Avoid" },
};

function pinNeedsConfirm(safety: PinSafety): boolean {
  return safety === "PIN_SAFETY_CAUTION" || safety === "PIN_SAFETY_AVOID";
}

/** App-supplied default wording when a reported pin carries no board-specific note. */
function defaultCaution(safety: PinSafety, gpio: number): string {
  if (safety === "PIN_SAFETY_AVOID") {
    return (
      `GPIO ${gpio} is unsafe to drive on this board — it can hang or corrupt it. ` +
      `Only use it if you know your board wiring differs.`
    );
  }
  return `GPIO ${gpio} is an overloaded pin on this board — use it with care.`;
}

/** Build a catalog from the board's reported capabilities (grouped by safety;
 * the per-pin note drives the confirm text, falling back to default wording). */
function boardCatalog(caps: BoardCapabilitiesFlat): PinCatalog {
  const buckets = new Map<string, { order: number; gpios: number[] }>();
  const byGpio = new Map<number, GpioPinFlat>();
  for (const p of caps.gpioPins) {
    byGpio.set(p.gpio, p);
    const grp = SAFETY_GROUP[p.safety] ?? CAUTION_GROUP;
    const bucket = buckets.get(grp.label) ?? { order: grp.order, gpios: [] };
    bucket.gpios.push(p.gpio);
    buckets.set(grp.label, bucket);
  }
  const groups = [...buckets.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([label, b]) => ({ label, gpios: [...b.gpios].sort((x, y) => x - y) }));
  const ledTypes = caps.ledModes.length
    ? caps.ledModes.map((m) => ({ value: m.id, label: m.label }))
    : LED_TYPES;
  return {
    groups,
    caution: (gpio) => {
      const p = byGpio.get(gpio);
      if (!p || !pinNeedsConfirm(p.safety)) return undefined;
      return p.note.length > 0 ? p.note : defaultCaution(p.safety, gpio);
    },
    ledTypes,
  };
}

/** Groups for the dropdown; a device pin that's off the catalog gets its own
 * "Current" group up top so hydration always has a matching (selectable) option. */
function gpioGroupsFor(cat: PinCatalog, current: number): Array<{ label: string; gpios: number[] }> {
  const known = cat.groups.some((g) => g.gpios.includes(current));
  const groups = cat.groups.map((g) => ({ label: g.label, gpios: g.gpios }));
  if (!known) groups.unshift({ label: "Current", gpios: [current] });
  return groups;
}

// Per-logical-channel dot colors for the color-order swatches (matches the
// color-correction screen's channel palette).
const COLOR_HEX: Record<string, string> = { R: "#ff5d5d", G: "#57d16a", B: "#5d8bff" };

// Pixel-run lengths offered next to "Check color order": N pixels of each
// primary. Anchored at the strip start, so N up to this max stays visible on a
// short strip (needs 3·N LEDs to show all three runs).
const TEST_COUNTS = [1, 2, 3, 5, 10];

export function HardwareSetupScreen(_router: Router): Screen {
  installHardwareSetupStyles();

  const deviceId = deviceStore.activeId();
  const dev = deviceId ? deviceStore.get(deviceId) : null;

  // Local mirror of the device's per-channel config, hydrated from
  // get_hardware_config on mount and updated as the user edits (each edit
  // round-trips a fresh hardware_config_state).
  let channels: HardwareChannel[] = [];
  // The board's reported capabilities (pin catalog + LED modes), captured from
  // hardware_config_state; null until hydrated or on firmware that reports none.
  let boardCaps: BoardCapabilitiesFlat | null = null;
  // The board's RF antenna switch (a XIAO ESP32-C6), null when it has none.
  let antenna: RfAntenna | null = null;
  let antennaBusy = false;
  // Outcome of the last get_hardware_config round-trip, so the empty-state note
  // can tell apart (a) not connected, (b) the firmware answered but reports no
  // channels, and (c) the firmware never answered — the tell-tale of firmware too
  // old for the hw-config protocol (pre-#102) or a mis-flashed image. Matching
  // c6/c3 firmware always reports >= 1 channel, so "no reply" is never a genuine
  // zero-channel device here (see the re-investigation in the PR).
  type ConfigState = "loading" | "ok" | "empty" | "no-reply" | "disconnected";
  let configState: ConfigState = "disconnected";
  // Which channel's color-order test is currently painting the strip (null = none).
  let activeTest: number | null = null;
  // While a test is active: the order the user tapped and is now confirming (the
  // strip previews it applied), or null during the raw identify phase.
  let pendingOrder: ColorOrder | null = null;
  // How many pixels of each primary the color-order test lights (see TEST_COUNTS).
  let testCount = 3;
  // The P4's Ethernet (null when the board has none or it hasn't answered yet).
  let ethState: EthernetState | null = null;
  const ethCaps = (): EthernetCaps | null => capsFromWire(boardCaps?.ethernet);
  // Pins the enabled Ethernet takes: shown as unavailable in the strip pin pickers.
  const ethBusy = (): number[] => (ethState ? busyPins(ethState.config, ethCaps()) : []);

  // Active pin/LED-type catalog: the board's own when it reports one, else the
  // built-in SuperMini fallback.
  const catalog = (): PinCatalog =>
    boardCaps && boardCaps.gpioPins.length > 0 ? boardCatalog(boardCaps) : FALLBACK_CATALOG;

  const el = document.createElement("div");
  el.className = "screen screen--hw";

  const head = document.createElement("h1");
  head.className = "screen-headline";
  head.textContent = "Hardware Setup";
  const sub = document.createElement("p");
  sub.className = "screen-sub";
  sub.textContent = dev
    ? `LED wiring for ${dev.label}. Saved on the device.`
    : "LED wiring for the strip. Connect a device to configure.";
  el.append(head, sub);

  const body = document.createElement("div");
  el.append(body);

  // -- device round-trips ---------------------------------------------------

  function connectedClient(): NonNullable<typeof appState.client> | null {
    const c = appState.client;
    if (!c?.isConnected) {
      toast("Connect a device first", { error: true });
      return null;
    }
    return c;
  }

  /** Three short R/G/B runs at the START of the strip (N = testCount pixels
   * each), for the color-order check. Anchored at index 0 — NOT scaled to the
   * configured length — so they stay visible on a strip shorter than the
   * configured max (the old thirds-of-ledCount lit the whole strip red then). */
  function testBlocks(): ColorBlock[] {
    const n = Math.max(1, testCount);
    return [
      { start: 0, count: n, rgb: [1, 0, 0] },
      { start: n, count: n, rgb: [0, 1, 0] },
      { start: 2 * n, count: n, rgb: [0, 0, 1] },
    ];
  }

  /** Pull the device's current per-channel config into `channels` + repaint. */
  async function hydrate(): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) {
      configState = "disconnected";
      render();
      return;
    }
    configState = "loading";
    render();
    try {
      const st = await c.getHardwareConfig();
      channels = st.channels.map((x) => ({ ...x }));
      boardCaps = st.board ?? null;
      antenna = antennaOf(st);
      configState = channels.length > 0 ? "ok" : "empty";
      render();
      if (ethCaps()) {
        try {
          ethState = await c.getEthernetState();
        } catch {
          ethState = null;
        }
        render();
      }
    } catch (err) {
      // The firmware didn't answer get_hardware_config. A RequestTimeoutError
      // (it never replied) is the classic signature of firmware too old to know
      // the request (pre-#102) or a mis-flashed image; any other rejection while
      // still connected is treated the same. If we simply lost the link, fall
      // back to the connect prompt.
      channels = [];
      configState = c.isConnected || err instanceof RequestTimeoutError ? "no-reply" : "disconnected";
      render();
    }
  }

  async function setGpio(ch: number, gpio: number): Promise<void> {
    const c = connectedClient();
    if (!c) return;
    try {
      const st = await c.setHardwareConfig({ channel: ch, gpio, commit: true });
      channels = st.channels.map((x) => ({ ...x }));
      if (st.board) boardCaps = st.board;
      render();
      toast(`Channel ${ch} → GPIO ${gpio}`);
    } catch {
      toast("Failed to set GPIO", { error: true });
    }
  }

  /** Total LEDs across the configured channels (the mapping strip length). */
  function totalLeds(): number {
    return channels.reduce((sum, x) => sum + Math.max(0, x.ledCount || 0), 0);
  }

  async function setLedCount(ch: number, ledCount: number): Promise<boolean> {
    const c = connectedClient();
    if (!c) return false;
    try {
      const st = await c.setHardwareConfig({ channel: ch, ledCount, commit: true });
      channels = st.channels.map((x) => ({ ...x }));
      if (st.board) boardCaps = st.board;
      // The next "New map" should cover every channel's LEDs.
      const total = totalLeds();
      if (total > 0) prefs.setCaptureLedCount(total);
      render();
      toast(
        st.rebootRequired
          ? `Channel ${ch} → ${ledCount} LEDs. The device is restarting to make room for them; it reconnects in a few seconds.`
          : ledCount > 0
            ? `Channel ${ch} → ${ledCount} LEDs`
            : `Channel ${ch} LED count cleared`,
      );
      return true;
    } catch {
      toast("Failed to set LED count", { error: true });
      return false;
    }
  }

  async function setLedType(ch: number, ledType: string): Promise<void> {
    const c = connectedClient();
    if (!c) return;
    try {
      const st = await c.setHardwareConfig({ channel: ch, ledType, commit: true });
      channels = st.channels.map((x) => ({ ...x }));
      if (st.board) boardCaps = st.board;
      render();
      toast(`LED type set to ${ledType}`);
    } catch {
      toast("Failed to set LED type", { error: true });
    }
  }

  async function startTest(ch: number): Promise<void> {
    const c = connectedClient();
    if (!c) return;
    try {
      // Identify phase: drive the probe with identity "RGB" so the raw wire bytes
      // (255,0,0)/(0,255,0)/(0,0,255) reach the strip unpermuted and the user sees
      // its true wire order. The probe carries its own order — the committed
      // hardware config is never touched.
      await c.setCountingPattern(testBlocks(), ch, "RGB");
      activeTest = ch;
      pendingOrder = null;
      render();
    } catch {
      toast("Couldn't start the color test", { error: true });
    }
  }

  async function pickOrder(ch: number, order: ColorOrder): Promise<void> {
    const c = connectedClient();
    if (!c) return;
    try {
      // PREVIEW the picked order on the probe only — the committed hardware config
      // is untouched until the user confirms. The probe now reorders through the
      // candidate, so a correct pick snaps the strip to red / green / blue.
      await c.setCountingPattern(testBlocks(), ch, order);
      pendingOrder = order;
      render();
    } catch {
      toast("Failed to set color order", { error: true });
    }
  }

  /** Confirm phase → "Yes": persist the previewed order to flash and end the test. */
  async function confirmOrder(ch: number): Promise<void> {
    const c = connectedClient();
    if (!c || pendingOrder === null) return;
    const order = pendingOrder;
    try {
      const st = await c.setHardwareConfig({ channel: ch, colorOrder: order, commit: true });
      channels = st.channels.map((x) => ({ ...x }));
    } catch {
      toast("Failed to set color order", { error: true });
      return;
    }
    toast(`Color order set to ${order}`);
    await stopTest(ch);
  }

  /** Confirm phase → "No": drop the preview, drive the probe raw again (identity)
   * so the strip shows the true wire colors, and reopen the swatch picker. */
  async function rePick(ch: number): Promise<void> {
    const c = connectedClient();
    if (!c) return;
    try {
      await c.setCountingPattern(testBlocks(), ch, "RGB");
      pendingOrder = null;
      render();
    } catch {
      toast("Couldn't restart the color test", { error: true });
    }
  }

  async function stopTest(ch: number): Promise<void> {
    activeTest = null;
    pendingOrder = null;
    const c = appState.client;
    if (c?.isConnected) {
      try {
        // Just clear the probe. Nothing to restore: the test drives the probe's
        // own wire order and never touches the committed hardware config.
        await c.setCountingPattern([], ch);
      } catch {
        /* best-effort cleanup */
      }
    }
    render();
  }

  // -- rendering ------------------------------------------------------------

  /** The network-output hooks, or null on a board without network channels. */
  function netDeps(): NetworkDeps | null {
    const netChannels = boardCaps?.netChannels ?? 0;
    if (netChannels <= 0) return null;
    return {
      client: connectedClient,
      caps: ethCaps(),
      netChannels,
      state: ethState,
      channels,
      maxLeds: boardCaps?.maxLeds ?? 0,
      setLedCount,
      onState: (st) => {
        ethState = st;
        render();
      },
      rerender: render,
      captureModeRow,
      appendColorOrder,
    };
  }

  // Unused strips on a board with network outputs fold to one line until opened.
  const openStrips = new Set<number>();

  function render(): void {
    const parts: HTMLElement[] = [];
    if (channels.length === 0) parts.push(emptyNote());
    else {
      const net = netDeps();
      parts.push(outputsGroup(net));
      for (const x of channels.filter((c) => !isNet(c))) {
        const folded =
          net !== null && (x.ledCount || 0) === 0 && activeTest !== x.channel && !openStrips.has(x.channel);
        parts.push(folded ? foldedStripCard(x) : channelCard(x));
      }
      if (net) {
        parts.push(...networkChannels(net).map((ch) => outputCard(net, ch)));
        parts.push(addOutputCard(net));
        const eth = ethernetCard(net);
        if (eth) parts.push(eth);
      }
    }
    const ag = antennaGroup();
    if (ag) parts.push(ag);
    const ts = touchGroup();
    if (ts) parts.push(ts);
    // The per-device stride is local (persisted with the device), so surface it
    // whenever a device is selected — even if its firmware didn't report channels.
    const sg = strideGroup();
    if (sg) parts.push(sg);
    body.replaceChildren(...parts);
  }

  /** Switch the radio between the on-board antenna and the U.FL (a XIAO ESP32-C6).
   * The firmware reverts the change unless another message reaches it within 30 s,
   * so after switching the app asks for the config again: that both confirms the new
   * antenna and shows the link survived. */
  async function setAntenna(to: RfAntenna): Promise<void> {
    if (antennaBusy || to === antenna) return;
    if (!(await confirmDialog({ title: "Change antenna", message: antennaSwitchWarning(to), confirmLabel: "Switch" }))) {
      return;
    }
    const c = connectedClient();
    if (!c) return;
    antennaBusy = true;
    render();
    try {
      await c.setHardwareConfig({ rfAntenna: to });
      let confirmed = false;
      for (let i = 0; i < 4 && !confirmed; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        try {
          const st = await c.getHardwareConfig();
          antenna = antennaOf(st);
          confirmed = antenna === to;
        } catch {
          /* the link may be re-settling on the new antenna: try again */
        }
      }
      toast(
        confirmed
          ? `Antenna: ${ANTENNA_CHOICES.find((a) => a.id === to)?.label ?? to}`
          : "The lamp didn't answer on that antenna; it switches back by itself within 30 seconds.",
        { error: !confirmed },
      );
    } catch (err) {
      toast(`Antenna change failed: ${err instanceof Error ? err.message : String(err)}`, { error: true });
    } finally {
      antennaBusy = false;
      render();
    }
  }

  function antennaGroup(): HTMLElement | null {
    if (configState !== "ok" || antenna === null) return null;
    const g = group("Antenna");
    g.classList.add("hw-antenna");
    const hint = document.createElement("div");
    hint.className = "hw-hint";
    hint.textContent =
      "This board has an antenna switch: its own ceramic antenna, or the U.FL connector for an " +
      "external antenna or cable. Saved on the device.";
    const actions = document.createElement("div");
    actions.className = "hw-test-actions";
    for (const a of ANTENNA_CHOICES) {
      const chip = Chip({ label: a.label, on: antenna === a.id, onClick: () => void setAntenna(a.id) });
      chip.title = a.hint;
      chip.disabled = antennaBusy;
      actions.append(chip);
    }
    g.append(hint, actions);
    return g;
  }

  /** A way to the Sensors page (lamp power: a touch sensor toggles the lamp). */
  function touchGroup(): HTMLElement | null {
    if (configState !== "ok" || !deviceHasPower(appState.client?.welcome)) return null;
    const g = group("Sensors");
    const hint = document.createElement("div");
    hint.className = "hw-hint";
    hint.textContent =
      "A touch sensor under the lid (TTP223) or another sensor module is set up on its own page, with the agent or a form, and tested live there.";
    const actions = document.createElement("div");
    actions.className = "hw-test-actions";
    actions.append(Button({ label: "Set up a sensor", variant: "quiet", onClick: () => (location.hash = "#/sensors") }));
    g.append(hint, actions);
    return g;
  }

  /** An unused GPIO strip on a board that also drives network outputs. */
  function foldedStripCard(cfg: HardwareChannel): HTMLElement {
    const g = group(`Channel ${cfg.channel} · GPIO ${cfg.gpio} strip`);
    const r = document.createElement("div");
    r.className = "hw-test-actions";
    const note = document.createElement("span");
    note.className = "hw-row-hint";
    note.textContent = "Not used (no LEDs set).";
    r.append(
      note,
      Button({
        label: "Set up",
        variant: "quiet",
        onClick: () => {
          openStrips.add(cfg.channel);
          render();
        },
      }),
    );
    g.append(r);
    return g;
  }

  /** The empty-state note, worded by why there are no channels. Matching c6/c3
   * firmware always reports >= 1 channel (it seeds two from NVS at boot), so a
   * connected device with no channels means either the firmware never answered
   * (too old for the protocol / mis-flashed) or it answered with an empty set. */
  function emptyNote(): HTMLElement {
    const note = document.createElement("div");
    note.className = "hw-hint";
    if (configState === "loading") {
      note.textContent = "Reading hardware config…";
      return note;
    }
    if (configState === "no-reply") {
      note.textContent =
        "This device didn't report a hardware config. " +
        firmwareOutdatedPhrase() +
        " Update it to configure GPIO and color order.";
      const build = firmwareBuildLine();
      if (build) {
        const small = document.createElement("div");
        small.className = "hw-row-hint";
        small.textContent = build;
        note.append(small);
      }
      return note;
    }
    if (configState === "empty") {
      note.textContent =
        "This device reports no configurable LED channels. " +
        "There's nothing to set up here for this device.";
      return note;
    }
    note.textContent = "Connect a device to configure its LED GPIO, type, and color order.";
    return note;
  }

  /** Version-aware clause: the welcome carries the firmware build, so say plainly
   * that it looks out of date (and, when the build info is absent, that the
   * firmware predates it — an even older build). */
  function firmwareOutdatedPhrase(): string {
    const w = appState.client?.welcome;
    if (w && !w.fwVersion && !w.fwGitCommit) {
      return "Its firmware predates hardware-config support (it reports no build info) — it's out of date.";
    }
    return "Its firmware is likely out of date for the hardware-config protocol.";
  }

  /** "Firmware: <version> (<short-commit>)" from the welcome, or "" if unknown. */
  function firmwareBuildLine(): string {
    const w = appState.client?.welcome;
    if (!w) return "";
    const ver = w.fwVersion || "";
    const commit = w.fwGitCommit ? w.fwGitCommit.slice(0, 7) + (w.fwGitDirty ? "-dirty" : "") : "";
    if (ver && commit) return `Firmware: ${ver} (${commit})`;
    if (ver) return `Firmware: ${ver}`;
    if (commit) return `Firmware: ${commit}`;
    return "";
  }

  /** Per-device diffuse-capture stride (Hardware Setup owns it — it tracks this
   * fixture's LED pitch/diffuser). Persisted on the device record and reused on
   * every re-map. Shown whenever a device is selected. */
  function strideGroup(): HTMLElement | null {
    if (!deviceId) return null;
    const g = group("Diffuse capture");
    const current = deviceStore.getCaptureStride(deviceId) ?? DEFAULT_CAPTURE_STRIDE;
    const input = document.createElement("input");
    input.type = "number";
    input.className = "hw-select";
    input.min = String(MIN_CAPTURE_STRIDE);
    input.max = String(MAX_CAPTURE_STRIDE);
    input.step = "1";
    input.value = String(current);
    input.addEventListener("change", () => {
      const v = clampCaptureStride(input.value) ?? DEFAULT_CAPTURE_STRIDE;
      deviceStore.setCaptureStride(deviceId, v);
      input.value = String(v);
      toast(`Diffuse stride set to ${v}`);
    });
    g.append(
      row(
        "Stride length",
        "For diffused fixtures: light every Nth LED per capture phase so adjacent " +
          "spots don't bleed together. Saved on this device and reused when you re-map.",
        input,
      ),
    );
    return g;
  }

  /** Per-channel capture mode (capture/channelCapture.ts): "Default" keeps the
   * device-wide behaviour below (Diffuse capture + Behavior Settings); Regular
   * codes every LED of this channel at once; Strided lights every Nth with the
   * diffuse detector. A fixture with a dense curtain on one channel and a
   * diffused rope on another sets one of each and maps both in one capture.
   * Stored in the app with this device (not on the device). */
  function captureModeRow(channel: number): HTMLElement | null {
    if (!deviceId) return null;
    const cur = deviceStore.getChannelCaptures(deviceId)?.[channel] ?? null;
    const wrap = document.createElement("div");
    wrap.className = "hw-capture-mode";
    wrap.style.display = "flex";
    wrap.style.gap = "6px";
    wrap.style.alignItems = "center";
    const strideIn = document.createElement("input");
    strideIn.type = "number";
    strideIn.className = "hw-select";
    strideIn.min = "2";
    strideIn.max = String(MAX_CAPTURE_STRIDE);
    strideIn.step = "1";
    strideIn.style.width = "4.5em";
    strideIn.title = "Stride: light every Nth LED per phase";
    strideIn.value = String(cur?.mode === "strided" ? cur.stride : (deviceStore.getCaptureStride(deviceId) ?? DEFAULT_CAPTURE_STRIDE));
    strideIn.style.display = cur?.mode === "strided" ? "" : "none";
    const save = (mode: string): void => {
      if (mode === "regular") deviceStore.setChannelCapture(deviceId, channel, { mode: "regular", stride: 1 });
      else if (mode === "strided") {
        const v = Math.max(2, clampCaptureStride(strideIn.value) ?? DEFAULT_CAPTURE_STRIDE);
        strideIn.value = String(v);
        deviceStore.setChannelCapture(deviceId, channel, { mode: "strided", stride: v });
      } else deviceStore.setChannelCapture(deviceId, channel, undefined);
      strideIn.style.display = mode === "strided" ? "" : "none";
    };
    const modeSel = select(
      [
        { value: "", label: "Default" },
        { value: "regular", label: "Regular" },
        { value: "strided", label: "Strided" },
      ],
      cur?.mode ?? "",
      (v) => {
        save(v);
        toast(
          v === ""
            ? `Channel ${channel}: device-wide capture settings`
            : v === "regular"
              ? `Channel ${channel}: regular capture (every LED)`
              : `Channel ${channel}: strided capture, every ${strideIn.value}th LED`,
        );
      },
    );
    strideIn.addEventListener("change", () => save("strided"));
    wrap.append(modeSel, strideIn);
    return row(
      "Capture",
      "How mapping codes this channel: Regular lights every LED (dense strings, curtains); " +
        "Strided lights every Nth so diffused spots (rope light) don't blur, and the LEDs " +
        "between are interpolated along this channel. Default = the device-wide setting.",
      wrap,
    );
  }

  /** How the channels' LEDs combine into the one strip mapping + effects use. */
  /** Every output in LED order: what drives each range of the one strip that
   * mapping and effects address. */
  function outputsGroup(net: NetworkDeps | null): HTMLElement {
    const g = group("Outputs");
    const max = boardCaps?.maxLeds ?? 0;
    const perChannel = boardCaps?.maxLedsPerChannel ?? 0;
    // Every channel in use, in order: the strips, then network channels with a
    // target or LEDs.
    const ids = new Set<number>(channels.map((c) => c.channel));
    if (net) for (const ch of networkChannels(net)) ids.add(ch);
    let start = 0;
    let total = 0;
    for (const ch of [...ids].sort((a, b) => a - b)) {
      const cfg = channels.find((c) => c.channel === ch);
      const n = Math.max(0, cfg?.ledCount ?? 0);
      const isNetCh = cfg ? isNet(cfg) : true;
      if (!isNetCh && n === 0 && net) continue; // an unused strip on a networked board
      const out = ethState?.outputs.find((o) => o.channel === ch);
      const what = isNetCh
        ? out
          ? `${out.name ? `${out.name}: ` : ""}${describeOutput(out, n)}`
          : "network output, no controller set"
        : `GPIO ${cfg?.gpio} strip, ${cfg?.colorOrder}`;
      const line = document.createElement("div");
      line.className = "hw-row";
      const label = document.createElement("div");
      label.className = "hw-row-label";
      const name = document.createElement("div");
      name.className = "hw-row-name";
      name.textContent = n > 0 ? `LEDs ${start}–${start + n - 1}` : "No LEDs set";
      const hint = document.createElement("div");
      hint.className = "hw-row-hint";
      hint.textContent = `Channel ${ch} · ${what}`;
      label.append(name, hint);
      line.append(label);
      g.append(line);
      start += n;
      total += n;
    }
    const note = document.createElement("div");
    note.className = "hw-hint";
    const longest = Math.max(0, ...channels.filter((x) => !isNet(x)).map((x) => x.ledCount || 0));
    note.textContent =
      total > 0
        ? `Mapping and effects treat these as one strip of ${total} LEDs` +
          (max > 0
            ? perChannel > 0
              ? ` (this board drives up to ${max}; ${perChannel} per GPIO strip)`
              : ` (this board drives up to ${max})`
            : "") +
          `. Map with ${total} LEDs to cover every output.` +
          (longest > 0
            ? ` The strips clock out in parallel, so the longest (${longest} LEDs) caps effects ` +
              `at about ${wireFpsCeiling(longest)} fps; network outputs don't.`
            : "")
        : "Set each output's LED count so mapping covers it. Outputs are numbered in order: " +
          "channel 0's LEDs first, then channel 1's, and so on.";
    g.append(note);
    // Fallback for a curtain (CH0) + rope (CH1) fixture that can't be camera-mapped.
    if (!net) {
      const ledsOn = (ch: number): number => Math.max(0, channels.find((x) => x.channel === ch)?.ledCount ?? 0);
      g.append(
        Button({
          label: "Generate a curtain + rope map…",
          variant: "quiet",
          onClick: () => openCurtainLayoutSheet(ledsOn(0), ledsOn(1)),
        }),
      );
    }
    return g;
  }

  /** Number input for a channel's LED count; commits on change (0/empty clears). */
  function ledCountInput(cfg: HardwareChannel): HTMLElement {
    const input = document.createElement("input");
    input.type = "number";
    input.className = "hw-select";
    input.min = "0";
    input.step = "1";
    input.inputMode = "numeric";
    input.placeholder = "not set";
    // The per-channel cap when the board reports one, else the total.
    const max = boardCaps?.maxLedsPerChannel || boardCaps?.maxLeds || 0;
    if (max > 0) input.max = String(max);
    input.value = cfg.ledCount > 0 ? String(cfg.ledCount) : "";
    input.addEventListener("change", () => {
      const raw = input.value.trim();
      const n = raw === "" ? 0 : Math.round(Number(raw));
      if (!Number.isFinite(n) || n < 0 || (max > 0 && n > max)) {
        toast(max > 0 ? `LED count must be 0–${max}` : "LED count must be 0 or more", {
          error: true,
        });
        input.value = cfg.ledCount > 0 ? String(cfg.ledCount) : "";
        return;
      }
      void setLedCount(cfg.channel, n).then((ok) => {
        if (!ok) input.value = cfg.ledCount > 0 ? String(cfg.ledCount) : "";
      });
    });
    return input;
  }

  function channelCard(cfg: HardwareChannel): HTMLElement {
    const g = group(`Channel ${cfg.channel}`);

    const ledTypes = catalog().ledTypes;
    const ledHint =
      ledTypes.length > 1
        ? "The LED chip family this channel drives."
        : "The LED chip family. Only WS281x (WS2811/2812/2812B/SK6812) is supported today.";
    g.append(
      row("Data GPIO", "Which pin drives this channel's WS281x data line.", gpioSelect(cfg)),
      row(
        "LED count",
        "How many LEDs are wired to this channel. Saved on the device; mapping covers " +
          "every channel's LEDs.",
        ledCountInput(cfg),
      ),
      row(
        "LED type",
        ledHint,
        select(
          ledTypes,
          cfg.ledType || ledTypes[0]?.value || "ws281x",
          (v) => void setLedType(cfg.channel, v),
          ledTypes.length <= 1, // only one supported mode -> read-only
        ),
      ),
    );
    const cap = captureModeRow(cfg.channel);
    if (cap) g.append(cap);
    appendColorOrder(g, cfg);
    return g;
  }

  /** The color-order row and its check / confirm flow, for any channel. */
  function appendColorOrder(g: HTMLElement, cfg: HardwareChannel): void {
    // Color order: current value + the test/confirm flow.
    const orderRow = document.createElement("div");
    orderRow.className = "hw-row";
    const label = document.createElement("div");
    label.className = "hw-row-label";
    const name = document.createElement("div");
    name.className = "hw-row-name";
    name.textContent = "Color order";
    const hint = document.createElement("div");
    hint.className = "hw-row-hint";
    hint.textContent = "The wire byte order the strip expects.";
    label.append(name, hint);
    const cur = document.createElement("div");
    cur.className = "hw-order-current";
    cur.append(orderDots(cfg.colorOrder), document.createTextNode(cfg.colorOrder));
    const ctl = document.createElement("div");
    ctl.className = "hw-row-ctl";
    ctl.append(cur);
    orderRow.append(label, ctl);
    g.append(orderRow);

    if (activeTest === cfg.channel && pendingOrder === null) {
      // Identify phase: the strip shows the RAW primaries (the test forces an
      // identity wire order, so the stored color order is NOT applied) and the
      // user taps the swatch matching what they physically see.
      const testHint = document.createElement("div");
      testHint.className = "hw-hint";
      testHint.textContent =
        `Channel ${cfg.channel}'s strip now lights ${testCount} red, then ${testCount} ` +
        `green, then ${testCount} blue pixel${testCount === 1 ? "" : "s"} at its start ` +
        "(other channels are dark). Tap the " +
        "swatch whose dots match what you physically see, from the beginning of " +
        "the strip toward the end — that's your wire order.";
      g.append(testHint, permGrid(cfg.channel, cfg.colorOrder));
      const actions = document.createElement("div");
      actions.className = "hw-test-actions";
      actions.append(
        countControl(cfg.channel),
        Button({ label: "Done", variant: "primary", onClick: () => void stopTest(cfg.channel) }),
      );
      g.append(actions);
    } else if (activeTest === cfg.channel) {
      // Confirm phase: the picked order is now applied (previewed, not yet
      // committed), so a correct pick makes the strip read red → green → blue in
      // order. Ask whether it now matches that RGB target; let the user re-pick.
      const confirmHint = document.createElement("div");
      confirmHint.className = "hw-hint";
      confirmHint.textContent =
        `Set to ${pendingOrder}. The strip should now read ${testCount} red, then ` +
        `${testCount} green, then ${testCount} blue — from the beginning of the ` +
        "strip toward the end. Does the color order now look like this?";
      const target = document.createElement("div");
      target.className = "hw-order-current";
      target.append(orderDots("RGB"), document.createTextNode("RGB"));
      const actions = document.createElement("div");
      actions.className = "hw-test-actions";
      actions.append(
        Button({
          label: "Yes, looks right",
          variant: "primary",
          onClick: () => void confirmOrder(cfg.channel),
        }),
        Button({ label: "No, pick again", onClick: () => void rePick(cfg.channel) }),
      );
      g.append(confirmHint, target, actions);
    } else {
      const actions = document.createElement("div");
      actions.className = "hw-test-actions";
      actions.append(
        countControl(cfg.channel),
        Button({
          label: "Check color order",
          onClick: () => void startTest(cfg.channel),
        }),
      );
      g.append(actions);
    }
  }

  /** "N per color" picker sitting next to the check button. Retunes the live
   * strip immediately if this channel's test is already running. */
  function countControl(ch: number): HTMLElement {
    const wrap = document.createElement("label");
    wrap.className = "hw-count";
    const cap = document.createElement("span");
    cap.className = "hw-count-label";
    cap.textContent = "Pixels each";
    const sel = select(
      TEST_COUNTS.map((n) => ({ value: String(n), label: String(n) })),
      String(testCount),
      (v) => {
        testCount = Math.max(1, Number(v) || 1);
        const c = appState.client;
        // Retune the live probe, keeping its current wire order (raw during
        // identify, the previewed candidate during confirm).
        if (activeTest === ch && c?.isConnected)
          void c.setCountingPattern(testBlocks(), ch, pendingOrder ?? "RGB");
        if (activeTest === ch) render(); // refresh the hint's pixel counts
      },
    );
    sel.classList.add("hw-select--narrow");
    wrap.append(cap, sel);
    return wrap;
  }

  /** The six permutations as tappable swatches; the current order is highlighted. */
  function permGrid(ch: number, current: ColorOrder): HTMLElement {
    const grid = document.createElement("div");
    grid.className = "hw-perm-grid";
    for (const order of COLOR_ORDERS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hw-perm" + (order === current ? " hw-perm--on" : "");
      const lbl = document.createElement("span");
      lbl.className = "hw-perm-label";
      lbl.textContent = order;
      btn.append(orderDots(order), lbl);
      btn.addEventListener("click", () => void pickOrder(ch, order));
      grid.append(btn);
    }
    return grid;
  }

  /** GPIO dropdown with the pins grouped (optgroups) by safety category. Picking
   * an overloaded pin (strapping / USB-JTAG / flash) confirms first; on cancel the
   * select snaps back to the previously-set pin so nothing is committed. */
  function gpioSelect(cfg: HardwareChannel): HTMLElement {
    const cat = catalog();
    const busy = ethBusy();
    const sel = document.createElement("select");
    sel.className = "hw-select";
    for (const grp of gpioGroupsFor(cat, cfg.gpio)) {
      const og = document.createElement("optgroup");
      og.label = grp.label;
      for (const gpio of grp.gpios) {
        const o = document.createElement("option");
        o.value = String(gpio);
        o.textContent = `GPIO ${gpio}`;
        if (busy.includes(gpio) && gpio !== cfg.gpio) {
          o.disabled = true;
          o.textContent = `GPIO ${gpio} (Ethernet)`;
        }
        if (gpio === cfg.gpio) o.selected = true;
        og.appendChild(o);
      }
      sel.appendChild(og);
    }
    let prev = String(cfg.gpio);
    sel.addEventListener("change", () => {
      void (async () => {
        const gpio = Number(sel.value);
        const caution = cat.caution(gpio);
        if (caution) {
          const ok = await confirmDialog({
            title: `Use GPIO ${gpio}?`,
            message: caution,
            confirmLabel: `Use GPIO ${gpio}`,
            cancelLabel: "Keep current",
            danger: true,
          });
          if (!ok) {
            sel.value = prev; // user backed out — revert the visible selection
            return;
          }
        }
        prev = sel.value;
        await setGpio(cfg.channel, gpio);
      })();
    });
    return sel;
  }

  render();

  return {
    el,
    onMount: () => void hydrate(),
    onUnmount: () => {
      // Leave the strip clean: clear any in-progress color test.
      if (activeTest !== null) void stopTest(activeTest);
      resetNetworkSection();
    },
  };
}

// ---------------------------------------------------------------------------
// small local builders (mirrors the color-correction screen's group/row helpers)
// ---------------------------------------------------------------------------

/** Three colored dots in the given wire order (e.g. "GRB" -> green, red, blue). */
function orderDots(order: ColorOrder): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "hw-perm-dots";
  for (const ch of order) {
    const dot = document.createElement("span");
    dot.className = "hw-dot";
    dot.style.background = COLOR_HEX[ch] ?? "#888";
    wrap.append(dot);
  }
  return wrap;
}

function select(
  options: Array<{ value: string; label: string }>,
  value: string,
  onPick: (v: string) => void,
  disabled = false,
): HTMLElement {
  const sel = document.createElement("select");
  sel.className = "hw-select";
  sel.disabled = disabled;
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === value) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", () => onPick(sel.value));
  return sel;
}

function group(legend: string): HTMLElement {
  const card = Card();
  card.classList.add("hw-group");
  const l = document.createElement("div");
  l.className = "hw-legend";
  l.textContent = legend;
  card.appendChild(l);
  return card;
}

function row(name: string, hint: string, control: HTMLElement): HTMLElement {
  const r = document.createElement("div");
  r.className = "hw-row";
  const label = document.createElement("div");
  label.className = "hw-row-label";
  const n = document.createElement("div");
  n.className = "hw-row-name";
  n.textContent = name;
  const h = document.createElement("div");
  h.className = "hw-row-hint";
  h.textContent = hint;
  label.append(n, h);
  const ctl = document.createElement("div");
  ctl.className = "hw-row-ctl";
  ctl.appendChild(control);
  r.append(label, ctl);
  return r;
}
