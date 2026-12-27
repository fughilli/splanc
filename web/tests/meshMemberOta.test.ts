/** A mesh member's update through its gateway (net/meshMemberOta.ts, design §19) against a
 * simulated gateway proxy + member loader: the handoff, the tunnel's polled replies, a lost
 * tunnel message resent, the roster-based health check, a rollback, and refusals. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { MeshAdminOp, MeshAdminResultInfo, MeshMemberInfo, MeshStateInfo } from "../src/net/mesh";
import { b64ToBytes, decodeClient, encodeServer } from "../src/net/proto";
import { MANIFEST_LEN, OtaError } from "../src/net/otaUpdate";
import { MeshMemberOtaDevice, updateMeshMember, type MeshGatewayLink } from "../src/net/meshMemberOta";

function u32le(n: number): number[] {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

function pkg(image: Uint8Array, version: number): Uint8Array {
  const m = new Uint8Array(MANIFEST_LEN);
  m.set(u32le(version), 0);
  m.set(u32le(image.length), 4);
  m.fill(1, 44);
  const out = new Uint8Array(MANIFEST_LEN + image.length);
  out.set(m);
  out.set(image, MANIFEST_LEN);
  return out;
}

const NODE = 0x1f48;

/** The gateway's proxy and the member's loader behind it. */
class FakeGateway implements MeshGatewayLink {
  handoffs = 0;
  refuseHandoff: string | null = null;
  /** Tunnel messages to lose (the proxy reports "failed"; the app resends). */
  loseNext = 0;
  /** The relay loses the member (tunnel state 4, design §19.7). */
  unreachableNext = false;
  /** The member after the install: "healthy" | "rollback". */
  outcome: "healthy" | "rollback" = "healthy";
  received = new Uint8Array(0);
  offset = 0;
  size = 0;
  version = 0;
  installed = false;
  messages: string[] = [];
  private pending: Uint8Array | null = null;
  private state = 0; // MeshOtaTunnel poll value
  private reply: Uint8Array | null = null;
  private polls = 0;
  private rosterCalls = 0;
  member: MeshMemberInfo = { node: NODE, uptimeS: 5000, firmware: 0xaaaa, seenMsAgo: 300 };

  async meshAdmin(op: MeshAdminOp): Promise<MeshAdminResultInfo> {
    if ("otaHandoff" in op) {
      if (this.refuseHandoff) return { op: 11, error: this.refuseHandoff };
      assert.equal(op.otaHandoff.node, NODE);
      this.handoffs++;
      return { op: 11, error: "MESH_ADMIN_OK", value: 1 };
    }
    if ("otaTunnel" in op) {
      assert.equal(op.otaTunnel.node, NODE);
      const f = op.otaTunnel.frame;
      if (f && f.length > 0) {
        if (this.state === 1) return { op: 12, error: "MESH_ADMIN_BUSY", value: 1 };
        this.pending = f;
        this.state = 1;
        this.polls = 0;
        return { op: 12, error: "MESH_ADMIN_OK", value: 1 };
      }
      if (this.state === 1 && ++this.polls >= 2) {
        if (this.unreachableNext) {
          this.state = 4;
        } else if (this.loseNext > 0) {
          this.loseNext--;
          this.state = 3;
        } else {
          this.reply = this.loader(this.pending!);
          this.state = 2;
        }
      }
      return { op: 12, error: "MESH_ADMIN_OK", value: this.state, ...(this.state === 2 ? { reply: this.reply! } : {}) };
    }
    throw new Error("unexpected op");
  }

  private status(o: Record<string, unknown>): Uint8Array {
    return encodeServer({ type: "ota_status", mode: "MODE_LOADER", maxChunk: 4096, ...o } as never);
  }

  private loader(frame: Uint8Array): Uint8Array {
    const raw = decodeClient(frame) as unknown as { type: string; manifest?: Uint8Array | string; offset?: number; data?: Uint8Array | string };
    const b = (x: Uint8Array | string | undefined): Uint8Array | undefined => (typeof x === "string" ? b64ToBytes(x) : x);
    const m = { ...raw, manifest: b(raw.manifest), data: b(raw.data), offset: raw.offset ?? 0 };
    this.messages.push(m.type);
    switch (m.type) {
      case "get_ota_status":
        return this.status({ state: "STATE_IDLE" });
      case "ota_begin": {
        const man = m.manifest!;
        this.version = new DataView(man.buffer, man.byteOffset).getUint32(0, true);
        this.size = new DataView(man.buffer, man.byteOffset).getUint32(4, true);
        if (this.received.length !== this.size) this.received = new Uint8Array(this.size);
        return this.status({ state: "STATE_RECEIVING", offset: this.offset, size: this.size });
      }
      case "ota_chunk": {
        if (m.offset !== this.offset) return this.status({ state: "STATE_FAILED", error: "out_of_order", offset: this.offset });
        this.received.set(m.data!, m.offset);
        this.offset += m.data!.length;
        return this.status({ state: "STATE_RECEIVING", offset: this.offset });
      }
      case "ota_finish":
        this.installed = true;
        return this.status({ state: "STATE_INSTALLED", offset: this.offset });
      default:
        throw new Error(m.type);
    }
  }

  async getMesh(): Promise<MeshStateInfo> {
    if (this.installed) {
      this.rosterCalls++;
      // Back on the new firmware with a fresh uptime; healthy past 125 s, or (rollback)
      // restarted again.
      const up = this.outcome === "healthy" ? 3 + this.rosterCalls * 40 : this.rosterCalls < 3 ? 10 + this.rosterCalls : 1;
      return { members: [{ ...this.member, uptimeS: up, firmware: 0xbbbb }] };
    }
    return { members: [this.member] };
  }
}

const fast = { sleep: async () => undefined, healthMs: 60_000, reconnectMs: 60_000 };

test("a member is updated through its gateway: handoff, tunnel, health from the roster", async () => {
  const gw = new FakeGateway();
  const image = new Uint8Array(10_000).map((_, i) => i & 255);
  const phases: string[] = [];
  const r = await updateMeshMember(gw, NODE, pkg(image, 900002), { ...fast, onProgress: (p) => phases.push(p.phase) });
  assert.equal(r.outcome, "ok");
  assert.equal(r.version, 900002);
  assert.equal(gw.handoffs, 1);
  assert.deepEqual(gw.received, image);
  assert.equal(gw.messages.filter((m) => m === "ota_chunk").length, 3);
  for (const p of ["handoff", "transfer", "verify", "reboot", "health", "done"]) assert.ok(phases.includes(p), p);
});

test("a tunnel message the proxy gave up on is sent again", async () => {
  const gw = new FakeGateway();
  gw.loseNext = 2;
  const image = new Uint8Array(5000).fill(7);
  const dev = new MeshMemberOtaDevice(gw, NODE, { sleep: async () => undefined });
  const { updateFirmware } = await import("../src/net/otaUpdate");
  const r = await updateFirmware(dev, pkg(image, 5), fast);
  assert.equal(r.outcome, "ok");
  assert.equal(dev.resends, 2);
  assert.deepEqual(gw.received, image);
});

test("a send refused BUSY (a reply lost mid-flight) waits for the tunnel, then goes", async () => {
  const gw = new FakeGateway();
  const real = gw.meshAdmin.bind(gw);
  let lostOnce = false;
  // The first chunk's polls fail once (a lost reply on the app's link): the driver resumes
  // while the gateway still has that chunk in flight.
  gw.meshAdmin = async (op) => {
    if ("otaTunnel" in op && !op.otaTunnel.frame && gw.messages.includes("ota_begin") && !lostOnce) {
      lostOnce = true;
      throw Object.assign(new Error("timed out after 8000 ms waiting for mesh"), { name: "RequestTimeoutError" });
    }
    return real(op);
  };
  const image = new Uint8Array(9000).map((_, i) => (i * 3) & 255);
  const r = await updateMeshMember(gw, NODE, pkg(image, 9), fast);
  assert.equal(r.outcome, "ok");
  assert.deepEqual(gw.received, image);
});

test("a member that restarts again after coming back is reported rolled back", async () => {
  const gw = new FakeGateway();
  gw.outcome = "rollback";
  await assert.rejects(updateMeshMember(gw, NODE, pkg(new Uint8Array(100), 6), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "rolled_back");
    return true;
  });
});

test("a member no fixture can reach is refused up front, nothing sent", async () => {
  const gw = new FakeGateway();
  gw.refuseHandoff = "MESH_ADMIN_UNSUPPORTED";
  await assert.rejects(updateMeshMember(gw, NODE, pkg(new Uint8Array(100), 7), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.match(e.message, /No fixture on the mesh can reach it/);
    return true;
  });
  assert.equal(gw.messages.length, 0);
});

test("a member whose loader predates mesh updates is refused up front, nothing sent", async () => {
  const gw = new FakeGateway();
  gw.refuseHandoff = "MESH_ADMIN_MEMBER_TOO_OLD";
  await assert.rejects(updateMeshMember(gw, NODE, pkg(new Uint8Array(100), 7), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.match(e.message, /bootloader is too old.*only over USB/);
    return true;
  });
  assert.equal(gw.messages.length, 0);
});

test("a relay that loses the member ends the update with its own error, not a timeout", async () => {
  const gw = new FakeGateway();
  gw.unreachableNext = true;
  await assert.rejects(updateMeshMember(gw, NODE, pkg(new Uint8Array(100), 9), fast), (e: unknown) => {
    assert.ok(e instanceof OtaError);
    assert.equal(e.code, "mesh_unreachable");
    assert.match(e.message, /stopped answering/);
    return true;
  });
});

test("a fixture not on the mesh is refused", async () => {
  const gw = new FakeGateway();
  await assert.rejects(updateMeshMember(gw, 0x7777, pkg(new Uint8Array(100), 8), fast), /isn't on the mesh/);
});
