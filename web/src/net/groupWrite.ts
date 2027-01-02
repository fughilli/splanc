/**
 * Group writes for the schedule and the loop builder (docs/design/loop-mode.md, the
 * loop/kiosk spec §2.5–2.6): when the connected lamp controls its whole mesh (the device
 * sheet's "Control the whole mesh"), a schedule rule, a loop page or an effect store goes
 * to every member through the gateway (`mesh_send`), and each member's answer is kept so
 * the app can say which fixtures took it ("Hall 2: effect store full").
 *
 * Several writes (a block's two rules, a loop's pages, the effects it needs) fold into one
 * per-member list: a member is OK only if every write reached it.
 */

import type { ClientMessage } from "@ledmapper/protocol";
import { deviceCanGateway, meshPeers, meshResultCode, meshResultError, type MeshResultInfo, type MeshStateInfo } from "./mesh";

/** Where a schedule / loop change goes. */
export type WriteTarget = { kind: "lamp" } | { kind: "mesh"; fixtures: number };

/** The client a group write needs (LedMapperClient). */
export interface GroupClient {
  readonly welcome: { features?: string[] } | null;
  readonly meshAll: boolean;
  readonly meshState: MeshStateInfo | null;
  meshSend(inner: ClientMessage, opts?: { timeoutMs?: number }): Promise<MeshResultInfo>;
}

/** The whole mesh when this connection controls it, others are meshed with it, and the
 * connected lamp can pass the write on (net/mesh.ts deviceCanGateway: not an ESP32-P4 lamp
 * on firmware before "mesh_gw"). */
export function writeTarget(c: Partial<GroupClient> | null | undefined): WriteTarget {
  if (!c || !deviceCanGateway(c.welcome) || !c.meshAll) return { kind: "lamp" };
  const peers = meshPeers(c.meshState).length;
  return peers > 0 ? { kind: "mesh", fixtures: peers + 1 } : { kind: "lamp" };
}

/** "this lamp" / "all 3 fixtures in this mesh". */
export function targetWords(t: WriteTarget): string {
  return t.kind === "lamp" ? "this lamp" : `all ${t.fixtures} fixtures in this mesh`;
}

/** Member codes a store share answers with (gateway feature "mesh_store"). */
export const MEMBER_STORE_FULL = 0xb021;
export const MEMBER_STORE_NO_SPACE = 0xb022;
export const MEMBER_NO_STORE = 0xb023;

const MEMBER_STATUS = ["MESH_MEMBER_OK", "MESH_MEMBER_MISSING", "MESH_MEMBER_REFUSED", "MESH_MEMBER_FAILED"];

/** One fixture's outcome over a run of group writes. */
export interface MemberOutcome {
  node: number;
  ok: boolean;
  /** "Saved", "Effect store full", "Didn't answer in time", … */
  text: string;
  /** It didn't get the change (it is off or out of reach), as against refusing it. */
  missed?: boolean;
  /** Its name, for a lamp only this phone's list of the mesh knows. */
  name?: string;
}

/** Why one member's answer failed, in words. */
export function memberText(status: string | number | undefined, code?: number): { ok: boolean; text: string; missed?: boolean } {
  const st = typeof status === "number" ? (MEMBER_STATUS[status] ?? String(status)) : (status ?? "MESH_MEMBER_OK");
  if (st === "MESH_MEMBER_OK") return { ok: true, text: "Saved" };
  if (st === "MESH_MEMBER_MISSING") return { ok: false, text: "Didn't answer in time", missed: true };
  if (st === "MESH_MEMBER_REFUSED") return { ok: false, text: "Refused it (its firmware may be too old)" };
  if (code === MEMBER_STORE_FULL) return { ok: false, text: "Effect store full: delete an effect on it first" };
  if (code === MEMBER_STORE_NO_SPACE) return { ok: false, text: "Low on flash: delete an effect on it first" };
  if (code === MEMBER_NO_STORE) return { ok: false, text: "Has no effect store (update its firmware)" };
  return { ok: false, text: "Couldn't apply it" };
}

/** Collects the members' answers over several writes. */
export class GroupOutcome {
  private readonly byNode = new Map<number, MemberOutcome>();
  /** A write the gateway itself refused (the whole write reached nobody). */
  error: string | null = null;

  /** Fold one mesh result in (the gateway's own answer counts as node `selfNode`). */
  add(r: MeshResultInfo | null, selfNode = 0): void {
    if (!r) return;
    const gw = meshResultError(r);
    if (gw) {
      this.error = gw;
      return;
    }
    if (r.gatewayStatus) this.set(selfNode, { ok: false, text: "Couldn't apply it" });
    else if (!this.byNode.has(selfNode)) this.set(selfNode, { ok: true, text: "Saved" });
    for (const m of r.members ?? []) {
      const code = (m as { code?: number }).code;
      this.set(m.node, memberText(m.status, code));
    }
  }

  /** Whether fixture `node` is in the answers. */
  has(node: number): boolean {
    return this.byNode.has(node);
  }

  /** A fixture of the mesh the gateway didn't mention: not heard lately. */
  miss(node: number, name?: string): void {
    this.set(node, { ok: false, text: "Not reached: it may be off", missed: true, ...(name ? { name } : {}) });
  }

  /** The worst answer wins: a fixture that missed one write didn't get the change. */
  private set(node: number, o: Omit<MemberOutcome, "node">): void {
    const prev = this.byNode.get(node);
    if (prev && !prev.ok) return;
    this.byNode.set(node, { node, ...o });
  }

  rows(): MemberOutcome[] {
    return [...this.byNode.values()].sort((a, b) => Number(a.ok) - Number(b.ok) || a.node - b.node);
  }

  get allOk(): boolean {
    return this.error === null && this.rows().every((r) => r.ok);
  }

  /** The mesh's other lamps that the answers don't mention: not heard lately. */
  missRest(s: MeshStateInfo | null | undefined): void {
    for (const m of meshPeers(s ?? null)) if (!this.has(m.node)) this.miss(m.node);
  }

  /** For something that isn't saved: "Playing on 3 lamps" /
   * "Playing on 2 of 3 lamps · Kitchen didn't answer". */
  actionLine(verb: string, lampName: (node: number) => string): string {
    if (this.error) return `The mesh didn't take it: ${this.error}`;
    const rows = this.rows();
    const bad = rows.filter((r) => !r.ok);
    if (rows.length === 0) return "No lamp answered";
    if (bad.length === 0) return `${verb} on ${rows.length} lamps`;
    const names = (l: MemberOutcome[]): string => (l.length > 2 ? `${l.length} lamps` : l.map((r) => r.name ?? lampName(r.node)).join(" and "));
    const silent = bad.filter((r) => r.missed);
    const not = bad.filter((r) => !r.missed);
    return [
      `${verb} on ${rows.length - bad.length} of ${rows.length} lamps`,
      ...(silent.length ? [`${names(silent)} didn't answer`] : []),
      ...(not.length ? [`${names(not)} couldn't do it`] : []),
    ].join(" · ");
  }

  /** "Saved on all 3 fixtures" / "Saved on 2 of 3 fixtures". */
  line(): string {
    if (this.error) return `The mesh didn't take it: ${this.error}`;
    const rows = this.rows();
    const ok = rows.filter((r) => r.ok).length;
    if (rows.length === 0) return "No fixture answered";
    return ok === rows.length ? `Saved on all ${rows.length} fixtures` : `Saved on ${ok} of ${rows.length} fixtures`;
  }
}

/** How a connection stands for a group write: "ready", "locked" (this phone can't open the
 * mesh, or was refused), or "alone" (open, but no other fixture has confirmed the session
 * yet: a write would reach nobody, and the gateway would never answer it). */
export type GroupReady = "ready" | "locked" | "alone";
/** Opens this connection's admin session on the mesh and waits for the other fixtures to
 * confirm it (store/meshSession.ts). `fresh` signs a new grant whatever session the fixture
 * reports. */
export type GroupUnlock = (c: object, opts: { fresh: boolean }) => Promise<GroupReady>;
let groupUnlock: GroupUnlock | null = null;
export function setGroupUnlock(fn: GroupUnlock | null): void {
  groupUnlock = fn;
}

const ALONE = "the other fixtures in this mesh didn't answer. Try again in a few seconds";

/** Before a run of group writes: make sure the connection still holds its admin session (a
 * reconnect or a restarted lamp ends it). Throws when no other fixture has confirmed it: a
 * write would reach nobody and never be answered. Quiet about "locked": the write says why. */
export async function readyForGroup(c: object): Promise<void> {
  const now = await groupUnlock?.(c, { fresh: false }).catch(() => undefined);
  if (now === "alone") throw new Error(ALONE);
}

/** Send one message to the whole mesh and fold the answers into `out`. Refused because the
 * connection's admin session is gone, it unlocks the mesh again and sends it once more (a
 * refusal applied nothing). Throws when the gateway refused it outright (still locked, busy,
 * too big): nothing was applied anywhere. */
export async function sendToGroup(c: GroupClient, inner: ClientMessage, out: GroupOutcome, timeoutMs = 4000): Promise<void> {
  let r = await c.meshSend(inner, { timeoutMs });
  if (meshResultCode(r) === "MESH_SEND_LOCKED" && groupUnlock) {
    const now = await groupUnlock(c, { fresh: true }).catch((): GroupReady => "locked");
    if (now === "alone") throw new Error(ALONE);
    if (now === "ready") r = await c.meshSend(inner, { timeoutMs });
  }
  if (meshResultCode(r) !== null) throw new Error(meshResultError(r) ?? "the mesh refused it");
  out.add(r, c.meshState?.node ?? 0);
}
