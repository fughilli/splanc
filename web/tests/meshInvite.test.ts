/**
 * Mesh invitations from the app (docs/design/mesh-discovery-invite.md §6): the signed bytes
 * byte for byte against the firmware's (splanc_mesh::invite::signed, its `signed_bytes_golden`
 * test), the signature verifies with the admin key, and the operations the app sends.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeClient, encodeClient } from "../src/net/proto";
import { meshAdminMessage, type MeshAdminOp, type MeshAdminResultInfo, type MeshNearbyInfo, type MeshStateInfo } from "../src/net/mesh";
import { adminSignerFromSecret, fromHex, inviteSignedBytes, toHex, verifyAdminSignature } from "../src/net/meshKeys";
import { canInvite, inviteNearby, MeshAdminFailure, watchNearby } from "../src/net/meshAdmin";

test("invite signed bytes match the firmware", () => {
  const b = inviteSignedBytes({ meshId: 0x11223344, channel: 6, mode: "closed", node: 0x1234, keyHash: new Uint8Array(8).fill(0xab), nonce: 0x01020304, notAfter: 0x0a0b0c0d });
  // "SMinvit1" then splanc_mesh::invite::signed's golden.
  assert.equal(toHex(b), toHex(new TextEncoder().encode("SMinvit1")) + "1122334406011234abababababababab010203040a0b0c0d");
});

class Gateway {
  ops: MeshAdminOp[] = [];
  answer: MeshAdminResultInfo | null = null;
  async getMesh(): Promise<MeshStateInfo> {
    return {};
  }
  async meshAdmin(op: MeshAdminOp): Promise<MeshAdminResultInfo> {
    this.ops.push(op);
    return this.answer ?? { op: 9, value: 1 };
  }
}

test("invite a nearby fixture: signed with the admin key, sent through the gateway", async () => {
  const secret = fromHex("000102030405060708090a0b0c0d0e0f");
  const signer = await adminSignerFromSecret(secret, 0x5e1f00d1);
  const state: MeshStateInfo = { on: true, member: true, meshId: 0x5e1f00d1, channel: 11, mode: 2 };
  const n: MeshNearbyInfo = { node: 0x2222, keyHash: new Uint8Array(8).fill(7), nonce: 99, heardBy: 0x3a41, via: 2, invitable: true };
  const gw = new Gateway();
  await watchNearby(gw, true);
  await inviteNearby(gw, signer, state, n);
  assert.deepEqual(gw.ops[0], { nearby: { on: true } });
  const op = gw.ops[1] as { invite: { node: number; keyHash: Uint8Array; nonce: number; notAfter: number; sig: Uint8Array } };
  assert.equal(op.invite.node, 0x2222);
  assert.equal(op.invite.nonce, 99);
  assert.equal(op.invite.sig.length, 64);
  // Open mode signs as the firmware's wire byte 0 (not MeshMode's 2).
  const signed = inviteSignedBytes({ meshId: 0x5e1f00d1, channel: 11, mode: "open", node: 0x2222, keyHash: n.keyHash!, nonce: 99, notAfter: 0 });
  assert.equal(signed[8 + 5], 0);
  assert.ok(await verifyAdminSignature(signer.publicKey, signed, op.invite.sig));
  // The wire message round-trips through the protobuf encoder.
  const wire = decodeClient(encodeClient(meshAdminMessage(op))) as unknown as { invite?: { node?: number } };
  assert.equal(wire.invite?.node, 0x2222);
  // A fixture that has not said who it is cannot be invited; a delegate's session is refused.
  assert.equal(canInvite({ node: 5 }), false);
  await assert.rejects(inviteNearby(gw, signer, state, { node: 5 }), MeshAdminFailure);
  gw.answer = { op: 9, error: "MESH_ADMIN_ADMIN_ONLY" };
  await assert.rejects(inviteNearby(gw, signer, state, n), (e: unknown) => e instanceof MeshAdminFailure && /owner/.test(e.message));
});
