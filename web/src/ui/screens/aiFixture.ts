/**
 * The target fixture of an in-app AI turn, for BOTH in-app agents (Acid Mode and the
 * effect editor's AI chat; docs/design/agent-parity.md). Each screen says which map its
 * preview shows; this turns that into the turn's `fixture` option: the FIXTURE block
 * (the same facts as the MCP's splanc://fixture/summary) and the LED groups.
 */

import type { ChatTurnOptions } from "../../effects/ai/generate";
import { deviceGroupsFor } from "../../fx/groupSend";
import { fixtureContextBlock, summarizeFixture, type FixtureSource } from "../../geom/fixtureSummary";
import { groupTreeLines } from "../../geom/groupTree";
import type { LedGroupsDoc } from "../../geom/ledGroups";
import type { OutputMap, Topology } from "@ledmapper/protocol";
import { appState } from "../app/state";

/** What a screen's preview is showing. */
export interface AiFixtureView {
  map: OutputMap | null;
  topology?: Topology | null;
  /** The map's saved LED groups (map library), if any. */
  groups?: LedGroupsDoc | null;
  source: FixtureSource;
}

/** The connected fixture's stored groups when it has the "led_groups" feature, else null.
 * Never throws. */
async function connectedDeviceGroups(): Promise<{ doc: LedGroupsDoc | null; ledCount: number; mapId: string } | null> {
  const c = appState.client;
  if (!c?.isConnected || !(c.welcome?.features ?? []).includes("led_groups")) return null;
  try {
    const info = await deviceGroupsFor(c);
    return { doc: info.groups, ledCount: info.ledCount, mapId: info.mapId };
  } catch {
    return null;
  }
}

/** The turn's `fixture` option. Groups: the device's when the preview shows the
 * connected fixture's own map and the device stores groups (what its effects link
 * against), else the previewed map's saved groups. Never fails the turn. */
export async function aiFixtureTurnOpts(view: AiFixtureView | null): Promise<Pick<ChatTurnOptions, "fixture">> {
  try {
    if (!view?.map) return {};
    let groups = view.groups ?? null;
    if (view.source.kind === "device") {
      const dev = await connectedDeviceGroups();
      if (dev && (!view.map.mapId || dev.mapId === view.map.mapId)) groups = dev.doc;
    }
    const summary = summarizeFixture({ map: view.map, topology: view.topology ?? null, groups });
    const context = fixtureContextBlock(summary, view.source);
    const lines = groupTreeLines(groups, summary.led_count);
    const fixture: NonNullable<ChatTurnOptions["fixture"]> = {};
    if (context) fixture.context = context;
    if (lines.length) fixture.groups = lines;
    return Object.keys(fixture).length ? { fixture } : {};
  } catch {
    return {};
  }
}

/** Whether a fixture is connected (for FixtureSource "library"). */
export function deviceConnected(): boolean {
  return appState.client?.isConnected ?? false;
}
