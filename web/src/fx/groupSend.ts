/**
 * The app's effect send paths with LED groups (docs/design/led-groups.md §5.1,
 * §7 "App effect send paths"): before an effect whose core queries groups
 * (format 6: it has an import table) goes to a fixture, generate and send that
 * fixture's group module, so the load links the first frame. Effects without
 * groups are untouched (no request, no delay).
 *
 * The planning itself is groupLink.ts (shared with the agent); this is the thin
 * wrapper every app send path calls: effect editor, tune sheet, play mode, show
 * mode and the stored-effects store action.
 */

import type { LedMapperClient } from "../net/client";
import { groupWarnings, planLinks, readDeviceGroups, sendModuleDirect, type DeviceGroupsInfo, type LinkTarget } from "./groupLink";
import { deviceGroups } from "../store/deviceGroups";
import { parseBundleHeader } from "../store/deviceMap";
import { Sheet, toast } from "../ui/kit";

/** The `.fxb` format that carries an import table (format 6 is stamped only on
 * a core with at least one group query). */
export const FXB_FORMAT_LINK = 6;

/** Whether `fxb` queries LED groups (has imports). */
export function usesGroups(fxb: Uint8Array): boolean {
  return fxb.length > 4 && fxb[0] === 0x46 && fxb[1] === 0x58 && fxb[2] === 0x42 && fxb[3] === 0x31 && fxb[4]! >= FXB_FORMAT_LINK;
}

/** D-705: an effect with groups needs the fixture to link it. */
export function linkUnsupportedMessage(name: string): string {
  return `${name}: this firmware can't run effects that use LED groups: update the firmware`;
}

/**
 * Send `fxb`'s group module to the connected fixture (direct) before the
 * effect itself. Returns the group warnings (missing / dropped groups) for the
 * caller to show; throws when the firmware can't link (D-705: refuse).
 */
export async function linkGroupsBeforeSend(client: LedMapperClient, fxb: Uint8Array): Promise<string[]> {
  if (!usesGroups(fxb)) return [];
  const features = client.welcome?.features ?? [];
  const name = client.welcome?.deviceName || "This fixture";
  if (!features.includes("fx_link")) throw new Error(linkUnsupportedMessage(name));
  const groups = await deviceGroupsFor(client);
  const target: LinkTarget = {
    id: client.welcome?.mac ?? name,
    name,
    groups,
    maxModuleBytes: features.includes("fx_wide") ? 16384 : 4096,
  };
  const plan = planLinks(fxb, [target]);
  for (const t of plan.perTarget) await sendModuleDirect(client, t);
  return groupWarnings(plan);
}

/** The connected device's groups: one small window for its map id + groups
 * hash, then the host cache when it matches (no bulk pull), else a pull. */
export async function deviceGroupsFor(client: LedMapperClient): Promise<DeviceGroupsInfo> {
  const peek = await client.peekStoredMap(192);
  const h = parseBundleHeader(peek.prefix);
  const mapId = h?.mapId ?? "";
  const ledCount = h?.ledCount ?? 0;
  if (peek.groupsHash === 0) return { mapId, ledCount, groupsHash: 0, groups: null };
  const mac = client.welcome?.mac;
  const cached = mac ? await deviceGroups.get(mac).catch(() => undefined) : undefined;
  if (cached && cached.groupsHash === peek.groupsHash && cached.mapId === mapId) {
    return { mapId, ledCount: cached.ledCount, groupsHash: cached.groupsHash, groups: cached.groups };
  }
  const info = await readDeviceGroups(client);
  if (mac) {
    void deviceGroups
      .put({
        deviceId: mac,
        mapId: info.mapId,
        ledCount: info.ledCount,
        groupsHash: info.groupsHash,
        groups: info.groups ?? { mapId: info.mapId, groups: [] },
        seenAt: new Date().toISOString(),
      })
      .catch(() => {});
  }
  return info;
}

/** Show group warnings as one toast; "Details" lists them all in a sheet. */
export function toastGroupWarnings(warnings: string[]): void {
  if (warnings.length === 0) return;
  for (const w of warnings) console.warn(`[groups] ${w}`);
  const n = warnings.length;
  toast(n === 1 ? "A group this effect uses is missing or empty here." : `${n} groups this effect uses are missing or empty here.`, {
    ms: 9000,
    action: {
      label: "Details",
      onClick: () => {
        const sheet = Sheet("Group warnings");
        const list = document.createElement("ul");
        list.style.margin = "0";
        list.style.paddingLeft = "1.2rem";
        list.style.display = "flex";
        list.style.flexDirection = "column";
        list.style.gap = "var(--sp-2)";
        for (const w of warnings) {
          const li = document.createElement("li");
          li.textContent = w;
          list.append(li);
        }
        const note = document.createElement("p");
        note.style.color = "var(--text-dim)";
        note.textContent = "The effect still runs: missing groups read as empty (in_group false, group_index -1).";
        sheet.body.append(list, note);
      },
    },
  });
}
