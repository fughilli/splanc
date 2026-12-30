/** The clock card's time servers and clock chip (ui/screens/clockSection.ts): what it
 * shows, "Use automatic time", and who sees them. */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { decodeClient, encodeClient } from "../src/net/proto";
import {
  automaticClockRequest,
  changedClockSettings,
  clockChipLine,
  flatClockState,
  timeServersLine,
  type ClockState,
  type SetClockConfigMessage,
} from "../src/net/wallClock";
import type { ClientMessage } from "@ledmapper/protocol";
import { type FakeDomHandle, type FakeElement, asFake, installFakeDom } from "./fakeDom";
import { settle } from "./deviceFakes";

let dom: FakeDomHandle;
let ClockSection: typeof import("../src/ui/screens/clockSection").ClockSection;

before(async () => {
  dom = installFakeDom();
  ({ ClockSection } = await import("../src/ui/screens/clockSection"));
});
after(async () => {
  asFake(document.body).replaceChildren();
  await new Promise((r) => setTimeout(r, 1100)); // each card's own timer ends once it is gone
  dom.uninstall();
});

type Wire = Parameters<typeof flatClockState>[0];
const state = (ntp?: object, rtc?: object): ClockState =>
  flatClockState({ valid: true, unixMs: String(Date.UTC(2026, 10, 25, 8)), tz: "UTC0", ntp, rtc } as Wire);
const WRONG = { enabled: true, useDhcp: true, servers: ["time.example.com"] };
const AUTO = { enabled: true, useDhcp: true, servers: [] };
const NEW_LAMP = ["wall_clock", "sntp", "rtc"];

class Lamp {
  calls: string[] = [];
  configs: Omit<SetClockConfigMessage, "type">[] = [];
  failSet = false;
  kiosk: object = { enabled: true, ownerUnlocked: false };
  private subs = new Set<(s: unknown) => void>();
  welcome: { features: string[] };
  constructor(
    features: string[],
    private st: ClockState,
  ) {
    this.welcome = { features };
  }
  async getClock(): Promise<ClockState> {
    return this.st;
  }
  async syncClock(): Promise<{ offsetMs: number; rttMs: number }> {
    return { offsetMs: 0, rttMs: 4 };
  }
  async setWallClock(req: { pushedBy?: unknown }): Promise<ClockState> {
    if (this.failSet) throw new Error("timed out");
    this.calls.push(`time:${String(req.pushedBy)}`);
    return this.st;
  }
  async setClockConfig(req: Omit<SetClockConfigMessage, "type">): Promise<ClockState> {
    this.calls.push("config");
    this.configs.push(req);
    return (this.st = state(AUTO));
  }
  async getKioskStatus(): Promise<unknown> {
    return this.kiosk;
  }
  onKioskStatus(fn: (s: unknown) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  sayKiosk(s: object): void {
    for (const f of this.subs) f(s);
  }
}

const lines = (card: FakeElement): string[] =>
  card.querySelectorAll(".clk-detail").filter((e) => !e.hidden).map((e) => e.textContent ?? "");
const auto = (card: FakeElement): FakeElement =>
  card.querySelectorAll("button").find((b) => (b.textContent ?? "").includes("Use automatic time"))!;

async function show(lamp: Lamp): Promise<FakeElement> {
  const el = ClockSection(lamp);
  document.body.append(el);
  await settle();
  return asFake(el);
}
const answer = async (confirm: boolean): Promise<string> => {
  const d = asFake(document.body).querySelector(".k-confirm")!;
  const text = d.textContent ?? "";
  const buttons = d.querySelectorAll("button");
  buttons.find((b) => ((b.textContent ?? "").includes("Use automatic time")) === confirm)!.click();
  d.remove(); // it fades out on a timer
  await settle();
  return text;
};

test("the lines name what is stored and what is automatic", () => {
  assert.equal(timeServersLine(state(WRONG)), "Time servers: time.example.com (set by hand)");
  assert.equal(timeServersLine(state(AUTO)), "Time servers: automatic (pool.ntp.org)");
  assert.equal(timeServersLine(state({ ...AUTO, dhcpServers: ["192.0.2.1"] })), "Time servers: automatic (192.0.2.1, from your network)");
  assert.equal(timeServersLine(state({ ...AUTO, useDhcp: false })), "Time servers: pool.ntp.org, not the network's own (set by hand)");
  assert.equal(timeServersLine(state()), "");
  assert.equal(clockChipLine(state(AUTO)), "Clock chip: none");
  assert.equal(clockChipLine(state(AUTO, { chip: "RTC_CHIP_DS3231", present: true })), "Clock chip: DS3231");
  assert.equal(clockChipLine(state(AUTO, { configured: "RTC_CHIP_OFF" })), "Clock chip: turned off (set by hand)");
  assert.equal(clockChipLine(state(AUTO, { configured: "RTC_CHIP_PCF8563" })), "Clock chip: PCF8563 (set by hand, not found)");
  assert.deepEqual(changedClockSettings(state(AUTO)), []);
  assert.deepEqual(changedClockSettings(state({ servers: [], useDhcp: true }, { configured: "RTC_CHIP_OFF" })), ["network time off", "clock chip turned off"]);
});

test("the reset survives the wire: an empty list, on, chip automatic, location untouched", () => {
  const m = decodeClient(
    encodeClient({ type: "set_clock_config", ...automaticClockRequest({ features: NEW_LAMP }) } as unknown as ClientMessage),
  ) as unknown as SetClockConfigMessage;
  assert.equal(m.replaceNtpServers, true);
  assert.deepEqual(m.ntpServers ?? [], []);
  assert.equal(m.ntpEnabled, true);
  assert.equal(m.useDhcpNtp, true);
  assert.equal(m.syncNow, true);
  assert.equal(m.rtcChip, "RTC_CHIP_AUTO");
  assert.equal(m.latE4, undefined);
  assert.ok(!m.clearLocation);
  assert.equal(automaticClockRequest({ features: ["sntp"] }).rtcChip, undefined);
});

test("a wrong server is shown, confirmed and removed, the phone's time first", async () => {
  const lamp = new Lamp(NEW_LAMP, state(WRONG));
  const card = await show(lamp);
  assert.ok(lines(card).includes("Time servers: time.example.com (set by hand)"));
  auto(card).click();
  await settle();
  assert.match(await answer(false), /Set by hand: time server time\.example\.com\./);
  assert.deepEqual(lamp.calls, [], "cancelled: nothing sent");
  auto(card).click();
  await settle();
  await answer(true);
  assert.deepEqual(lamp.calls, ["time:WALL_CLOCK_PUSHER_MANUAL", "config"]);
  assert.ok(lines(card).includes("Time servers: automatic (pool.ntp.org)"));
  assert.equal(auto(card).disabled, false);
});

test("when the lamp doesn't answer, the card keeps what it knows and can be tried again", async () => {
  const lamp = new Lamp(NEW_LAMP, state(WRONG));
  lamp.failSet = true;
  const card = await show(lamp);
  auto(card).click();
  await settle();
  await answer(true);
  assert.equal(lamp.configs.length, 0);
  assert.ok(lines(card).includes("Time servers: time.example.com (set by hand)"));
  assert.equal(auto(card).disabled, false);
});

test("an older lamp has neither the lines nor the button", async () => {
  const card = await show(new Lamp(["wall_clock"], state()));
  assert.ok(!lines(card).some((l) => /Time servers|Clock chip/.test(l)));
  assert.equal(auto(card).hidden, true);
});

test("on a kiosk only the owner sees them", async () => {
  const lamp = new Lamp([...NEW_LAMP, "kiosk"], state(WRONG));
  const card = await show(lamp);
  assert.ok(!lines(card).some((l) => /Time servers|Clock chip/.test(l)));
  assert.equal(auto(card).hidden, true);
  lamp.sayKiosk({ enabled: true, ownerUnlocked: true });
  assert.equal(auto(card).hidden, false);
  assert.ok(lines(card).some((l) => l.includes("time.example.com")));
  // Kiosk mode switched off: every phone is the owner's.
  const off = new Lamp([...NEW_LAMP, "kiosk"], state(WRONG));
  off.kiosk = { enabled: false };
  assert.equal(auto(await show(off)).hidden, false);
});
