/**
 * A mesh member's "Health" (#1424): its telemetry, read through the gateway this app is
 * connected to (net/meshTelemetry.ts) and refreshed while the sheet is open. Time sync
 * against its peers, what loaded its effect and when, its frame rate and stalls, its last
 * reset. A P4 lamp shows its P4 too. Reads wait behind controls (the gateway refuses them
 * near a control), so the sheet never slows the show.
 */

import { Sheet } from "../kit";
import type { DeviceLogClient } from "../../net/deviceLog";
import { DeviceLogError, deviceLogErrorText } from "../../net/deviceLog";
import { getMeshTelemetry, telemetryRows, type MeshTelemetry } from "../../net/meshTelemetry";
import { installMeshStyles } from "./meshUi.css";

/** How often the open sheet asks again. */
const REFRESH_MS = 2000;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The sheet's body for one or two chips' records (pure DOM, no client: screenshot and
 * unit tests render it directly). */
export function healthBody(records: readonly MeshTelemetry[], note: string | null): HTMLElement {
  const body = h("div", "mesh-sheet mesh-health");
  if (note) body.append(h("div", "mesh-row-hint", note));
  for (const t of records) {
    if (records.length > 1) body.append(h("h3", "mesh-health-chip", t.source === 1 ? "P4 (renders)" : "C6 (radio)"));
    for (const [k, v] of telemetryRows(t)) {
      const r = h("div", "mesh-kv");
      r.append(h("span", "", k), h("span", "", v));
      if ((k === "Time sync" && v !== "in sync") || (k === "Frame rate" && v.includes("lagging"))) r.classList.add("mesh-kv--warn");
      body.append(r);
    }
  }
  return body;
}

export interface HealthSheetOpts {
  client: DeviceLogClient;
  name: string;
  node: number;
  /** The gateway's name ("through Desk lamp"). */
  via: string;
}

export function openMeshHealthSheet(o: HealthSheetOpts): void {
  installMeshStyles();
  let open = true;
  const sheet = Sheet(`${o.name}: health`, { onClose: () => (open = false) });
  sheet.subtitle.textContent = `Read through ${o.via}`;
  let current = healthBody([], "Reading…");
  sheet.body.append(current);
  const show = (records: MeshTelemetry[], note: string | null): void => {
    const next = healthBody(records, note);
    current.replaceWith(next);
    current = next;
  };
  let last: MeshTelemetry[] = [];
  const loop = async (): Promise<void> => {
    while (open) {
      try {
        const c6 = await getMeshTelemetry(o.client, o.node, { cancelled: () => !open });
        const recs = [c6];
        if (c6.p4) recs.push(await getMeshTelemetry(o.client, o.node, { source: 1, cancelled: () => !open }).catch(() => c6));
        last = recs.filter((r, i) => i === 0 || r !== c6);
        if (open) show(last, null);
      } catch (e) {
        if (!open) return;
        const code = e instanceof DeviceLogError ? e.code : "";
        if (code === "unsupported" || code === "not_relayed") {
          show([], "This fixture's firmware can't report its health yet. Update it to see it here.");
          return;
        }
        show(last, `Not updated: ${code ? deviceLogErrorText(code) : "no answer"}.`);
      }
      await new Promise((r) => setTimeout(r, REFRESH_MS));
    }
  };
  void loop();
}
