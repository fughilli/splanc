/**
 * What the device sheet's Mesh section shows, from the connected fixture's `get_mesh` and
 * the meshes this app administers (pure: no DOM, unit-tested).
 */

import {
  capitalized,
  isBridgeFirmware,
  memberLanUrl,
  memberMeshTime,
  MESH_TIME_ADVICE,
  MESH_TIME_TEXT,
  meshModeName,
  meshPeers,
  quietText,
  selfMeshTime,
  type MeshListenInfo,
  type MeshMemberInfo,
  type MeshModeName,
  type MeshNearbyInfo,
  type MeshPendingInfo,
  type MeshStateInfo,
  type MeshTime,
} from "../../net/mesh";
import { canInvite, isMemberOf, keyEpochOlder } from "../../net/meshAdmin";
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
  /** What its clock's state means for the user, when there is something to say. */
  advice: string | null;
  /** Its device-key hash when this app knows it (what removing it needs). */
  keyHash: string | null;
  /** Its own app server, from the address it told the mesh (null: none said; the
   * connected fixture itself). */
  lanUrl: string | null;
}

export interface MeshSectionModel {
  kind: MeshSectionKind;
  meshName: string;
  /** The connected fixture's own node in the mesh (0: in none). */
  node: number;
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
  /** This app administers the mesh, and the fixture is alone in it with a key from before the
   * mesh's last change (it was off then). It can also catch up by itself shortly after a start:
   * OlderKeyWait says when to tell the user. */
  olderKey: boolean;
  /** In a mesh this app has no key for: whether its way out is open now, only by the off/on
   * steps, or not in its firmware. null: not such a lamp. */
  wayOut: "open" | "steps" | "update" | null;
  /** Joining, though it was given everything it needs to be in the mesh: nobody has to approve
   * it. Every join passes through this for a few seconds; OlderKeyWait says when to tell the
   * user it is stuck. */
  cantJoin: boolean;
}

/** The status line of a fixture that stays in `cantJoin`. */
export function cantJoinLine(meshName: string): string {
  return `Not in “${meshName}” yet. If this doesn't change, remove the lamp from the mesh and add it again.`;
}

/** How long a fixture gets to catch up (or join) by itself before the section says it didn't. */
export const OLDER_KEY_WAIT_MS = 60_000;
/** Not looked at for this long (the sheet was closed; the poll is 3 s): the wait starts again. */
const OLDER_KEY_GAP_MS = 15_000;

/** The wait before the older-key note (or the can't-join line), for one connection: it outlives
 * a re-rendered sheet. */
export class OlderKeyWait {
  private since = 0;
  private seen = 0;

  /** Note whether it is so now; true once it has been so for OLDER_KEY_WAIT_MS. */
  due(now: boolean, nowMs: number): boolean {
    if (!now) {
      this.seen = 0;
      return false;
    }
    if (!this.seen || nowMs - this.seen > OLDER_KEY_GAP_MS) this.since = nowMs;
    this.seen = nowMs;
    return nowMs - this.since >= OLDER_KEY_WAIT_MS;
  }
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
  /** What the button says. */
  action: string;
  /** How this app's invite goes, once Join was pressed. */
  invite?: InviteOutcome;
  /** null: it was invited, and the mesh does not hear it as a nearby fixture any more. */
  info: MeshNearbyInfo | null;
}

/** An invite this app sent: what the row says until it is over. */
export interface InviteTry {
  node: number;
  title: string;
  needsTouch: boolean;
  /** Date.now() of the last press of Join. */
  atMs: number;
  /** This app asks again by itself (it does so once): the gateway refused the invite, or it
   * expired. */
  renewed?: boolean;
  /** Date.now() since when this app waits for the fixture to be heard again, to ask then. */
  checkingMs?: number;
  /** The nonce that was refused. */
  oldNonce?: number;
  /** It was not heard again in time, or the second invite was refused too. */
  unheard?: boolean;
}

/** The invite of `t` needs a nonce of now: check the lamp again, then ask once more. */
export function checkAgain(t: InviteTry, oldNonce: number | undefined, nowMs: number): void {
  if (t.renewed) {
    delete t.checkingMs;
    t.unheard = true;
    return;
  }
  t.renewed = true;
  t.checkingMs = nowMs;
  if (oldNonce !== undefined) t.oldNonce = oldNonce;
}

/** How long to wait for a fixture to be heard again: over Bluetooth a member has to win a link
 * to it first. */
export const CHECK_FOR_MS = 45_000;

/** Whether the gateway says the invite is no use any more: the nonce it named got too old, so the
 * fixture may refuse it without a word (issue #1814). */
export function inviteExpired(node: number, s: MeshStateInfo): boolean {
  const st = s.invites?.find((i) => i.node === node)?.state;
  return st === 4 || st === "MESH_INVITE_EXPIRED";
}

export type InviteOutcome = "asking" | "checking" | "joined" | "gaveUp";

/** How long the gateway keeps inviting (firmware invite.rs INVITE_FOR_US), and how long after
 * the press a fixture that joined keeps its row. */
export const INVITE_FOR_MS = 90_000;
export const JOINED_SHOWN_MS = 120_000;

/** How an invite went, from the gateway's state: a member now; or what the gateway says; or,
 * with firmware that does not say, given up once it has had its time. */
export function inviteOutcome(t: InviteTry, s: MeshStateInfo, nowMs: number): InviteOutcome {
  if ((s.members ?? []).some((m) => m.node === t.node)) return "joined";
  if (t.unheard) return "gaveUp";
  if (t.checkingMs !== undefined) return "checking";
  const st = s.invites?.find((i) => i.node === t.node)?.state;
  if (st === 2 || st === "MESH_INVITE_JOINED") return "joined";
  if (st === 3 || st === "MESH_INVITE_GAVE_UP") return "gaveUp";
  // Asked again by itself with a nonce of now (meshSection); given up if that expired too.
  if (inviteExpired(t.node, s)) return t.renewed ? "gaveUp" : "checking";
  return nowMs - t.atMs > INVITE_FOR_MS ? "gaveUp" : "asking";
}

/** The rows with this app's invites worked in: an invited fixture keeps its row, and says how
 * it goes, until it has joined or the owner tries again. */
export function withInvites(rows: MeshNearbyRow[], tries: Iterable<InviteTry>, s: MeshStateInfo, nowMs: number): MeshNearbyRow[] {
  const out = [...rows];
  const all = [...tries];
  // An invite sent before this section was opened (or by another phone): the gateway knows it.
  for (const i of s.invites ?? []) {
    const row = rows.find((r) => r.node === i.node);
    if (row && (i.ageS ?? 0) < 600 && !all.some((t) => t.node === i.node)) all.push({ node: i.node, title: row.title, needsTouch: row.needsTouch, atMs: nowMs - (i.ageS ?? 0) * 1000, renewed: true });
  }
  for (const t of all) {
    const invite = inviteOutcome(t, s, nowMs);
    if (invite === "joined" && nowMs - t.atMs > JOINED_SHOWN_MS) continue;
    const i = out.findIndex((r) => r.node === t.node);
    const row = i >= 0 ? out[i]! : null;
    const heard = row?.info ?? null;
    const base = { node: t.node, title: t.title, needsTouch: t.needsTouch, info: heard, invite };
    const next: MeshNearbyRow =
      invite === "joined"
        ? { ...base, detail: "", canJoin: false, action: "", hint: "Joined. It is in this mesh now." }
        : invite === "asking"
          ? { ...base, detail: row?.detail ?? "", canJoin: false, action: "Joining…", hint: t.needsTouch ? "Touch the lamp now to let it join." : "Asking it to join. This can take up to a minute and a half." }
          : invite === "checking"
            ? { ...base, detail: row?.detail ?? "", canJoin: false, action: "Checking…", hint: "Checking the lamp again…" }
          : t.unheard && row && !row.canJoin
            ? { ...base, detail: row.detail, canJoin: false, action: "Try again", hint: "It didn't answer just now. Check that it is switched on; you can try again as soon as it does." }
          : row
            ? { ...base, detail: row.detail, canJoin: row.canJoin, action: "Try again", hint: row.canJoin ? "It didn't join yet. Try again, or move it closer to a fixture of this mesh first." : `It didn't join yet. ${row.hint}` }
            : { ...base, detail: "", canJoin: false, action: "", hint: "It didn't join yet, and the mesh doesn't hear it any more. Check that it is switched on; it shows up here again when it is heard." };
    if (i >= 0) out[i] = next;
    else out.unshift(next);
  }
  return out;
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
    // A mesh heard from it before, but not lately enough to invite it: it is asked again.
    const known = canInvite(n);
    // Outside its pairing window a fixture holds the invite for a minute, for a touch on it.
    // One without a touch sensor can't be touched: say how to open the window instead.
    const needsTouch = !n.invitable && !!n.touch;
    const canJoin = known && !n.busy && (!!n.invitable || needsTouch);
    const hint = !known
      ? n.firmware
        ? "Checking on it. You can add it in a moment."
        : "Still finding out what it is. It can be added in a moment."
      : n.busy
        ? "Someone is using it from their phone right now."
        : n.invitable
          ? "Ready to join. It joins by itself when you press Join."
          : needsTouch
            ? "Press Join, then touch the lamp within a minute to confirm."
            : "Switched on more than 10 minutes ago. Turn it off and on again, then press Join.";
    return { node: n.node, title: who, detail: parts.join(" · "), canJoin, hint, needsTouch, action: "Join", info: n };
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

export function nodeLabel(node: number): string {
  return `Fixture ${node.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** What a Splanc bridge in the mesh is called when the app has no name for it (issue #697). */
export const BRIDGE_LABEL = "Splanc bridge";

/** A pending joiner's name: a bridge says it is one (its join's firmware marker). */
export function pendingLabel(p: MeshPendingInfo): string {
  return isBridgeFirmware(p.firmware) ? BRIDGE_LABEL : nodeLabel(p.node ?? 0);
}

function memberDetail(m: MeshMemberInfo, time: MeshTime, self: boolean): string {
  const parts: string[] = isBridgeFirmware(m.firmware) ? ["Bridge"] : [];
  parts.push(capitalized(MESH_TIME_TEXT[time]));
  const quiet = self ? null : quietText(m);
  if (quiet) parts.push(quiet);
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
export function meshSectionModel(s: MeshStateInfo | null, rec: MeshRecord | undefined, selfName: string, canWayOut = false): MeshSectionModel {
  const base: MeshSectionModel = { kind: "none", meshName: "", node: 0, status: "", members: [], pending: [], canControl: false, bridgeMember: false, mode: null, nearby: [], nearbyMeshes: 0, listenNote: null, olderKey: false, cantJoin: false, wayOut: null };
  if (!s || !s.on) {
    const link = "Link this fixture with your other Splanc fixtures so they change together, on the same frame.";
    return { ...base, status: s?.discovering ? `${link} Until then it joins any open mesh (show mode) it hears nearby.` : link, listenNote: meshListenNote(s?.listen) };
  }
  const meshName = rec?.name ?? "Mesh";
  const locked = !!s.adminKey && !rec;
  const wayOut = !locked ? null : (s.wayOutS ?? 0) > 0 ? "open" : canWayOut ? "steps" : "update";
  if (!isMemberOf(s)) {
    const waiting = s.phase === 2;
    const cantJoin = waiting && !!s.siteSecret && !s.discovering;
    return {
      ...base,
      kind: "joining",
      meshName,
      node: s.node ?? 0,
      cantJoin,
      status: s.discovering ? "Joining an open mesh nearby…" : cantJoin ? `Joining “${meshName}”…` : waiting ? `Waiting to be admitted to “${meshName}”` : `Looking for “${meshName}”…`,
      wayOut,
    };
  }
  const closed = !!s.adminKey;
  const kind: MeshSectionKind = !closed ? "dev" : rec ? "admin" : "foreign";
  const byNode = new Map((rec?.members ?? []).map((m) => [m.node, m]));
  const selfState: MeshMemberInfo = { node: s.node ?? 0, sync: s.sync ?? 0, timeErrUs: s.timeErrUs ?? 0 };
  const rows: MeshMemberRow[] = [selfState, ...meshPeers(s)].map((m, i) => {
    const self = i === 0;
    const r = byNode.get(m.node);
    const time = self ? selfMeshTime(s) : memberMeshTime(m);
    return {
      node: m.node,
      name: self ? selfName : r?.label || (isBridgeFirmware(m.firmware) ? BRIDGE_LABEL : nodeLabel(m.node)),
      self,
      detail: memberDetail(m, time, self),
      synced: time === "synced" && (self || quietText(m) === null),
      advice: MESH_TIME_ADVICE[time] ?? null,
      keyHash: r?.keyHash ?? null,
      lanUrl: self ? null : memberLanUrl(m),
    };
  });
  const n = rows.length;
  // A bridge in the mesh (issue #697) is not a fixture: counted apart.
  const b = [selfState, ...meshPeers(s)].filter((m) => isBridgeFirmware(m.firmware)).length;
  const f = n - b;
  const time = selfMeshTime(s);
  const advice = MESH_TIME_ADVICE[time];
  const status = `${f} fixture${f === 1 ? "" : "s"}${b ? (b === 1 ? " and the bridge" : ` and ${b} bridges`) : ""} · ${MESH_TIME_TEXT[time]}${advice ? `. ${advice}` : ""}`;
  return {
    kind,
    meshName: kind === "dev" ? "Mesh" : kind === "foreign" ? "A mesh from another device" : meshName,
    node: s.node ?? 0,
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
    olderKey: kind === "admin" && n === 1 && keyEpochOlder(s.keyEpoch, rec?.keyEpoch),
    wayOut,
    cantJoin: false,
  };
}

/** The lamps of mesh `rec` that don't answer right now: not heard lately, or only in this app's
 * list. They miss a key change. `except` is the lamp the change is meant to shut out. */
export function lampsNotAnswering(s: MeshStateInfo | null, rec: MeshRecord, except = 0): string[] {
  const peers = meshPeers(s);
  const heard = new Set([s?.node ?? 0, ...peers.filter((m) => quietText(m) === null).map((m) => m.node)]);
  const label = (node: number): string => rec.members.find((m) => m.node === node)?.label || nodeLabel(node);
  const nodes = new Set([...rec.members.map((m) => m.node), ...peers.map((m) => m.node)]);
  return [...nodes].filter((n) => n !== except && !heard.has(n)).map(label);
}

/** What a key change means for them, for the dialog before it; "" when every lamp answers. */
export function keyChangeWarning(names: string[]): string {
  if (!names.length) return "";
  const one = names.length === 1;
  // At most four names, so that the dialog fits a phone.
  const shown = names.length > 4 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  const list = one ? names[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
  return (
    `${list} ${one ? "doesn't" : "don't"} answer right now. Switch ${one ? "it" : "them"} on first and wait a minute: ` +
    `a lamp that misses the new keys has to be removed from the mesh and added again.`
  );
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
