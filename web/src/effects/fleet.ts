/**
 * Fleet resolution (FUG-11 review: multi-device estimation for the AI code
 * generator). Bridges the persisted {@link fleetStore} selection and the stored
 * device profiles ({@link costTableStore}) into the {@link DeviceTarget}s the
 * multi-device estimator consumes, so the AI can performance-estimate one
 * program across a heterogeneous fleet.
 *
 * The mapping ({@link fleetTargetsFrom}) is a pure function (testable, CJS-safe);
 * {@link resolveFleetTargets} is the thin async wrapper that reads the stores.
 * With no fleet, the one target is the connected lamp ({@link connectedEstimate}),
 * and without a lamp the ESP32-C6, which the report then says.
 */

import type { DeviceTarget } from "./multiDevice";
import type { CostTable } from "./costModel";
import type { WelcomeMessage } from "@ledmapper/protocol";
import { boardLabel, deviceBoard } from "../net/otaUpdate";
import {
  costTableStore,
  defaultCostTable,
  toCostTable,
  CURRENT_TABLE_VERSION,
  DEFAULT_SOC,
  DEFAULT_CPU_HZ,
  type StoredCostTable,
} from "../store/costTableStore";
import { fleetStore, type FleetEntry } from "../store/fleetStore";

/** Turn a fleet selection + the available profile records into device targets.
 * Entries whose profile no longer exists are skipped (a stale selection is
 * self-healing). Pure so it can be unit-tested without IndexedDB. */
export function fleetTargetsFrom(
  entries: FleetEntry[],
  records: StoredCostTable[],
): DeviceTarget[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const targets: DeviceTarget[] = [];
  for (const e of entries) {
    const rec = byId.get(e.tableId);
    if (!rec) continue;
    targets.push({
      key: rec.deviceKey ?? rec.id,
      label: rec.deviceLabel || rec.soc,
      table: toCostTable(rec),
      ledCount: Math.max(1, Math.round(e.ledCount)),
      calibrated: rec.origin === "calibrated",
      ...measuredWith(rec),
    });
  }
  return targets;
}

/** When and with which firmware a calibration was measured (an old one may no longer fit). */
function measuredWith(rec: StoredCostTable): Pick<DeviceTarget, "measured"> {
  return rec.origin === "calibrated" ? { measured: { at: rec.timestamp, firmware: rec.firmwareBuild } } : {};
}

/** The lamp an estimate is for. */
export interface ConnectedLamp {
  /** As in StoredCostTable.soc: "esp32c6", "esp32p4" or "max". */
  soc: string;
  /** "ESP32-P4". */
  board: string;
  mac?: string;
}

/** The connected lamp, or null without one. */
export function connectedLamp(
  c: { isConnected: boolean; welcome: WelcomeMessage | null } | null | undefined,
): ConnectedLamp | null {
  if (!c?.isConnected || !c.welcome) return null;
  const b = deviceBoard(c.welcome);
  return { soc: b, board: boardLabel(b), ...(c.welcome.mac ? { mac: c.welcome.mac } : {}) };
}

/** What to estimate against, or why there is nothing to. */
export interface EstimateTargets {
  targets: DeviceTarget[];
  /** The connected lamp's board, when no cost model exists for it. */
  noModelFor?: string;
  /** No fleet and no lamp: the target is only the default board. */
  noDevice?: boolean;
}

/** The single target without a fleet: the connected lamp with its own calibration, its
 * board's, or (only the C6 has one) the shipped model. Another board's numbers are never
 * used for it. Without a lamp: the default board. Pure. */
export function connectedEstimate(
  lamp: ConnectedLamp | null,
  records: StoredCostTable[],
  ledCount: number,
): EstimateTargets {
  const soc = lamp?.soc ?? DEFAULT_SOC;
  const mac = lamp?.mac?.toLowerCase();
  const usable = records
    .filter((r) => r.soc === soc && r.tableVersion === CURRENT_TABLE_VERSION)
    // The C6 runs at one clock. Calibrating any board used to be stored as a C6's.
    .filter((r) => soc !== DEFAULT_SOC || r.cpuHz === DEFAULT_CPU_HZ)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const rec =
    (mac ? usable.find((r) => r.deviceKey?.toLowerCase() === mac) : undefined) ?? usable.find((r) => !r.deviceKey);
  const noDevice = lamp ? {} : { noDevice: true };
  if (rec) {
    const target = fallbackTarget(toCostTable(rec), ledCount, rec.origin === "calibrated");
    return { targets: [{ ...target, ...measuredWith(rec) }], ...noDevice };
  }
  if (lamp && soc !== DEFAULT_SOC) return { targets: [], noModelFor: lamp.board };
  return { targets: [fallbackTarget(defaultCostTable(), ledCount, false)], ...noDevice };
}

/** A target from one resolved table. */
export function fallbackTarget(table: CostTable, ledCount: number, calibrated: boolean): DeviceTarget {
  return {
    key: `${table.soc}@${table.cpuHz}`,
    label: table.soc,
    table,
    ledCount: Math.max(1, Math.round(ledCount)),
    calibrated,
  };
}

/**
 * Resolve the AI estimation fleet into device targets: the persisted fleet when set,
 * otherwise the connected lamp at `fallbackLedCount` (see {@link connectedEstimate}).
 */
export async function resolveFleetTargets(
  fallbackLedCount: number,
  lamp: ConnectedLamp | null,
): Promise<EstimateTargets> {
  const records = await costTableStore.list().catch(() => [] as StoredCostTable[]);
  const targets = fleetTargetsFrom(fleetStore.get(), records);
  if (targets.length > 0) return { targets };
  return connectedEstimate(lamp, records, fallbackLedCount);
}
