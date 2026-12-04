/**
 * App-driver guard flag (phone-in-the-loop HITL).
 *
 * A single module-level boolean the transport/capture swap points read to decide
 * whether to substitute a virtual device / synthetic camera for real hardware.
 * Set to true ONLY by the app-driver harness (`driver/harness.ts`), which is
 * itself only reachable behind the `?driver=<ws-url>` flag in `ui/app/main.ts`.
 *
 * This is the mirror of the `?demo=` seam's intent: a guarded, zero-production-cost
 * hook. In a normal load `driverActive()` is `false` and every swap point takes its
 * real-hardware branch, so this adds one boolean check to a couple of user-gesture
 * handlers and nothing else.
 */

import type { CapturePerfSnapshot } from "../cv/capturePerf";

let active = false;

/** True when the app is being driven by the HITL harness (virtual BLE + synthetic
 * camera should be substituted for real hardware). */
export function driverActive(): boolean {
  return active;
}

/** Called once by the driver harness during bootstrap, before any screen mounts. */
export function setDriverActive(value: boolean): void {
  active = value;
}

/** How the driven app should get BLE: the in-app `virtual` Improv/player mock
 * (CI + browser lane, no radio), or the `real` OS Web Bluetooth stack (the
 * emulator real-BLE lane, which pairs with a software Bumble peripheral over the
 * emulator's Netsim controller). Default `virtual`. */
export type DriverBleMode = "virtual" | "real";

let bleMode: DriverBleMode = "virtual";

/** Set from `?ble=real` on the driven load (see ui/app/main.ts). */
export function setDriverBleMode(mode: DriverBleMode): void {
  bleMode = mode;
}

export function driverBleMode(): DriverBleMode {
  return bleMode;
}

/** True when the app-seam BLE mock should be substituted — i.e. driven AND not in
 * real-BLE mode. The single predicate the improv/bleTransport swap points read. */
export function driverUsesVirtualBle(): boolean {
  return active && bleMode === "virtual";
}

/** Which camera a driven capture uses: the `synthetic` hardware-free scene (the
 * default, and the only option CI has), or the phone's `real` camera, for a bench
 * whose phones are physically aimed at a real fixture (the tripod rig around the
 * COIL). Set per `openCapture` by the harness, so a real-camera journey can't leak
 * into the next synthetic one. */
export type DriverCamera = "synthetic" | "real";

let camera: DriverCamera = "synthetic";

export function setDriverCamera(mode: DriverCamera): void {
  camera = mode;
}

export function driverCamera(): DriverCamera {
  return camera;
}

/** True when a capture should take the synthetic scene instead of a camera — i.e.
 * driven AND not in real-camera mode. The capture screen's single swap point. */
export function driverUsesSyntheticCamera(): boolean {
  return active && camera === "synthetic";
}

let diffuseCapture = false;

/** Set per `openCapture` by the harness: map a diffused fixture in diffuse mode. */
export function setDriverDiffuse(value: boolean): void {
  diffuseCapture = value;
}

/** True when a driven capture must run in diffuse mode (the harness asked for it). */
export function driverForcesDiffuse(): boolean {
  return active && diffuseCapture;
}

/** Live decode health from the running capture (what the on-screen HUD shows):
 * how many distinct LED ids the real detector+decoder has recovered so far. This
 * is the part the synthetic camera uniquely exercises through the real app. */
export interface DriverDecodeStats {
  ids: number;
  total: number;
  tracks: number;
  observations: number;
  /** Hot-loop / live-solver perf counters (cv/capturePerf), once capturing. */
  perf?: CapturePerfSnapshot;
  /** Code book + decoder counters, so a stuck decode says why (HITL timeouts). */
  decoder?: Record<string, string | number | null>;
  /** The capture's adaptation state: chosen levers (stride, LED brightness,
   * exposure) and what they measured (spot SNR / clipping, scene luma, channel
   * hue noise, decode yield). */
  link?: Record<string, unknown>;
  /** Capture startup phase (probe, clock sync, start_mapping, capturing). */
  phase?: string;
}

/** A solved-map summary the HITL capture journey asserts on (target LED count vs
 * how many the solve actually recovered from the synthetic scene). */
export interface DriverCaptureResult {
  mapId: string;
  ledCount: number;
  solved: number;
}

/** The capture screen registers this under `?driver=` so the harness can drive a
 * real capture → detect → decode (→ solve) headlessly: `stats()` reads live decode
 * progress; `finish()` ends the capture and runs the solve. Null when no capture
 * screen is mounted. */
export interface DriverCaptureController {
  stats(): DriverDecodeStats;
  finish(): Promise<DriverCaptureResult>;
  /** Renegotiate the running capture's code (as the exposure / alphabet servos do). */
  renegotiate(opts: { symbols?: 2 | 4; bitPeriodMs?: number; brightness?: number }): Promise<void>;
  cancel(): Promise<void>;
}

let captureController: DriverCaptureController | null = null;

/** Set by the capture screen on mount (under the driver), cleared on unmount. */
export function registerDriverCapture(c: DriverCaptureController | null): void {
  captureController = c;
}

export function driverCapture(): DriverCaptureController | null {
  return captureController;
}

/** Preserve startup failures after the capture screen unmounts. */
let captureError: string | null = null;
export function setDriverCaptureError(error: string | null): void {
  captureError = error;
}
export function driverCaptureError(): string | null {
  return captureError;
}

/** A synthetic Calibrate-IMU scene (driver/imuCalScene.ts): the fixture's LED
 * geometry (map frame) and its fixture->room rotation over time, which the
 * synthetic camera renders from a near-still viewpoint. Null outside that
 * journey. */
export interface DriverFixtureScene {
  /** LED positions in the fixture/map frame, by id. */
  leds: [number, number, number][];
  /** Fixture->room rotation [x, y, z, w] (about the LED centroid) at
   * performance.now() time `tMs`. */
  fixtureRotAt(tMs: number): [number, number, number, number];
}

let fixtureScene: DriverFixtureScene | null = null;
export function setDriverFixtureScene(s: DriverFixtureScene | null): void {
  fixtureScene = s;
}
export function driverFixtureScene(): DriverFixtureScene | null {
  return fixtureScene;
}
