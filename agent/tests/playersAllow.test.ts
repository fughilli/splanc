/**
 * The bridge's players allow-list ($SPLANC_BRIDGE_PLAYERS, playersAllow.ts): on a network
 * shared with other people's players (the HITL rig's provisioning AP,
 * docs/design/hitl-bridge-unit.md §6) the bridge must never touch a player outside its
 * list: no TCP probe, no sweep SYN, no manifest read, no session, whichever way it heard of
 * it (--host, the remembered config, an mDNS advert, the /24 sweep, the lost-player hunt).
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { HubConfig } from "../src/config";
import { knownTarget, type Advert, type Target } from "../src/discovery";
import { allowFrom, allowFromEnv, describeAllow, parseAllowList } from "../src/playersAllow";
import { Registry, type RegistryDeps } from "../src/registry";

describe("allowFrom", () => {
  test("addresses match any port, host:port only that port, names case-insensitively", () => {
    const ok = allowFrom(parseAllowList("10.42.0.17, 10.42.0.18:8443\nLamp-1.local."));
    assert.ok(ok("10.42.0.17"));
    assert.ok(ok("10.42.0.17:8443"));
    assert.ok(ok("10.42.0.18:8443"));
    assert.ok(!ok("10.42.0.18"), "a port-qualified entry admits only that port");
    assert.ok(!ok("10.42.0.18:443"));
    assert.ok(ok("lamp-1.local"));
    assert.ok(ok("LAMP-1.LOCAL:443"));
    assert.ok(!ok("10.42.0.170"), "no prefix matches");
    assert.ok(!ok("lamp-10.local"));
  });

  test("a MAC entry admits a host only by the id the player announces", () => {
    const ok = allowFrom(["aa:bb:cc:dd:ee:ff"]);
    assert.ok(ok("10.42.0.99", "AA:BB:CC:DD:EE:FF"));
    assert.ok(!ok("10.42.0.99"), "no id, no admission");
    assert.ok(!ok("10.42.0.99", "AA:BB:CC:DD:EE:00"));
  });

  test("unset or blank: no limit; a list file is re-read each pass and fails closed", () => {
    assert.equal(allowFromEnv(undefined), undefined);
    assert.equal(allowFromEnv("  "), undefined);
    let text = "10.42.0.5";
    let reads = 0;
    const gate = allowFromEnv("@/run/hitl/players", (p) => {
      assert.equal(p, "/run/hitl/players");
      reads++;
      if (text === "") throw new Error("ENOENT");
      return text;
    })!;
    assert.ok(gate()("10.42.0.5"));
    text = "10.42.0.6";
    assert.ok(!gate()("10.42.0.5"));
    assert.ok(gate()("10.42.0.6"));
    text = "";
    assert.ok(!gate()("10.42.0.6"), "an unreadable list allows nothing");
    assert.equal(reads, 4);
    assert.match(describeAllow("@/run/hitl/players")!, /list in \/run\/hitl\/players/);
    assert.equal(describeAllow("10.42.0.5 10.42.0.6"), "players limited to 10.42.0.5, 10.42.0.6");
    assert.equal(describeAllow(""), null);
  });
});

/** A LAN of fake players whose every network touch is recorded. */
function lan(players: Record<string, string>) {
  const touched: string[] = [];
  const advert = (host: string): Advert => ({
    instance: players[host]!,
    host: `${host}.local`,
    port: 443,
    addresses: [host],
    txt: { id: players[host]!, name: `Lamp ${host}` },
  });
  const deps: RegistryDeps = {
    browse: async (_ms, opts) => {
      const ads = Object.keys(players).map(advert);
      for (const a of ads) opts?.onAdvert?.(a);
      return ads;
    },
    probePort: async (host) => {
      touched.push(`probe ${host}`);
      return host in players;
    },
    resolve: async (host): Promise<Target> => {
      touched.push(`manifest ${host}`);
      const id = players[host];
      return id
        ? { ...knownTarget(host, { reachable: true }), manifest: { device: { id, name: `Lamp ${host}` } } as Target["manifest"] }
        : { ...knownTarget(host, { reachable: false }) };
    },
    identify: async (host) => {
      touched.push(`session ${host}`);
      const id = players[host];
      if (!id) throw new Error("no answer");
      return { id, name: `Lamp ${host}` };
    },
  };
  return { deps, touched, others: (mine: string[]) => touched.filter((t) => !mine.includes(t.split(" ")[1]!)) };
}

const MINE = ["10.42.0.10", "10.42.0.11"];
const PLAYERS = {
  "10.42.0.10": "AA:00:00:00:00:10",
  "10.42.0.11": "AA:00:00:00:00:11",
  "10.42.0.20": "AA:00:00:00:00:20", // another reservation's C6
  "10.42.0.21": "AA:00:00:00:00:21", // and another
};

function config(): HubConfig {
  return {
    // Remembered from an earlier reservation: one of ours, and one that is someone else's now.
    players: {
      "AA:00:00:00:00:10": { host: "10.42.0.10", name: "Lamp 10" },
      "AA:00:00:00:00:20": { host: "10.42.0.20", name: "Lamp 20" },
    },
    groups: {},
    poses: {},
  };
}

describe("Registry with an allow-list", () => {
  test("mDNS, --host, remembered and the sweep never touch a player outside the list", async () => {
    const net = lan(PLAYERS);
    const allow = allowFrom(MINE);
    const reg = new Registry(["10.42.0.21"], config(), () => undefined, {
      ...net.deps,
      sweepHosts: () => Object.keys(PLAYERS).concat("10.42.0.30"),
      allow: () => allow,
    });
    await reg.refresh({ mdns: true, sweep: "on", fresh: true });
    assert.deepEqual(net.others(MINE), [], "nothing outside the list was touched");
    assert.deepEqual(
      reg.list().map((p) => p.host).sort(),
      MINE,
    );
  });

  test("the lost-player hunt (locate) doesn't follow a player onto an address outside the list", async () => {
    // Our lamp 11 is remembered at .11 but now announces itself from .20 (an address
    // another reservation's C6 holds in the allow-list's view).
    const players = { ...PLAYERS, "10.42.0.20": "AA:00:00:00:00:11" };
    delete (players as Record<string, string>)["10.42.0.11"];
    const net = lan(players);
    const cfg = config();
    cfg.players = { "AA:00:00:00:00:11": { host: "10.42.0.11", name: "Lamp 11" } };
    const allow = allowFrom(MINE);
    const reg = new Registry([], cfg, () => undefined, {
      ...net.deps,
      sweepHosts: () => Object.keys(PLAYERS),
      allow: () => allow,
    });
    await reg.refresh({ mdns: false, sweep: "off", lazy: true });
    const found = await reg.locate(["AA:00:00:00:00:11"]);
    assert.deepEqual(found, []);
    assert.deepEqual(net.others(MINE), []);
  });

  test("a MAC entry admits the player at whatever address it announces itself from", async () => {
    const net = lan(PLAYERS);
    const allow = allowFrom(["AA:00:00:00:00:20"]);
    const reg = new Registry([], { players: {}, groups: {}, poses: {} }, () => undefined, {
      ...net.deps,
      sweepHosts: () => Object.keys(PLAYERS),
      allow: () => allow,
    });
    await reg.refresh({ mdns: true, sweep: "on" });
    assert.deepEqual(
      reg.list().map((p) => p.id),
      ["AA:00:00:00:00:20"],
    );
    // The sweep can't match a MAC entry without connecting, so it touched nobody.
    assert.deepEqual(net.touched.filter((t) => t.startsWith("probe")), []);
  });

  test("no list: every player is found as before", async () => {
    const net = lan(PLAYERS);
    const reg = new Registry([], { players: {}, groups: {}, poses: {} }, () => undefined, {
      ...net.deps,
      sweepHosts: () => [],
    });
    await reg.refresh({ mdns: true, sweep: "off" });
    assert.equal(reg.list().length, 4);
  });
});
