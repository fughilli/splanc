/**
 * Demo seam for loop mode (`?demo=device,loops` / `device,loops-group`): the connected
 * "Living Room" lamp keeps schedules, loops and an effect store, so the schedule's
 * "Play a loop" steps, the loop builder, the loops screen and the device sheet's loop
 * card render populated for the layout guard and the PR screenshots
 * (tools/ui_layout/loop_scenarios.py). `loops-group`: the lamp is a mesh gateway with two
 * members and "Control the whole mesh" on, so writes go through mesh_send and the
 * per-fixture results show (one member's store is full).
 *
 * A genuine seam into the real client (its request methods answer from memory); no
 * production path calls it.
 */

import { appState } from "../ui/app/state";
import { flatLoopState, loopToWire, newEntry, type Loop, type LoopState } from "../net/loop";
import { flatClockState } from "../net/wallClock";
import { flatScheduleState, ruleToWire, type ScheduleRule, type ScheduleState } from "../net/schedule";

const STORED: [string, string][] = [
  ["fx-embers", "Embers"],
  ["fx-aurora", "Aurora"],
  ["fx-rain", "Soft rain"],
  ["fx-ocean", "Ocean"],
  ["fx-candle", "Candlelight"],
  ["fx-sunset", "Sunset glow"],
  ["fx-fireflies", "Fireflies"],
  ["fx-lava", "Lava lamp"],
  ["fx-stars", "Starfield"],
  ["fx-calm", "Calm blue"],
  ["fx-tide", "Tide pool"],
];

export function setupLoopDemo(group: boolean, kiosk = false, memberDown = false, kioskLocked = false, kioskOld = false): void {
  const client = appState.client;
  if (!client) return;
  const base = client.welcome;
  const features = new Set([...(base?.features ?? []), "schedule", "loop", "effect_store", "wall_clock", "sntp", "rtc", "keypoints"]);
  if (group) features.add("mesh");
  if (kiosk) for (const f of ["kiosk", "kiosk_pass", "kiosk_mesh"]) features.add(f);
  const welcome = { ...base, deviceName: "Living Room", mac: "24:58:7c:a1:b2:c3", features: [...features] };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });

  const stored = STORED.map(([effectId, name]) => ({ effectId, name, fxbBytes: 1800, uniforms: ["speed", "tint"], decks: effectId === "fx-aurora" ? [0] : [] }));
  const evening: Loop = {
    id: 1,
    name: "Evening",
    entries: ["fx-embers", "fx-aurora", "fx-rain", "fx-candle", "fx-sunset"].map((id) => newEntry(id, 240)),
    crossfadeMs: 5000,
    curve: 1,
    colorMode: 1,
    shuffle: false,
    seed: 77,
  };
  evening.entries[3]!.keypoint = "warm";
  const party: Loop = {
    id: 2,
    name: "Party",
    entries: ["fx-lava", "fx-stars", "fx-fireflies", "fx-ocean"].map((id) => newEntry(id, 60)),
    crossfadeMs: 2000,
    curve: 1,
    colorMode: 0,
    shuffle: true,
    seed: 99,
  };
  const loops = [evening, party];
  const loopA = { kind: "loop" as const, loopId: 1, stop: false, power: true, thenEffectId: "" };
  const rules: ScheduleRule[] = [
    { id: 1, enabled: true, label: "Wake up", when: "time", minuteOfDay: 7 * 60, offsetMin: 0, daysMask: 0b0111110, action: { kind: "power", on: true, durationMs: 30_000 } },
    { id: 2, enabled: true, label: "", when: "time", minuteOfDay: 19 * 60, offsetMin: 0, daysMask: 0, action: loopA, block: 1 },
    { id: 3, enabled: true, label: "", when: "time", minuteOfDay: 23 * 60 + 30, offsetMin: 0, daysMask: 0, action: { ...loopA, stop: true }, block: 1 },
  ];
  const summaries = () =>
    loops.map((l) => ({ id: l.id, name: l.name, nEntries: l.entries.length, cycleS: l.entries.reduce((s, e) => s + e.durationS, 0), missing: 0 }));
  const now = { loopId: 1, entryIndex: 1, nEntries: 5, effectId: "fx-aurora", showingDeck: 0, endsInMs: 161_000, paused: "LOOP_PAUSE_NONE", resumeInS: 0, anchorUnixMs: "0", source: "LOOP_SOURCE_SCHEDULE", onUptime: false, cycle: 3 };
  const loopState = (id = 0, off = 0): LoopState => {
    const l = loops.find((x) => x.id === id);
    return flatLoopState({
      type: "loop_state",
      loops: summaries(),
      ...(l ? { loop: { ...loopToWire(l), entries: loopToWire(l).entries!.slice(off, off + 8) }, entryOffset: off } : {}),
      now,
      capacity: 4,
      maxEntries: 16,
    });
  };
  const schedule = (): ScheduleState =>
    flatScheduleState({ type: "schedule_state", rules: rules.map(ruleToWire), count: rules.length, capacity: 24, pages: 1, clockValid: true, nextFireUnixMs: String(Date.now() + 3 * 3600_000) });

  const c = client as unknown as Record<string, unknown>;
  c["getSchedule"] = async () => schedule();
  c["setSchedule"] = async () => schedule();
  c["deleteSchedule"] = async () => schedule();
  // Its time server was set by hand once; "Use automatic time" clears it.
  let timeServers = ["time.example.com"];
  const clockState = () =>
    flatClockState({
      valid: true,
      unixMs: String(Date.now()),
      source: "CLOCK_SOURCE_SNTP",
      errMs: 12,
      ageS: 600,
      tz: "CET-1CEST,M3.5.0,M10.5.0/3",
      tzName: "Europe/Berlin",
      utcOffsetS: 3600,
      tzAbbrev: "CET",
      ntp: { enabled: true, useDhcp: true, network: true, servers: timeServers, server: timeServers[0] ?? "pool.ntp.org", syncedAgeS: 600, rttMs: 24, lastResult: "CLOCK_NTP_RESULT_SYNCED" },
      rtc: { configured: "RTC_CHIP_AUTO", chip: "RTC_CHIP_DS3231", addr: 0x68, present: true, timeValid: true },
    } as Parameters<typeof flatClockState>[0]);
  c["getClock"] = async () => clockState();
  c["syncClock"] = async () => ({ offsetMs: 0, rttMs: 8 });
  c["setWallClock"] = async () => clockState();
  c["setClockConfig"] = async (req: { ntpServers?: string[]; replaceNtpServers?: boolean }) => {
    if (req.replaceNtpServers) timeServers = req.ntpServers ?? [];
    return clockState();
  };
  c["listStoredEffects"] = async () => ({ type: "stored_effect_list", effects: stored, capacity: 16 });
  c["storeEffect"] = async () => ({ type: "result_ready" });
  c["listKeypoints"] = async (_d: number, id: string) => ({
    type: "keypoint_list",
    effectId: id,
    keypoints: id === "fx-candle" ? [{ name: "warm" }, { name: "dim" }] : [],
    capacity: 16,
  });
  c["getLoops"] = async (id = 0, off = 0) => loopState(id, off);
  c["setLoop"] = async () => loopState();
  c["deleteLoop"] = async () => loopState();
  /** Play, or stop, takes the lamps a moment. */
  const control = async (m: { action?: unknown; loopId?: number }): Promise<void> => {
    await new Promise((r) => setTimeout(r, 900));
    const l = m.loopId ? loops.find((x) => x.id === m.loopId) : undefined;
    if (l) Object.assign(now, { loopId: l.id, entryIndex: 0, nEntries: l.entries.length, effectId: l.entries[0]!.effectId, endsInMs: 60_000, source: "LOOP_SOURCE_CONTROL" });
    else if (String(m.action).includes("STOP")) now.loopId = 0;
  };
  c["loopControl"] = async (m: object) => (await control(m), loopState());
  if (kiosk) setupKiosk(c, kioskLocked, kioskOld);
  if (group) {
    c["meshState_"] = { on: true, member: true, node: 0x3a41, meshId: 0x5e1f00d1, members: [{ node: 0x3a41 }, { node: 0x7c02 }, { node: 0x91e4 }] };
    c["meshAll_"] = true;
    const result = (full: boolean) => ({
      opId: 1,
      complete: true,
      members: [
        { node: 0x7c02, status: "MESH_MEMBER_OK", latencyMs: 180 },
        full ? { node: 0x91e4, status: "MESH_MEMBER_FAILED", code: 0xb021 } : { node: 0x91e4, status: "MESH_MEMBER_OK", latencyMs: 240 },
      ],
    });
    c["meshSend"] = async (inner: { type?: string; action?: unknown; loopId?: number }) => {
      if (inner.type === "loop_control") await control(inner);
      return result(false);
    };
    // `kiosk-down`: one member misses the first group kiosk write (D-742's per-lamp answers).
    if (memberDown) {
      let missed = false;
      c["meshSend"] = async (inner: { type?: string }) => {
        if (inner.type !== "set_kiosk_config" || missed) return result(false);
        missed = true;
        return { opId: 9, complete: true, members: [{ node: 0x7c02, status: "MESH_MEMBER_OK" }, { node: 0x91e4, status: "MESH_MEMBER_MISSING" }] };
      };
    }
    c["meshStoreEffect"] = async () => ({ reply: { type: "result_ready" }, mesh: result(true) });
  }
}

/** `kiosk` (with `loops`): kiosk v2 on the lamp: off at first, with a guest pass once set
 * up (the owner-unlocked replies carry it), so the setup sheet and its QR render.
 * `kiosk-locked`: on already, by another phone; `kiosk-old`: the same without power_unlock. */
function setupKiosk(c: Record<string, unknown>, locked = false, old = false): void {
  let enabled = locked;
  let gen = 0;
  let pass = new Uint8Array(16);
  let cfg: Record<string, unknown> = { idleTimeoutS: 120, loopOnIdle: true, visitorAi: true, visitorMesh: true, powerUnlock: true };
  const status = () => ({
    type: "kiosk_status",
    enabled,
    idleTimeoutS: cfg["idleTimeoutS"],
    ownerUnlocked: !locked,
    hasSecret: enabled,
    hasAttract: true,
    attractName: "fx-embers",
    guestPassRequired: gen > 0 && cfg["guestPassRequired"] !== false,
    guestPassGen: gen,
    ...(gen ? { guestPass: btoa(String.fromCharCode(...pass)) } : {}),
    guestPassNotAfterS: cfg["guestPassNotAfterS"] ?? 0,
    loopOnIdle: cfg["loopOnIdle"],
    visitorAi: cfg["visitorAi"],
    visitorMesh: cfg["visitorMesh"],
    ...(old ? {} : { powerUnlock: cfg["powerUnlock"] }),
  });
  c["getKioskStatus"] = async () => status();
  c["kioskUnlock"] = async () => status();
  c["setKioskConfig"] = async (next: Record<string, unknown>) => {
    cfg = { ...cfg, ...next };
    if (next["enabled"] !== undefined) enabled = next["enabled"] === true;
    if (next["rotateGuestPass"]) {
      gen += 1;
      pass = Uint8Array.from({ length: 16 }, (_, i) => (i * 29 + gen * 7) & 0xff);
    }
    return status();
  };
}
