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
import { inviteExpired, INVITE_FOR_MS, JOINED_SHOWN_MS, meshSectionModel, nearbyRows, withInvites, type InviteTry } from "../src/ui/screens/meshModel";
import type { MeshRecord } from "../src/store/meshStore";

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

test("the Mesh section lists nearby fixtures for the owner, one Join each", () => {
  const kh = new Uint8Array(8).fill(3);
  const s: MeshStateInfo = {
    on: true,
    member: true,
    node: 0x3a41,
    meshId: 5,
    adminKey: true,
    session: 9,
    sync: 2,
    members: [{ node: 0x7c02, sync: 2 }],
    nearby: [
      { node: 0x52c7, keyHash: kh, nonce: 1, heardBy: 0x7c02, rssi: -52, via: 1, kind: 0, invitable: true },
      { node: 0x6d10, keyHash: kh, nonce: 2, heardBy: 0x3a41, rssi: -74, via: 2, kind: 1, invitable: true },
      { node: 0x2b77, keyHash: kh, nonce: 3, rssi: -61, via: 1, invitable: false },
      { node: 0x1111, rssi: -60, via: 1 },
      { node: 0x2222, keyHash: kh, nonce: 4, invitable: true, busy: true },
      { node: 0x4e05, keyHash: kh, nonce: 5, invitable: false, touch: true },
    ],
    nearbyMeshes: [{ meshId: 7 }],
  };
  const rec = { meshId: 5, name: "Home", role: "admin", members: [{ deviceId: "k", label: "Kitchen", node: 0x7c02, keyHash: "" }] } as unknown as MeshRecord;
  const m = meshSectionModel(s, rec, "Living Room");
  assert.equal(m.nearby.length, 6);
  assert.equal(m.nearbyMeshes, 1);
  const [wifi, ble, late, unknown, busy] = m.nearby;
  assert.equal(wifi!.title, "Splanc lamp 52C7");
  assert.equal(wifi!.detail, "Strong signal · over Wi-Fi · heard by Kitchen");
  assert.ok(wifi!.canJoin && /Ready to join/.test(wifi!.hint));
  assert.equal(ble!.detail, "Weak signal · over Bluetooth · heard by Living Room");
  assert.ok(!late!.canJoin && /Turn it off and on/.test(late!.hint), "its pairing window closed: the hint says how to open it");
  assert.ok(!unknown!.canJoin && !busy!.canJoin);
  const touch = m.nearby[5]!;
  assert.ok(touch.canJoin && touch.needsTouch && /touch the lamp/.test(touch.hint), "a sealed lamp confirms by a touch");
  // A delegate (shared access) does not see the list: inviting is the owner's.
  assert.equal(meshSectionModel(s, { ...rec, role: "delegate" } as MeshRecord, "Living Room").nearby.length, 0);
  assert.deepEqual(nearbyRows(undefined, () => ""), []);
});

test("an invited fixture's row says how it goes, until it joined or gave up", () => {
  const kh = new Uint8Array(8).fill(3);
  const lamp: MeshNearbyInfo = { node: 0x52c7, keyHash: kh, nonce: 1, rssi: -52, via: 1, invitable: true };
  const other: MeshNearbyInfo = { node: 0x6d10, keyHash: kh, nonce: 2, rssi: -74, via: 2, invitable: true };
  const t0 = 1_000_000;
  const t: InviteTry = { node: 0x52c7, title: "Splanc lamp 52C7", needsTouch: false, atMs: t0 };
  const row = (s: MeshStateInfo, now: number, tries = [t]) => withInvites(nearbyRows(s.nearby, () => ""), tries, s, now).find((r) => r.node === 0x52c7);
  // Asking: no second press, and it says so; the other rows stay as they are.
  const asking: MeshStateInfo = { nearby: [lamp, other], invites: [{ node: 0x52c7, state: 1, ageS: 3 }] };
  const a = row(asking, t0 + 3000)!;
  assert.deepEqual([a.invite, a.action, a.canJoin], ["asking", "Joining…", false]);
  assert.match(a.hint, /up to a minute and a half/);
  assert.equal(withInvites(nearbyRows(asking.nearby, () => ""), [t], asking, t0)[1]!.action, "Join");
  // It joined: it is a member, no longer in the Nearby list, and keeps its row for a while.
  const joined: MeshStateInfo = { nearby: [other], members: [{ node: 0x52c7 }], invites: [{ node: 0x52c7, state: 2, ageS: 9 }] };
  const j = row(joined, t0 + 9000)!;
  assert.deepEqual([j.invite, j.action, j.title], ["joined", "", "Splanc lamp 52C7"]);
  assert.match(j.hint, /^Joined\./);
  assert.equal(row(joined, t0 + JOINED_SHOWN_MS + 1), undefined);
  // The gateway gave up: try again, with what the mesh hears of it now (a fresh nonce).
  const gave: MeshStateInfo = { nearby: [{ ...lamp, nonce: 7 }], invites: [{ node: 0x52c7, state: "MESH_INVITE_GAVE_UP", ageS: 91 }] };
  const g = row(gave, t0 + 91_000)!;
  assert.deepEqual([g.invite, g.action, g.canJoin, g.info?.nonce], ["gaveUp", "Try again", true, 7]);
  assert.match(g.hint, /didn't join yet/);
  // Gone from the list too: nothing to press, and what to check.
  const gone = row({ nearby: [], invites: [{ node: 0x52c7, state: 3 }] }, t0 + 91_000)!;
  assert.deepEqual([gone.action, gone.info], ["", null]);
  assert.match(gone.hint, /switched on/);
  // Firmware that does not report invites: from the members, and the time.
  assert.equal(row({ nearby: [lamp] }, t0 + 5000)!.invite, "asking");
  assert.equal(row({ nearby: [lamp] }, t0 + INVITE_FOR_MS + 1)!.invite, "gaveUp");
  assert.equal(row({ nearby: [], members: [{ node: 0x52c7 }] }, t0 + 5000)!.invite, "joined");
  // Expired (an old nonce): the app asks again by itself, once, so it still reads asking;
  // expired again, it is over.
  const old: MeshStateInfo = { nearby: [lamp], invites: [{ node: 0x52c7, state: "MESH_INVITE_EXPIRED", ageS: 0 }] };
  assert.ok(inviteExpired(0x52c7, old) && !inviteExpired(0x52c7, asking));
  assert.equal(row(old, t0 + 1000)!.invite, "asking");
  assert.deepEqual([row(old, t0 + 1000, [{ ...t, renewed: true }])!.invite, row(old, t0 + 1000, [{ ...t, renewed: true }])!.action], ["gaveUp", "Try again"]);
  // Reopened meanwhile: the gateway's word is enough. A touch is asked for where one is needed.
  assert.equal(row(asking, t0, [])!.invite, "asking");
  assert.match(row(asking, t0, [{ ...t, needsTouch: true }])!.hint, /Touch the lamp/);
});
