/**
 * What the device sheet's Mesh section shows, from the connected fixture's `get_mesh` and
 * the meshes this app administers (pure: no DOM, unit-tested).
 */

import { isBridgeFirmware, memberLanUrl, meshModeName, meshPeers, type MeshMemberInfo, type MeshListenInfo, type MeshModeName, type MeshNearbyInfo, type MeshPendingInfo, type MeshStateInfo } from "../../net/mesh";
import { canInvite, isMemberOf } from "../../net/meshAdmin";
import type { MeshRecord } from "../../store/meshStore";

export type MeshSectionKind =
  /** Mesh firmware, not in a mesh: offer to create one / add it to one. */
  | "none"
  /** Provisioned, looking for its mesh or waiting to be admitted. */
  | "joining"
  /** A member of a mesh this app administers. */
  | "admin"
  /** A member of a closed mesh some other phone/browser administers. */
  | "foreign"
  /** A dev mesh (no admin key; M5 envelope trust). */
  | "dev";

export interface MeshMemberRow {
  node: number;
  name: string;
  self: boolean;
  /** "Time synced · −42 dBm · 80 fps". */
  detail: string;
  synced: boolean;
  /** Its device-key hash when this app knows it (what removing it needs). */
  keyHash: string | null;
  /** Its own app server, from the address it told the mesh (null: none said; the
   * connected fixture itself). */
  lanUrl: string | null;
  /** It takes a firmware update over the mesh (its loader said so; never the connected one). */
  meshOta: boolean;
  /** Its brightness (0..1) as its last status said (proto3 omits 0); null: the connected one. */
  brightness: number | null;
}

export interface MeshSectionModel {
  kind: MeshSectionKind;
  meshName: string;
  /** One status line under the heading. */
  status: string;
  members: MeshMemberRow[];
  pending: MeshPendingInfo[];
  /** The "Control the whole mesh" switch works on this connection. */
  canControl: boolean;
  /** A Splanc bridge is among the members (its status marker, or the roster's name for it). */
  bridgeMember: boolean;
  /** The mesh's mode (members only; null otherwise): "open" is show mode (§7.3a). */
  mode: MeshModeName | null;
  /** Fixtures in no mesh the mesh hears (owner only; docs/design/mesh-discovery-invite.md). */
  nearby: MeshNearbyRow[];
  /** Other meshes in range. */
  nearbyMeshes: number;
  /** Why it can't join a mesh by itself (or its mesh can't turn on), and what to do; null
   * when nothing is in the way. */
  listenNote: MeshListenNote | null;
}

/** One fixture in the section's "Nearby" list. */
export interface MeshNearbyRow {
  node: number;
  title: string;
  /** "Strong signal · over Bluetooth · heard by Kitchen". */
  detail: string;
  /** Join works now (it said who it is, its pairing window is open, nobody controls it). */
  canJoin: boolean;
  /** Why not, when it can't (one sentence), or what will happen. */
  hint: string;
  /** After Join, the fixture waits for a touch on it (its pairing window is closed). */
  needsTouch: boolean;
  info: MeshNearbyInfo;
}

const KIND_NAME = ["Splanc lamp", "Splanc P4 lamp", "Splanc bridge"];

function signalWord(rssi: number | undefined): string {
  if (rssi === undefined || rssi === 0) return "";
  return rssi >= -55 ? "Strong signal" : rssi >= -70 ? "Good signal" : "Weak signal";
}

/** The Nearby rows for the section: `name(node)` names members (the one hearing it). */
export function nearbyRows(list: MeshNearbyInfo[] | undefined, name: (node: number) => string): MeshNearbyRow[] {
  return (list ?? []).map((n) => {
    const who = `${KIND_NAME[n.kind ?? 0] ?? KIND_NAME[0]} ${n.node.toString(16).toUpperCase().padStart(4, "0")}`;
    const parts = [signalWord(n.rssi), n.via === 2 ? "over Bluetooth" : "over Wi-Fi", n.heardBy ? `heard by ${name(n.heardBy)}` : ""].filter(Boolean);
    const known = canInvite(n);
    // Outside its pairing window a fixture holds the invite for a minute, for a touch on it.
    // One without a touch sensor can't be touched: say how to open the window instead.
    const needsTouch = !n.invitable && !!n.touch;
    const canJoin = known && !n.busy && (!!n.invitable || needsTouch);
    const hint = !known
      ? "Still finding out what it is. It can be added in a moment."
      : n.busy
        ? "Someone is using it from their phone right now."
        : n.invitable
          ? "Ready to join. It joins by itself when you press Join."
          : needsTouch
            ? "Press Join, then touch the lamp within a minute to confirm."
            : "Switched on more than 10 minutes ago. Turn it off and on again, then press Join.";
    return { node: n.node, title: who, detail: parts.join(" · "), canJoin, hint, needsTouch, info: n };
  });
}

/** One line on what the mode means, for the Mesh section. */
export function meshModeLine(mode: MeshModeName): string {
  switch (mode) {
    case "open":
      return "Open (show mode): any Splanc fixture nearby that is not in a mesh joins this one by itself.";
    case "locked":
      return "Locked: only fixtures you approved can join.";
    default:
      return "Closed: only fixtures you add join.";
  }
}

// 3: synced, but no quorum of peers for 5 s (#1424; older firmware never reports it).
const SYNC = ["time not synced yet", "syncing time", "time synced", "time sync degraded"];

export function nodeLabel(node: number): string {
  return `Fixture ${node.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** What a Splanc bridge in the mesh is called when the app has no name for it (issue #697). */
export const BRIDGE_LABEL = "Splanc bridge";

/** A pending joiner's name: a bridge says it is one (its join's firmware marker). */
export function pendingLabel(p: MeshPendingInfo): string {
  return isBridgeFirmware(p.firmware) ? BRIDGE_LABEL : nodeLabel(p.node ?? 0);
}

function memberDetail(m: MeshMemberInfo, self: boolean): string {
  const parts: string[] = isBridgeFirmware(m.firmware) ? ["Bridge"] : [];
  const sync = m.sync ?? 0;
  parts.push(sync === 3 ? "Time sync degraded" : sync === 2 ? "Time synced" : sync === 1 ? "Syncing time" : "Not synced yet");
  if (self) parts.push("connected to this phone");
  else if (m.rssi) parts.push(`${m.rssi} dBm`);
  else parts.push("via another fixture");
  if (m.fps) parts.push(`${m.fps} fps`);
  return parts.join(" · ");
}

export interface MeshListenNote {
  title: string;
  body: string;
  /** "warn": it can't (too many LEDs, no memory); "info": a passing state. */
  tone: "warn" | "info";
}

/** The plain-words reason a fixture in no mesh isn't listening (MeshState.listen), and
 * what the user can do; null when it is listening, or the firmware doesn't say. */
export function meshListenNote(l: MeshListenInfo | undefined): MeshListenNote | null {
  if (!l?.state) return null;
  const leds = l.leds ?? 0;
  const fewer = l.maxLeds ? `about ${l.maxLeds} or fewer` : "fewer";
  if (l.tooManyLeds && (l.state === 3 || l.state === 5)) {
    return {
      tone: "warn",
      title: "Too many LEDs to join a mesh by itself",
      body:
        `This lamp has ${leds ? `${leds} LEDs` : "so many LEDs"} configured, which leaves too little memory for the mesh. ` +
        `It keeps playing on its own. To link it with your other lamps, set ${fewer} LEDs in Hardware Setup and restart it.`,
    };
  }
  switch (l.state) {
    case 2:
      return { tone: "info", title: "Paused while a phone is connected over Bluetooth", body: "It listens for a mesh again when the phone disconnects." };
    case 3:
      return { tone: "info", title: "Waiting for memory to listen for a mesh", body: "It tries again by itself, so there's nothing to do. If it keeps waiting, restart it." };
    case 4:
      return { tone: "info", title: "Not listening for a mesh", body: "Listening was turned off on this lamp (MESH DISCOVER off). Add it to a mesh from here instead." };
    case 5:
      return { tone: "warn", title: "Its mesh can't turn on", body: "It doesn't have enough free memory for the mesh right now. Restart it; if it keeps happening, set fewer LEDs in Hardware Setup." };
    case 7:
      return {
        tone: "warn",
        title: "Low on memory with this many LEDs",
        body:
          `This lamp stays in its mesh, but with ${leds ? `${leds} LEDs` : "this many LEDs"} it has less free memory than it should, so a phone or the app may not always connect to it. ` +
          `To give it room, set ${fewer} LEDs in Hardware Setup and restart it.`,
      };
    default:
      return null;
  }
}

/** The section for `s` (the connected fixture's state), `rec` (this app's record of its
 * mesh, if any) and `selfName` (the connected fixture's name). */
export function meshSectionModel(s: MeshStateInfo | null, rec: MeshRecord | undefined, selfName: string): MeshSectionModel {
  const base: MeshSectionModel = { kind: "none", meshName: "", status: "", members: [], pending: [], canControl: false, bridgeMember: false, mode: null, nearby: [], nearbyMeshes: 0, listenNote: null };
  if (!s || !s.on) {
    const link = "Link this fixture with your other Splanc fixtures so they change together, on the same frame.";
    return { ...base, status: s?.discovering ? `${link} Until then it joins any open mesh (show mode) it hears nearby.` : link, listenNote: meshListenNote(s?.listen) };
  }
  const meshName = rec?.name ?? "Mesh";
  if (!isMemberOf(s)) {
    const waiting = s.phase === 2;
    return {
      ...base,
      kind: "joining",
      meshName,
      status: s.discovering ? "Joining an open mesh nearby…" : waiting ? `Waiting to be admitted to “${meshName}”` : `Looking for “${meshName}”…`,
    };
  }
  const closed = !!s.adminKey;
  const kind: MeshSectionKind = !closed ? "dev" : rec ? "admin" : "foreign";
  const byNode = new Map((rec?.members ?? []).map((m) => [m.node, m]));
  const selfState: MeshMemberInfo = { node: s.node ?? 0, sync: s.sync ?? 0, timeErrUs: s.timeErrUs ?? 0 };
  const rows: MeshMemberRow[] = [selfState, ...meshPeers(s)].map((m, i) => {
    const self = i === 0;
    const r = byNode.get(m.node);
    return {
      node: m.node,
      name: self ? selfName : r?.label || (isBridgeFirmware(m.firmware) ? BRIDGE_LABEL : nodeLabel(m.node)),
      self,
      detail: memberDetail(m, self),
      synced: m.sync === 2,
      keyHash: r?.keyHash ?? null,
      lanUrl: self ? null : memberLanUrl(m),
      meshOta: !self && m.meshOta === true,
      brightness: self ? null : Math.min(1, (m.brightness ?? 0) / 255),
    };
  });
  const n = rows.length;
  // A bridge in the mesh (issue #697) is not a fixture: counted apart.
  const b = [selfState, ...meshPeers(s)].filter((m) => isBridgeFirmware(m.firmware)).length;
  const f = n - b;
  const status = `${f} fixture${f === 1 ? "" : "s"}${b ? (b === 1 ? " and the bridge" : ` and ${b} bridges`) : ""} · ${SYNC[s.sync ?? 0] ?? SYNC[0]}`;
  return {
    kind,
    meshName: kind === "dev" ? "Mesh" : kind === "foreign" ? "A mesh from another device" : meshName,
    status,
    members: rows,
    pending: kind === "admin" ? s.pending ?? [] : [],
    canControl: n > 1 && (kind === "dev" || (kind === "admin" && !!s.session)),
    bridgeMember: b > 0 || rows.some((r) => !r.self && byNode.get(r.node)?.label === BRIDGE_LABEL && byNode.get(r.node)?.deviceId === ""),
    mode: meshModeName(s.mode),
    // Inviting is the owner's alone (a delegate's gateway refuses it).
    nearby: kind === "admin" && rec?.role === "admin" ? nearbyRows(s.nearby, (n) => rows.find((r) => r.node === n)?.name ?? nodeLabel(n)) : [],
    nearbyMeshes: kind === "admin" ? (s.nearbyMeshes ?? []).length : 0,
    // A member that rejoined its mesh short of memory (many LEDs) says so (listen state 7).
    listenNote: s.listen?.state === 7 ? meshListenNote(s.listen) : null,
  };
}

/** One member's outcome in a whole-mesh change. */
export interface MeshResultRow {
  node: number;
  name: string;
  ok: boolean;
  text: string;
}

export interface MeshResultSummary {
  /** "Reached all 4 fixtures" / "Reached 3 of 4 fixtures". */
  line: string;
  rows: MeshResultRow[];
  allOk: boolean;
  /** Still waiting for some members (the firmware's timeout hasn't run out). */
  partial: boolean;
}

const MEMBER_STATUS = ["MESH_MEMBER_OK", "MESH_MEMBER_MISSING", "MESH_MEMBER_REFUSED", "MESH_MEMBER_FAILED"];

/** A pushed `mesh.result` (per-member answers to a whole-mesh change, e.g. an effect share)
 * as what the user needs: which fixtures got it and which didn't, and why. The connected
 * fixture's own answer (`gatewayStatus`) counts as one more row. */
export function meshResultSummary(
  r: { members?: { node: number; status?: string | number; latencyMs?: number }[]; complete?: boolean; gatewayStatus?: number },
  name: (node: number) => string,
  self?: { node: number; name: string },
): MeshResultSummary {
  const rows: MeshResultRow[] = [];
  if (self) {
    const ok = !r.gatewayStatus;
    rows.push({ node: self.node, name: self.name, ok, text: ok ? "Got it" : "Refused it" });
  }
  for (const m of r.members ?? []) {
    const st = typeof m.status === "number" ? (MEMBER_STATUS[m.status] ?? String(m.status)) : (m.status ?? "MESH_MEMBER_OK");
    const ok = st === "MESH_MEMBER_OK";
    const text = ok
      ? m.latencyMs
        ? `Got it in ${m.latencyMs} ms`
        : "Got it"
      : st === "MESH_MEMBER_MISSING"
        ? "Didn't answer in time"
        : st === "MESH_MEMBER_REFUSED"
          ? "Refused it"
          : "Couldn't apply it";
    rows.push({ node: m.node, name: name(m.node), ok, text });
  }
  const good = rows.filter((x) => x.ok).length;
  const n = rows.length;
  const allOk = n > 0 && good === n;
  return {
    line: n === 0 ? "No fixture answered" : allOk ? `Reached all ${n} fixtures` : `Reached ${good} of ${n} fixtures`,
    rows,
    allOk,
    partial: r.complete === false,
  };
}
