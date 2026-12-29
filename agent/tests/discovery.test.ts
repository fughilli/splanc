/**
 * browse() (discovery.ts) on a machine with more than one network: a bridge on a cable
 * whose lamps are on Wi-Fi has to ask on both, on real networks only, and carries
 * nothing from one to the other. Fake sockets: no multicast in CI.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, test } from "node:test";

import { browse, SERVICE, type MdnsSocket } from "../src/discovery";
import { lanAddrs } from "../src/lan";

const v4 = (address: string, netmask = "255.255.255.0", internal = false) => ({ address, netmask, family: "IPv4", internal });

/** One socket per network; `lamps` answer only questions asked on theirs. */
function networks(lamps: Record<string, string>, broken: string[] = []) {
  const sent: Record<string, unknown[]> = {};
  const closed: string[] = [];
  const open = (address: string): MdnsSocket => {
    const e = new EventEmitter();
    sent[address] = [];
    const s = Object.assign(e, {
      query: (q: unknown) => {
        sent[address]!.push(q);
        if (broken.includes(address)) return void setImmediate(() => e.emit("error", new Error("EADDRINUSE")));
        const name = lamps[address];
        if (name === undefined) return;
        const inst = `${name}.${SERVICE}`;
        setImmediate(() =>
          e.emit("response", {
            answers: [
              { type: "PTR", name: SERVICE, data: inst },
              { type: "SRV", name: inst, data: { target: `${name}.local`, port: 443 } },
              { type: "A", name: `${name}.local`, data: address.replace(/\d+$/, "50") },
            ],
          }),
        );
      },
      destroy: () => void closed.push(address),
    });
    return s as unknown as MdnsSocket;
  };
  return { open, sent, closed };
}

const CABLE = "192.168.1.5";
const WIFI = "10.0.7.5";
const QUESTION = { questions: [{ name: SERVICE, type: "PTR" }] };

describe("browse on two networks", () => {
  test("asks on both: a lamp on the Wi-Fi is found from a machine whose default route is the cable", async () => {
    const n = networks({ [WIFI]: "lamp" });
    // Long enough for the repeated question: the lamp answers twice and is listed once.
    const ads = await browse(400, { addresses: [CABLE, WIFI], open: n.open, quietMs: 400 });
    assert.ok(n.sent[WIFI]!.length > 1);
    assert.deepEqual(ads.map((a) => [a.instance, a.addresses]), [[`lamp.${SERVICE}`, ["10.0.7.50"]]]);
    assert.deepEqual(n.closed.sort(), [WIFI, CABLE].sort());
  });

  test("nothing goes from one network to the other: each only ever carries our question", async () => {
    const n = networks({ [WIFI]: "lamp", [CABLE]: "porch" });
    const ads = await browse(400, { addresses: [CABLE, WIFI], open: n.open, quietMs: 20 });
    assert.equal(ads.length, 2);
    for (const a of [CABLE, WIFI]) {
      assert.ok(n.sent[a]!.length > 0);
      for (const q of n.sent[a]!) assert.deepEqual(q, QUESTION);
    }
  });

  test("one network failing leaves the other; all failing ends the browse", async () => {
    const n = networks({ [WIFI]: "lamp" }, [CABLE]);
    assert.equal((await browse(400, { addresses: [CABLE, WIFI], open: n.open, quietMs: 20 })).length, 1);
    const dead = networks({}, [CABLE, WIFI]);
    assert.deepEqual(await browse(60_000, { addresses: [CABLE, WIFI], open: dead.open }), []);
  });
});

test("only real networks are asked: no loopback, container bridge, tunnel or Tailscale", () => {
  const got = lanAddrs({
    lo: [v4("127.0.0.1", "255.0.0.0", true)],
    eth0: [v4(CABLE)],
    wlan0: [v4(WIFI)],
    docker0: [v4("172.17.0.1", "255.255.0.0")],
    "br-1a2b": [v4("172.18.0.1", "255.255.0.0")],
    tailscale0: [v4("100.101.102.103", "255.255.255.255")],
    wg0: [v4("10.9.0.2")],
  });
  assert.deepEqual(got.map((a) => a.address), [CABLE, WIFI]);
});
