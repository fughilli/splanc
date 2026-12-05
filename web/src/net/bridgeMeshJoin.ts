/**
 * "Add bridge to mesh" (desk D-629; issue #697): the app puts a paired Splanc bridge into one
 * of the meshes it administers, the steps a person did by hand before (`splanc-bridge mesh
 * join` over SSH, then Admit in a lamp's Mesh section):
 *
 *   ask      the bridge's `mesh` live query, action join, with the mesh id and its admin
 *            public key (agent/src/bridge/mesh.ts BridgeMesh.join; pimesh provisions itself
 *            and asks to join on its own radio, by approval)
 *   heard    a meshed fixture this phone is connected to (the gateway, unlocked with this
 *            phone's grant) lists the bridge as waiting to join: matched by its device-key
 *            hash, which the bridge's status reports
 *   admit    the gateway admits it (mesh_admin admit), and the app keeps it in the mesh's
 *            roster as "Splanc bridge"
 *   member   the bridge reports itself a member
 *   delegate the admin key certifies the bridge's own delegate key (revocable, listed under
 *            "People with access"), and the bridge keeps the certificate: it may then relay
 *            control to the whole mesh (its AI tools' mesh_send)
 *
 * Pure apart from the injected I/O (unit-tested in tests/bridgeMeshJoin.test.ts); the screen is
 * ui/screens/bridgeMeshFlow.ts. No secret crosses to the bridge: only the mesh id, the admin
 * PUBLIC key and a certificate for a key the bridge made itself.
 */

import { MeshAdminFailure, admitPending, type MeshAdminClient } from "./meshAdmin";
import { isBridgeFirmware, type MeshPendingInfo } from "./mesh";
import { fromHex, toHex } from "./meshKeys";

/** The bridge's `mesh` query answer (agent/src/bridge/live.ts LiveMux.mesh: its MeshSummary
 * plus its keys' public halves). */
export interface BridgeMeshStatus {
  /** pimesh answers (false: no mesh radio service on this bridge). */
  available: boolean;
  node?: number;
  phase?: "off" | "searching" | "joining" | "member";
  mesh_id?: number;
  channel_ok?: boolean;
  channel?: number | null;
  neighbours?: number;
  delegated?: boolean;
  /** The bridge's own one-line summary ("Mesh: waiting for approval in the app"). */
  text: string;
  /** SHA-256(device key)[..8], hex: what the gateway's pending list names. */
  key_hash?: string;
  device_key?: string;
  /** The bridge's delegate key (65 B, hex): what the app certifies. */
  delegate_key?: string;
}

/** Normalise a `mesh` reply (an old agent may leave fields out). */
export function parseBridgeMeshStatus(x: unknown): BridgeMeshStatus {
  const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
  const phase = typeof o["phase"] === "string" && ["off", "searching", "joining", "member"].includes(o["phase"]) ? (o["phase"] as BridgeMeshStatus["phase"]) : undefined;
  const out: BridgeMeshStatus = { available: o["available"] === true, text: typeof o["text"] === "string" ? o["text"] : "" };
  if (typeof o["node"] === "number") out.node = o["node"];
  if (phase) out.phase = phase;
  if (typeof o["mesh_id"] === "number") out.mesh_id = o["mesh_id"] >>> 0;
  if (typeof o["channel_ok"] === "boolean") out.channel_ok = o["channel_ok"];
  if (typeof o["channel"] === "number" || o["channel"] === null) out.channel = o["channel"] as number | null;
  if (typeof o["neighbours"] === "number") out.neighbours = o["neighbours"];
  if (typeof o["delegated"] === "boolean") out.delegated = o["delegated"];
  for (const k of ["key_hash", "device_key", "delegate_key"] as const) if (typeof o[k] === "string" && o[k]) out[k] = (o[k] as string).toLowerCase();
  return out;
}

/** One `mesh` round trip to the bridge (over its live connection, relay or LAN). */
export interface BridgeMeshLink {
  mesh(action: "status" | "join" | "leave" | "delegate", args?: Record<string, unknown>): Promise<BridgeMeshStatus>;
}

/** Where the bridge stands for `meshId`, before anything is changed (the first screen). */
export type BridgeMeshStart =
  /** Its software has no mesh radio (an image before #704, or splanc-mesh is down). */
  | "no-radio"
  /** Already a member of this mesh: only the delegation may be missing. */
  | "member-here"
  /** A member of, or joining, another mesh: adding it here moves it. */
  | "elsewhere"
  /** Not in a mesh (or already asking to join this one). */
  | "ready";

export function bridgeMeshStart(s: BridgeMeshStatus, meshId: number): BridgeMeshStart {
  if (!s.available) return "no-radio";
  const here = (s.mesh_id ?? 0) >>> 0 === meshId >>> 0;
  if (s.phase === "member") return here ? "member-here" : "elsewhere";
  if ((s.phase === "joining" || s.phase === "searching") && !here && (s.mesh_id ?? 0) !== 0) return "elsewhere";
  return "ready";
}

/** The bridge in the gateway's pending list: by its device-key hash, else (an agent that
 * doesn't report it) the one pending joiner that says it is a bridge. */
export function findPendingBridge(pending: MeshPendingInfo[] | undefined, keyHashHex: string | undefined): MeshPendingInfo | null {
  const list = pending ?? [];
  if (keyHashHex) return list.find((p) => p.keyHash && toHex(p.keyHash) === keyHashHex) ?? null;
  const bridges = list.filter((p) => isBridgeFirmware(p.firmware));
  return bridges.length === 1 ? bridges[0]! : null;
}

export type JoinStage = "ask" | "heard" | "admit" | "member" | "delegate";
export const JOIN_STAGES: readonly JoinStage[] = ["ask", "heard", "admit", "member", "delegate"];
export type StageState = "waiting" | "busy" | "ok" | "err";

export interface StageView {
  stage: JoinStage;
  state: StageState;
  title: string;
  text: string;
}

const TITLES: Record<JoinStage, string> = {
  ask: "Bridge asks to join",
  heard: "A fixture hears it",
  admit: "Admitted",
  member: "In the mesh",
  delegate: "Can send to the whole mesh",
};

export function initialStages(): StageView[] {
  return JOIN_STAGES.map((stage) => ({ stage, state: "waiting", title: TITLES[stage], text: "Waiting…" }));
}

export interface JoinDeps {
  bridge: BridgeMeshLink;
  /** The meshed fixture this phone is connected to, already unlocked with its grant (null
   * when the bridge is already a member: nothing to admit). */
  gateway: MeshAdminClient | null;
  meshId: number;
  /** The mesh's admin public key (65 B). */
  adminPublic: Uint8Array;
  /** Keep the admitted bridge in the mesh's roster. */
  remember(node: number, keyHashHex: string): Promise<void>;
  /** Certify the bridge's delegate key (meshStore.certifyKey); returns the certificate. */
  certify(key: Uint8Array): Promise<Uint8Array>;
  sleep(ms: number): Promise<void>;
  now(): number;
  aborted(): boolean;
  /** How long the gateway may take to hear the bridge's join (default 45 s). */
  heardTimeoutMs?: number;
  /** How long the bridge may take to call itself a member once admitted (default 30 s). */
  memberTimeoutMs?: number;
  pollMs?: number;
}

export class JoinAborted extends Error {
  constructor() {
    super("stopped");
    this.name = "JoinAborted";
  }
}

/** Run the join. `onStage` sees every change (the screen re-renders); throws on the first
 * stage that fails, with that stage marked "err" and its text saying why and what to do. */
export async function runBridgeJoin(d: JoinDeps, start: BridgeMeshStatus, onStage: (stages: StageView[]) => void): Promise<BridgeMeshStatus> {
  const stages = initialStages();
  const poll = d.pollMs ?? 1500;
  const set = (stage: JoinStage, state: StageState, text: string): void => {
    const s = stages.find((x) => x.stage === stage)!;
    s.state = state;
    s.text = text;
    onStage(stages.map((x) => ({ ...x })));
  };
  const check = (): void => {
    if (d.aborted()) throw new JoinAborted();
  };
  let current: JoinStage = "ask";
  const fail = (text: string): never => {
    set(current, "err", text);
    throw new Error(text);
  };
  try {
    let status = start;
    const meshId = d.meshId >>> 0;

    // 1. Ask (skipped for a bridge already in this mesh: only its delegation is left).
    const already = bridgeMeshStart(start, meshId) === "member-here";
    if (already) {
      for (const st of ["ask", "heard", "admit"] as const) set(st, "ok", "Already done");
    } else {
      set("ask", "busy", "Sending it the mesh's id and public key…");
      try {
        status = await d.bridge.mesh("join", { mesh_id: meshId, admin_key: toHex(d.adminPublic) });
      } catch (e) {
        fail(`The bridge said: ${(e as Error).message}`);
      }
      check();
      set("ask", "ok", "Asking to join on its own radio");

      // 2. Heard: the gateway lists it as waiting.
      current = "heard";
      const gateway = d.gateway;
      if (!gateway) return fail("Connect to a fixture in this mesh first.");
      set("heard", "busy", "Listening for it…");
      const until = d.now() + (d.heardTimeoutMs ?? 45_000);
      let pending: MeshPendingInfo | null = null;
      for (;;) {
        check();
        const g = await gateway.getMesh().catch(() => null);
        pending = findPendingBridge(g?.pending, status.key_hash);
        if (pending) break;
        // Already admitted (a retry after the admit went through).
        if (status.phase === "member" && (status.mesh_id ?? 0) >>> 0 === meshId) break;
        if (d.now() >= until) {
          fail(
            status.channel_ok === false
              ? `${status.text.replace(/^Mesh: /, "")}. Then try again.`
              : "None of your fixtures heard the bridge. Put it within a few metres of a lamp in this mesh, on the same Wi-Fi, and try again.",
          );
        }
        await d.sleep(poll);
        status = await d.bridge.mesh("status").catch(() => status);
      }
      set("heard", "ok", pending ? "Heard nearby" : "Already admitted");

      // 3. Admit.
      current = "admit";
      if (pending) {
        set("admit", "busy", "Admitting it…");
        try {
          await admitPending(gateway, pending);
        } catch (e) {
          fail(e instanceof MeshAdminFailure ? `The fixture refused: ${e.message}` : (e as Error).message);
        }
        if (pending.node && pending.keyHash) await d.remember(pending.node, toHex(pending.keyHash));
      }
      check();
      set("admit", "ok", "Admitted by this phone");
    }

    // 4. Member.
    current = "member";
    set("member", "busy", "Waiting for it to join…");
    const until = d.now() + (d.memberTimeoutMs ?? 30_000);
    for (;;) {
      check();
      if (status.phase === "member" && (status.mesh_id ?? 0) >>> 0 === meshId) break;
      if (d.now() >= until) fail("It was admitted but hasn't finished joining. Leave it a minute, then open this again.");
      await d.sleep(poll);
      status = await d.bridge.mesh("status").catch(() => status);
    }
    if (already && status.node && status.key_hash) await d.remember(status.node, status.key_hash);
    const n = status.neighbours ?? 0;
    set("member", "ok", n ? `Linked to ${n} fixture${n === 1 ? "" : "s"} by radio` : "A member; finding its neighbours");

    // 5. Delegate.
    current = "delegate";
    if (status.delegated) {
      set("delegate", "ok", "Already allowed");
      return status;
    }
    if (!status.delegate_key) fail("Its software is too old to relay control. Update the bridge, then open this again.");
    set("delegate", "busy", "Allowing it to send your changes…");
    let cert: Uint8Array;
    try {
      cert = await d.certify(fromHex(status.delegate_key!));
    } catch (e) {
      return fail(`Couldn't sign its access here: ${(e as Error).message}`);
    }
    try {
      status = await d.bridge.mesh("delegate", { cert: toHex(cert) });
    } catch (e) {
      fail(`The bridge said: ${(e as Error).message}`);
    }
    set("delegate", "ok", "Revocable under People with access");
    return status;
  } catch (e) {
    if (e instanceof JoinAborted) throw e;
    const s = stages.find((x) => x.stage === current)!;
    if (s.state !== "err") set(current, "err", (e as Error).message);
    throw e;
  }
}
