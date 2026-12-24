// A member added over the mesh (Admit, Nearby, an invite) is never saved by this app, and a
// browser can't discover it on the LAN. It tells the mesh its leased address
// (MeshMember.lan_ipv4), so its member sheet can connect to it on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { memberLanUrl, type MeshStateInfo } from "../src/net/mesh";
import type { ServerMessage } from "@ledmapper/protocol";
import { decodeServer, encodeServer } from "../src/net/proto";
import { meshSectionModel } from "../src/ui/screens/meshModel";

// 10.42.0.16, 4 bytes in network order, as proto3 JSON carries `bytes`.
const IP = btoa(String.fromCharCode(10, 42, 0, 16));

test("a member's broadcast address becomes its app server", () => {
  assert.equal(memberLanUrl({ lanIpv4: IP }), "wss://10.42.0.16/ws");
  // None said: not leased, a camping member, older firmware.
  assert.equal(memberLanUrl({}), null);
  assert.equal(memberLanUrl({ lanIpv4: "" }), null);
  assert.equal(memberLanUrl({ lanIpv4: btoa("\0\0\0\0") }), null);
  // Not an address: the wrong length, not base64, broadcast.
  assert.equal(memberLanUrl({ lanIpv4: btoa("\x0a\x2a\x00") }), null);
  assert.equal(memberLanUrl({ lanIpv4: "%%%" }), null);
  assert.equal(memberLanUrl({ lanIpv4: btoa("\xff\xff\xff\xff") }), null);
});

test("lan_ipv4 crosses the wire from the gateway's get_mesh reply", () => {
  const sent = {
    type: "mesh",
    state: { on: true, member: true, node: 0x3a41, members: [{ node: 0x7c02, lanIpv4: IP }, { node: 0x91e4 }] },
  } as unknown as ServerMessage;
  const got = decodeServer(encodeServer(sent)) as unknown as { state: MeshStateInfo };
  const members = got.state.members ?? [];
  assert.equal(memberLanUrl(members[0]!), "wss://10.42.0.16/ws");
  assert.equal(memberLanUrl(members[1]!), null, "older firmware: no address");
});

test("the member rows carry each member's own address (the connected fixture's: none)", () => {
  const s: MeshStateInfo = {
    on: true,
    member: true,
    node: 0x3a41,
    meshId: 5,
    adminKey: false,
    sync: 2,
    members: [
      { node: 0x7c02, sync: 2, lanIpv4: IP },
      { node: 0x91e4, sync: 2 },
    ],
  };
  const m = meshSectionModel(s, undefined, "Desk");
  assert.deepEqual(
    m.members.map((r) => [r.self, r.lanUrl]),
    [
      [true, null],
      [false, "wss://10.42.0.16/ws"],
      [false, null],
    ],
  );
});
