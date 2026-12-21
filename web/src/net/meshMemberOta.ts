/**
 * A mesh member's firmware update through its gateway (docs/design/mesh-discovery-invite.md
 * §19): the member may have no Wi-Fi network of its own (mesh-only, §18), so the app talks
 * to the fixture it is connected to (the gateway), which hands the member its signed
 * update (`mesh_admin.ota_handoff`) and then carries each OTA message to the member's
 * loader over the mesh (`mesh_admin.ota_tunnel`, one at a time, polled for the reply).
 *
 * `MeshMemberOtaDevice` is an `OtaDevice`, so `updateFirmware` drives it as it drives a
 * directly connected fixture: the same handoff, stream, resume and health phases. The
 * gateway keeps serving the app's controls throughout (tunnel frames only go between mesh
 * frames), so the rest of the mesh stays under control.
 *
 * Health: the member's new firmware is judged from the gateway's roster: back on the
 * mesh (a fresh uptime, or another firmware), and still there past the device's own
 * health deadline (120 s; a rollback restarts it, which the roster shows).
 */

import type { WelcomeMessage, ServerMessage } from "@ledmapper/protocol";
import type { MeshAdminOp, MeshAdminResultInfo, MeshMemberInfo, MeshStateInfo } from "./mesh";
import { b64ToBytes, decodeServer, encodeClient, type OtaStatusFlat } from "./proto";
import { OtaError, updateFirmware, type OtaDevice, type OtaOptions, type OtaResult } from "./otaUpdate";

/** What the update needs from the connection to the gateway (LedMapperClient has it). */
export interface MeshGatewayLink {
  meshAdmin(op: MeshAdminOp, timeoutMs?: number): Promise<MeshAdminResultInfo>;
  getMesh(timeoutMs?: number): Promise<MeshStateInfo>;
}

/** MeshOtaTunnel poll values (ledmapper.proto). */
// unreachable: the gateway reached the member through another one (a relay, design §19.7)
// and that one stopped answering, or no longer hears it.
const TUNNEL = { idle: 0, sending: 1, done: 2, failed: 3, unreachable: 4 } as const;

export interface MeshMemberOtaOptions {
  /** The member's uptime that counts as healthy (s): past its own 120 s deadline. */
  healthyUptimeS?: number;
  /** Poll period for the tunnel's reply (ms). */
  pollMs?: number;
  /** One tunnel message's deadline (ms): resent while the tunnel reports a failure. */
  messageMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** A link timeout the OTA driver treats as a dropped link (it resumes). */
class TunnelTimeout extends Error {
  constructor(what: string) {
    super(`no reply from the member's updater (${what})`);
    this.name = "RequestTimeoutError";
  }
}

const ADMIN_TEXT: Record<string, string> = {
  MESH_ADMIN_UNSUPPORTED: "No fixture on the mesh can reach it over Wi-Fi right now. Check it is powered, or connect to a fixture next to it and try again.",
  MESH_ADMIN_BUSY: "Another fixture is updating through this one. Try again when it is done.",
  MESH_ADMIN_ADMIN_ONLY: "Only the mesh's owner can update its fixtures.",
  MESH_ADMIN_NO_MEMORY: "The connected fixture is short of memory right now. Try again in a minute.",
  MESH_ADMIN_NO_MEMBERS: "The connected fixture has no update for it in progress.",
  // Its loader predates updates over the mesh (design §19): a bootloader updates only over USB.
  MESH_ADMIN_MEMBER_TOO_OLD:
    "This lamp's bootloader is too old to update over the mesh, and a bootloader updates only over USB. Update it once over USB; after that it updates over the mesh.",
};

function adminErr(r: MeshAdminResultInfo): string | null {
  const e = r.error;
  if (e === undefined || e === 0 || e === "MESH_ADMIN_OK") return null;
  return String(e);
}

function bytes(b: Uint8Array | string | undefined): Uint8Array {
  if (b === undefined) return new Uint8Array(0);
  return typeof b === "string" ? b64ToBytes(b) : b;
}

function flatStatus(m: Partial<OtaStatusFlat>): OtaStatusFlat {
  return {
    mode: m.mode ?? "MODE_UNKNOWN",
    state: m.state ?? "STATE_IDLE",
    version: m.version ?? 0,
    size: m.size ?? 0,
    offset: m.offset ?? 0,
    error: m.error ?? "",
    appVersion: m.appVersion ?? 0,
    appFwVersion: m.appFwVersion ?? "",
    loaderReason: m.loaderReason ?? "",
    lastResult: m.lastResult ?? "",
    loaderVersion: m.loaderVersion ?? 0,
    maxChunk: m.maxChunk ?? 0,
    slotSize: m.slotSize ?? 0,
  };
}

type Phase = "app" | "handoff" | "loader" | "installed" | "back";

export class MeshMemberOtaDevice implements OtaDevice {
  private phase: Phase = "app";
  private version = 0;
  private before: MeshMemberInfo | null = null;
  private backAt: MeshMemberInfo | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pollMs: number;
  private readonly messageMs: number;
  private readonly healthyUptimeS: number;
  /** Tunnel messages resent after the tunnel gave up on one (a lost frame run). */
  resends = 0;
  /** The gateway carries one tunnel message at a time: every use goes through this. */
  private lock: Promise<unknown> = Promise.resolve();
  /** Handshakes so far (the loader answering, the member back on the mesh): a waiter
   * resolves only on one after it registered, as on a reconnecting socket. */
  private handshakes = 0;
  /** The update ended before the member restarted (the gateway refused the handoff). */
  private ended = false;

  constructor(
    private readonly gw: MeshGatewayLink,
    readonly node: number,
    o: MeshMemberOtaOptions = {},
  ) {
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.pollMs = o.pollMs ?? 25;
    this.messageMs = o.messageMs ?? 20_000;
    this.healthyUptimeS = o.healthyUptimeS ?? 125;
  }

  get welcome(): WelcomeMessage | null {
    if (this.phase === "installed") return null;
    const mode = this.phase === "loader" ? "MODE_LOADER" : "MODE_APP";
    return { type: "welcome", features: ["ota"], ota: { mode } } as unknown as WelcomeMessage;
  }

  private async member(): Promise<MeshMemberInfo | null> {
    const s = await this.gw.getMesh();
    return (s.members ?? []).find((m) => m.node === this.node) ?? null;
  }

  /** One OTA message to the member's loader, and its answer (one at a time). */
  private tunnel(msg: Record<string, unknown>, deadlineMs = this.messageMs): Promise<OtaStatusFlat> {
    const run = this.lock.then(() => this.tunnelNow(msg, deadlineMs));
    this.lock = run.catch(() => undefined);
    return run;
  }

  private async tunnelNow(msg: Record<string, unknown>, deadlineMs: number): Promise<OtaStatusFlat> {
    const frame = encodeClient(msg as never);
    const end = Date.now() + deadlineMs;
    for (;;) {
      const r = await this.gw.meshAdmin({ otaTunnel: { node: this.node, frame } });
      const e = adminErr(r);
      if (e === "MESH_ADMIN_BUSY") {
        // An earlier message is still in flight (its poll was lost, or a resume): let the
        // tunnel finish with it, then send this one.
        while (Date.now() <= end) {
          await this.sleep(this.pollMs);
          const p = await this.gw.meshAdmin({ otaTunnel: { node: this.node } });
          if (p.value !== TUNNEL.sending) break;
        }
        if (Date.now() > end) throw new TunnelTimeout(String(msg["type"]));
        continue;
      }
      if (e) throw new OtaError("mesh_" + e.toLowerCase(), ADMIN_TEXT[e] ?? `The connected fixture refused: ${e}`);
      for (;;) {
        await this.sleep(this.pollMs);
        const p = await this.gw.meshAdmin({ otaTunnel: { node: this.node } });
        if (p.value === TUNNEL.done) {
          const m = decodeServer(bytes(p.reply)) as ServerMessage & Partial<OtaStatusFlat>;
          if ((m as { type: string }).type !== "ota_status") throw new TunnelTimeout(`unexpected ${(m as { type: string }).type}`);
          return flatStatus(m);
        }
        if (p.value === TUNNEL.unreachable) {
          throw new OtaError("mesh_unreachable", "The fixture carrying the update to it stopped answering. Move them closer, or connect to a fixture next to it, and try again.");
        }
        if (p.value === TUNNEL.failed || p.value === TUNNEL.idle) break;
        if (Date.now() > end) throw new TunnelTimeout(String(msg["type"]));
      }
      if (Date.now() > end) throw new TunnelTimeout(String(msg["type"]));
      this.resends++;
    }
  }

  async getOtaStatus(): Promise<OtaStatusFlat> {
    switch (this.phase) {
      case "app":
        this.before = await this.member();
        if (!this.before) throw new OtaError("not_member", "That fixture isn't on the mesh right now.");
        return flatStatus({ mode: "MODE_APP" });
      case "handoff":
      case "loader":
        return this.tunnel({ type: "get_ota_status" });
      case "installed":
        // Not back yet: no verdict (the roster still lists the old firmware's last status).
        return flatStatus({ mode: "MODE_APP", lastResult: "" });
      case "back": {
        const m = await this.member();
        if (m && this.backAt && (m.uptimeS ?? 0) + 2 < (this.backAt.uptimeS ?? 0)) {
          // It restarted again after coming back on the new firmware: a rollback.
          return flatStatus({ mode: "MODE_LOADER", lastResult: "rolled_back" });
        }
        if (m && (m.uptimeS ?? 0) >= this.healthyUptimeS) {
          return flatStatus({ mode: "MODE_APP", lastResult: "ok", appVersion: this.version });
        }
        return flatStatus({ mode: "MODE_APP", lastResult: "" });
      }
    }
  }

  async otaBegin(manifest: Uint8Array, allowDowngrade = false, keyEpoch?: Uint8Array): Promise<OtaStatusFlat> {
    this.version = new DataView(manifest.buffer, manifest.byteOffset, manifest.byteLength).getUint32(0, true);
    if (this.phase === "app") {
      const r = await this.gw.meshAdmin({ otaHandoff: { node: this.node, manifest } });
      const e = adminErr(r);
      if (e) {
        this.ended = true;
        return flatStatus({ mode: "MODE_APP", state: "STATE_FAILED", error: ADMIN_TEXT[e] ?? e });
      }
      this.phase = "handoff";
      return flatStatus({ mode: "MODE_APP", state: "STATE_REBOOTING" });
    }
    return this.tunnel({ type: "ota_begin", manifest, allowDowngrade, ...(keyEpoch ? { keyEpoch } : {}) });
  }

  otaChunk(offset: number, data: Uint8Array): Promise<OtaStatusFlat> {
    return this.tunnel({ type: "ota_chunk", offset, data });
  }

  async otaFinish(): Promise<OtaStatusFlat> {
    const st = await this.tunnel({ type: "ota_finish" }, Math.max(this.messageMs, 60_000));
    if (st.state === "STATE_INSTALLED") this.phase = "installed";
    return st;
  }

  /** The next "handshake": the member's loader answering through the tunnel, or (after
   * the install) the member back on the mesh, as the gateway's roster shows it. */
  async waitForWelcome(pred: (w: WelcomeMessage) => boolean, timeoutMs: number): Promise<WelcomeMessage> {
    const end = Date.now() + timeoutMs;
    const since = this.handshakes;
    while (Date.now() < end && !this.ended) {
      try {
        if (this.handshakes > since) {
          const w = this.welcome;
          if (w && pred(w)) return w;
        }
        if (this.phase === "handoff") {
          const st = await this.tunnel({ type: "get_ota_status" }, 3_000);
          if (st.mode === "MODE_LOADER" && this.phase === "handoff") {
            this.phase = "loader";
            this.handshakes++;
          }
          continue;
        }
        if (this.phase === "installed") {
          const m = await this.member();
          const b = this.before;
          const fresh = m && b && ((m.uptimeS ?? 0) < (b.uptimeS ?? 0) || (m.firmware ?? 0) !== (b.firmware ?? 0));
          if (m && (fresh || !b) && (m.seenMsAgo ?? 0) < 5_000 && this.phase === "installed") {
            this.phase = "back";
            this.backAt = m;
            this.handshakes++;
            continue;
          }
        }
      } catch (e) {
        if (e instanceof OtaError) throw e;
        // The loader is still starting (the tunnel gave up): ask again.
      }
      await this.sleep(1000);
    }
    throw new Error("timeout");
  }
}

/** Update mesh member `node` through the connected gateway `gw`. */
export function updateMeshMember(
  gw: MeshGatewayLink,
  node: number,
  pkg: Uint8Array,
  opts: OtaOptions = {},
  o: MeshMemberOtaOptions = {},
): Promise<OtaResult> {
  const dev = new MeshMemberOtaDevice(gw, node, { ...(opts.sleep ? { sleep: opts.sleep } : {}), ...o });
  return updateFirmware(dev, pkg, opts);
}
