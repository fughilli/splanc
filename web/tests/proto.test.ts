/**
 * Protobuf wire boundary (net/proto.ts) vs the Python-generated golden:
 * both ends must decode the SAME byte frames to the SAME flat §7 objects,
 * and TS-encoded frames must decode back identically (Python re-decode is
 * covered by regenerating the golden — //pi/server:gen_proto_golden).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeClient,
  decodeMappingBundle,
  decodeServer,
  encodeClient,
  encodeMappingBundle,
  encodeServer,
  flatFpsState,
} from "../src/net/proto";
import { LedMapperClient } from "../src/net/client";
import type { OutputMap, Topology } from "@ledmapper/protocol";
import golden from "./golden_proto_frames.json";

interface GoldenFrame {
  direction: "client" | "server";
  frameB64: string;
  decoded: Record<string, unknown>;
}

const frames = (golden as { frames: GoldenFrame[] }).frames;

function b64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

/** TS decode fills explicit nulls for `T | null` fields; Python leaves the
 * keys absent (pydantic defaults them). Strip nulls for comparison. */
function stripNulls(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x !== null) out[k] = stripNulls(x);
    }
    return out;
  }
  return v;
}

test("golden frames decode to the same flat objects Python decoded", () => {
  assert.ok(frames.length >= 20, `${frames.length} golden frames`);
  for (const f of frames) {
    const bytes = b64ToBytes(f.frameB64);
    const flat = f.direction === "client" ? decodeClient(bytes) : decodeServer(bytes);
    assert.deepEqual(
      stripNulls(flat),
      stripNulls(f.decoded),
      `${f.direction}:${(f.decoded as { type?: string }).type}`,
    );
  }
});

test("MappingBundle round-trips map + topology (incl. trajectory/polyline)", () => {
  const map: OutputMap = {
    mapId: "m-42",
    createdAt: "2026-07-18T00:00:00Z",
    units: "meters",
    frame: "gravity_leveled",
    ledCount: 3,
    leds: [
      { id: 0, xyz: [0, 0, 0], confidence: 1, nViews: 3, rmsReprojPx: 0.4, parallaxDeg: 20 },
      { id: 1, xyz: [1, 0, 0], confidence: 1, nViews: 3, rmsReprojPx: 0.4, parallaxDeg: 20 },
      { id: 2, xyz: [2, 0.5, 0], confidence: 1, nViews: 3, rmsReprojPx: 0.4, parallaxDeg: 20 },
    ],
    unmapped: [],
    trajectory: [
      [0, 0, 1],
      [0.1, 0, 1],
    ],
    stats: { rmsReprojPxGlobal: 0.4, medianParallaxDeg: 20 },
  };
  const topology: Topology = {
    mapId: "m-42",
    branchPoints: [{ id: 0, xyz: [1, 0, 0] }],
    segments: [
      {
        id: 0,
        a: -1,
        b: 0,
        polyline: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        length: 1,
      },
      {
        id: 1,
        a: 0,
        b: -1,
        polyline: [
          [1, 0, 0],
          [2, 0.5, 0],
        ],
        length: 1.118,
      },
    ],
    associations: [
      { ledId: 0, segmentId: 0, footArclength: 0, dPerp: 0 },
      { ledId: 1, segmentId: 0, footArclength: 1, dPerp: 0 },
      { ledId: 2, segmentId: 1, footArclength: 1.118, dPerp: 0 },
    ],
  };
  const again = decodeMappingBundle(encodeMappingBundle({ map, topology }));
  assert.deepEqual(stripNulls(again.map), stripNulls(map));
  assert.deepEqual(stripNulls(again.topology), stripNulls(topology));
});

test("get_stored_map / stored_map_chunk round-trip (incl. bytes as base64)", () => {
  // generation: the stored state the pull is tied to (0 on a first pull, echoed after).
  const req = { type: "get_stored_map", offset: 40, maxLen: 1024, generation: 7 } as const;
  assert.deepEqual(decodeClient(encodeClient(req)), req);
  const first = { type: "get_stored_map", offset: 0, maxLen: 1024 } as const;
  assert.deepEqual(decodeClient(encodeClient(first)), { ...first, generation: 0 });

  // stored_map_chunk carries a `bytes` field, base64 over the JSON boundary.
  const data = btoa(String.fromCharCode(1, 2, 3, 250, 0, 128));
  const chunk = {
    type: "stored_map_chunk",
    totalLen: 128,
    offset: 40,
    data,
    hasTopology: true,
    generation: 3,
  } as const;
  const back = decodeServer(encodeServer(chunk)) as typeof chunk;
  assert.equal(back.generation, 3);
  assert.equal(back.totalLen, 128);
  assert.equal(back.offset, 40);
  assert.equal(back.data, data);
  assert.equal(back.hasTopology, true);
});

test("set_brightness: a level only for now says so, a user's says nothing (older firmware reads both)", async () => {
  const sent: unknown[] = [];
  const c = Object.create(LedMapperClient.prototype) as LedMapperClient;
  (c as unknown as { request: unknown }).request = async (m: unknown) => {
    sent.push(decodeClient(encodeClient(m as never)));
    return {};
  };
  await c.setBrightness(0.5);
  await c.setBrightness(0, undefined, false);
  assert.deepEqual(sent, [
    { type: "set_brightness", brightness: 0.5 },
    { type: "set_brightness", brightness: 0, commit: false },
  ]);
});

test("set_brightness round-trips + welcome carries the brightness echo", () => {
  // The performance-measurement driver sends this to blank the strip (0) and
  // restore the user setpoint; the master-dimmer UI sends fractional values.
  for (const brightness of [0, 0.42, 1]) {
    const req = { type: "set_brightness", brightness };
    // set_brightness isn't in the flat schema-generated union (the client casts
    // the same way it does for set_color_correction), so cast at the boundary.
    assert.deepEqual(decodeClient(encodeClient(req as never)), req);
  }
  // Welcome echoes the applied brightness (optional double), so the app can
  // hydrate its dimmer on connect.
  const w = { type: "welcome", sessionId: "s", brightness: 0.5 };
  const back = decodeServer(encodeServer(w as never)) as { brightness?: number };
  assert.equal(back.brightness, 0.5);
});

test("set_crossfade round-trips + welcome carries the crossfade echo (FUG-110)", () => {
  for (const [position, mode] of [
    [0, 0],
    [0.5, 1],
    [1, 0],
  ]) {
    const req = { type: "set_crossfade", position, mode };
    // set_crossfade isn't in the flat schema union (client casts, like
    // set_brightness), so cast at the boundary. An unset live-control seq
    // decodes as 0 (no presence), as do an unset glide length and curve, and the
    // experimental P4 PPA blend (bool, no presence) as false.
    assert.deepEqual(decodeClient(encodeClient(req as never)), { ...req, seq: 0, durationMs: 0, curve: 0, ppaBlend: false });
  }
  // The live-control channel's seq + the device's ControlAck (feature "control_ack").
  const live = { type: "set_crossfade", position: 0.25, mode: 0, seq: 42, durationMs: 0, curve: 0, ppaBlend: false };
  assert.deepEqual(decodeClient(encodeClient(live as never)), live);
  // A glide ("xf_ramp"): its length and curve, on the shared time base.
  const glide = { type: "set_crossfade", position: 1, mode: 0, seq: 0, applyAtMs: 5000, durationMs: 6000, curve: 1, ppaBlend: false };
  assert.deepEqual(decodeClient(encodeClient(glide as never)), glide);
  // The opt-in PPA blend (SetCrossfade.ppa_blend, P4 only) rides on a glide.
  const ppa = { ...glide, ppaBlend: true };
  assert.deepEqual(decodeClient(encodeClient(ppa as never)), ppa);
  assert.deepEqual(decodeServer(encodeServer({ type: "control_ack", seq: 42 } as never)), {
    type: "control_ack",
    seq: 42,
  });
  // Welcome echoes the applied crossfade (optional double) + mode (uint32).
  const w = { type: "welcome", sessionId: "s", crossfade: 0.75, crossfadeMode: 1 };
  const back = decodeServer(encodeServer(w as never)) as {
    crossfade?: number;
    crossfadeMode?: number;
  };
  assert.equal(back.crossfade, 0.75);
  assert.equal(back.crossfadeMode, 1);
});

test("effect arms carry the deck selector (FUG-110)", () => {
  // submit_effect onto deck B, with its .fxb bytes round-tripping as base64.
  const fxb = Uint8Array.from([1, 2, 3, 250, 0]);
  const submit = { type: "submit_effect", effectId: "e1", fxb, activate: true, deck: 1 };
  const backSubmit = decodeClient(encodeClient(submit as never)) as {
    deck?: number;
    fxb?: Uint8Array;
    effectId?: string;
  };
  assert.equal(backSubmit.deck, 1);
  assert.equal(backSubmit.effectId, "e1");
  assert.deepEqual(Array.from(backSubmit.fxb ?? []), Array.from(fxb));

  // set_effect / set_uniforms / get_effect_uniforms all take a deck too.
  assert.deepEqual(decodeClient(encodeClient({ type: "set_effect", effectId: "e2", deck: 1 } as never)), {
    type: "set_effect",
    effectId: "e2",
    deck: 1,
  });
  const su = {
    type: "set_uniforms",
    values: [{ slot: 0, value: [0.5] }],
    deck: 1,
  };
  assert.deepEqual(decodeClient(encodeClient(su as never)), { ...su, seq: 0, effectId: "" });
  const seqd = { ...su, commit: false, seq: 7, effectId: "" };
  assert.deepEqual(decodeClient(encodeClient(seqd as never)), seqd);
  // Values for one effect only ("fx_values_for"), scheduled.
  const forOne = { ...su, commit: false, seq: 0, effectId: "storm", applyAtMs: 1234 };
  assert.deepEqual(decodeClient(encodeClient(forOne as never)), forOne);
});

test("set_fps / fps_state round-trip (FUG-82 autoscaler arms)", () => {
  type CMsg = Parameters<typeof encodeClient>[0];
  type SMsg = Parameters<typeof encodeServer>[0];
  // Pin a rate and back to autoscale (proto3 zeroes/false are implicit on the
  // wire; flatFpsState fills them back in on the server side). The deprecated
  // no_abort still round-trips (old firmware read it; current firmware ignores it).
  const pin = { type: "set_fps", targetFps: 60, noAbort: true } as const;
  assert.deepEqual(decodeClient(encodeClient(pin as unknown as CMsg)), pin);
  const auto = decodeClient(encodeClient({ type: "set_fps", targetFps: 0 } as unknown as CMsg)) as unknown as {
    type: string;
    targetFps?: number;
  };
  assert.equal(auto.type, "set_fps");
  assert.equal(auto.targetFps ?? 0, 0);

  // A pinned rate the effect can't hold: it lags (keeps running at what it
  // achieves) — current_fps is the achieved rate.
  const lagging = {
    type: "fps_state",
    targetFps: 70,
    currentFps: 41,
    minFps: 25,
    maxFps: 80,
    auto: false,
    lagging: true,
    achievedFps: 41,
    aborted: false,
    noAbort: false,
  } as const;
  const back = flatFpsState(decodeServer(encodeServer(lagging as unknown as SMsg)) as never);
  assert.deepEqual(back, lagging);
  // An autoscaling state drops target_fps/lagging/achieved_fps on the wire.
  const live = flatFpsState(
    decodeServer(
      encodeServer({ type: "fps_state", currentFps: 45, minFps: 25, maxFps: 80, auto: true } as unknown as SMsg),
    ) as never,
  );
  assert.deepEqual(live, { ...lagging, targetFps: 0, currentFps: 45, auto: true, lagging: false, achievedFps: 0 });
  // Old (pre-lag) firmware's aborted flag still decodes, for back-compat.
  const old = flatFpsState(
    decodeServer(encodeServer({ type: "fps_state", currentFps: 25, minFps: 25, auto: true, aborted: true } as unknown as SMsg)) as never,
  );
  assert.equal(old.aborted, true);
});

test("set/get_wifi_policy / wifi_policy_state round-trip (wifi_policy arms)", () => {
  type CMsg = Parameters<typeof encodeClient>[0];
  type SMsg = Parameters<typeof encodeServer>[0];
  // Explicit-presence optionals: set ones round-trip (AUTO = 0 included), unset
  // ones stay absent; the plain bools come back as false when not set.
  const off = {
    type: "set_wifi_policy",
    mode: "WIFI_MODE_OFFLINE",
    force: true,
    rejoinNow: false,
  } as const;
  assert.deepEqual(decodeClient(encodeClient(off as unknown as CMsg)), off);
  const auto = {
    type: "set_wifi_policy",
    mode: "WIFI_MODE_AUTO",
    scanCapS: 120,
    decayAfterH: 0,
    sparseIntervalS: 900,
    force: false,
    rejoinNow: true,
  } as const;
  assert.deepEqual(decodeClient(encodeClient(auto as unknown as CMsg)), auto);
  const get = decodeClient(encodeClient({ type: "get_wifi_policy" } as unknown as CMsg));
  assert.deepEqual(get, { type: "get_wifi_policy" });

  const state = {
    type: "wifi_policy_state",
    mode: "WIFI_MODE_FIXED",
    scanCapS: 60,
    intervalS: 300,
    decayAfterH: 24,
    sparseIntervalS: 900,
    state: "WIFI_LINK_SEARCHING",
    nextScanS: 40,
    scans: 3,
    ssid: "Venue1",
    unseenS: 125,
    decayed: false,
    otaPending: true,
    refused: "ota_pending",
    radioOn: true,
  } as const;
  assert.deepEqual(decodeServer(encodeServer(state as unknown as SMsg)), state);
});

test("kiosk arms round-trip (get_kiosk_status / set_kiosk_config / kiosk_unlock / kiosk_status)", () => {
  type CMsg = Parameters<typeof encodeClient>[0];
  type SMsg = Parameters<typeof encodeServer>[0];
  const cfg = {
    type: "set_kiosk_config",
    enabled: true,
    idleTimeoutS: 120,
    captureAttractFromCurrent: true,
    ownerSecret: "boo",
    rotateGuestPass: false,
  } as const;
  assert.deepEqual(decodeClient(encodeClient(cfg as unknown as CMsg)), cfg);
  // An explicit enabled=false survives (explicit presence).
  const off = {
    type: "set_kiosk_config",
    enabled: false,
    captureAttractFromCurrent: false,
    rotateGuestPass: false,
  } as const;
  assert.deepEqual(decodeClient(encodeClient(off as unknown as CMsg)), off);
  // The guest pass and the kiosk effect set (loop/kiosk v2): the set is a message, so an
  // empty one ("every stored effect") is distinct from unset ("unchanged").
  const pass = {
    type: "set_kiosk_config",
    captureAttractFromCurrent: false,
    rotateGuestPass: true,
    guestPassRequired: true,
    guestPassNotAfterS: 1_800_000_000,
    kioskEffects: { effectIds: ["fx_a", "fx_b"] },
    loopOnIdle: true,
    guestPass: "AAECAwQFBgcICQoLDA0ODw==",
    visitorMesh: true,
    visitorMeshGroup: 0,
    visitorAi: false,
    powerUnlock: false,
  } as const;
  assert.deepEqual(decodeClient(encodeClient(pass as unknown as CMsg)), pass);
  const every = { type: "set_kiosk_config", captureAttractFromCurrent: false, rotateGuestPass: false, kioskEffects: { effectIds: [] } };
  assert.deepEqual(decodeClient(encodeClient(every as unknown as CMsg)), every);
  const hello = { type: "kiosk_visitor_hello", pass: "AAECAwQFBgcICQoLDA0ODw==", gen: 3 } as const;
  assert.deepEqual(decodeClient(encodeClient(hello as unknown as CMsg)), hello);
  assert.deepEqual(decodeClient(encodeClient({ type: "get_kiosk_status" } as unknown as CMsg)), {
    type: "get_kiosk_status",
  });
  const unlock = { type: "kiosk_unlock", secret: "boo" } as const;
  assert.deepEqual(decodeClient(encodeClient(unlock as unknown as CMsg)), unlock);
  const st = {
    type: "kiosk_status",
    enabled: true,
    idleTimeoutS: 120,
    idleRemainingS: 101,
    attractActive: false,
    hasAttract: true,
    attractName: "pumpkin-glow",
    attractBrightness: 0.5,
    ownerUnlocked: false,
    hasSecret: true,
    event: "KIOSK_EVENT_ACTIVITY",
    guestPassRequired: true,
    guestPassGen: 2,
    visitorOk: true,
    kioskEffectMask: 5,
    scratchActive: false,
    guestPass: "",
    loopOnIdle: true,
    guestPassNotAfterS: 0,
    visitorMesh: true,
    visitorMeshGroup: 0,
    visitorAi: true,
    powerUnlock: false,
  } as const;
  assert.deepEqual(decodeServer(encodeServer(st as unknown as SMsg)), st);
});

test("loop arms round-trip (set_loop / delete_loop / get_loops / loop_control / loop_state)", () => {
  type CMsg = Parameters<typeof encodeClient>[0];
  type SMsg = Parameters<typeof encodeServer>[0];
  const rt = (m: object) => assert.deepEqual(decodeClient(encodeClient(m as unknown as CMsg)), m);
  rt({
    type: "set_loop",
    loop: {
      id: 3,
      name: "Evening",
      entries: [
        // scene_id (feature "mesh_scenes"): "" = an effect entry; one that cues a scene.
        { effectId: "fx_embers", durationS: 240, crossfadeMs: 0, keypoint: "warm", uniforms: [], brightness: 0, sceneId: "" },
        { effectId: "fx_rain", durationS: 300, crossfadeMs: 8000, keypoint: "", uniforms: [{ slot: 2, value: [0.5] }], brightness: 0.75, sceneId: "" },
        { effectId: "", durationS: 120, crossfadeMs: 0, keypoint: "", uniforms: [], brightness: 0, sceneId: "rock-show" },
      ],
      crossfadeMs: 5000,
      curve: 1,
      colorMode: 1,
      shuffle: false,
      seed: 0,
    },
    replaceAll: false,
    more: true,
    entryOffset: 0,
  });
  rt({ type: "delete_loop", id: 3, all: false });
  rt({ type: "get_loops", loopId: 3, entryOffset: 8 });
  rt({ type: "loop_control", action: "LOOP_ACTION_PLAY", loopId: 3, anchorUnixMs: "1797000000000", crossfadeMs: 0 });
  rt({ type: "loop_control", action: "LOOP_ACTION_RESUME", loopId: 0, applyAtMs: 123456, crossfadeMs: 2000 });
  const st = {
    type: "loop_state",
    loops: [{ id: 3, name: "Evening", nEntries: 5, cycleS: 1200, missing: 1 }],
    entryOffset: 0,
    now: {
      loopId: 3,
      entryIndex: 2,
      nEntries: 5,
      effectId: "fx_rain",
      showingDeck: 1,
      endsInMs: 161000,
      paused: "LOOP_PAUSE_MANUAL",
      resumeInS: 840,
      anchorUnixMs: "1797000000000",
      source: "LOOP_SOURCE_SCHEDULE",
      onUptime: false,
      cycle: 4,
    },
    missing: ["fx_gone"],
    fired: 12,
    skipped: 1,
    lastSkip: "SCHEDULE_SKIP_NO_EFFECT",
    result: "LOOP_RESULT_OK",
    event: "LOOP_EVENT_ENTRY",
    capacity: 4,
    maxEntries: 16,
  } as const;
  assert.deepEqual(decodeServer(encodeServer(st as unknown as SMsg)), st);
});

test("TS re-encode of every golden decodes back to the same object", () => {
  for (const f of frames) {
    if (f.direction === "client") {
      const flat = decodeClient(b64ToBytes(f.frameB64));
      const again = decodeClient(encodeClient(flat));
      assert.deepEqual(stripNulls(again), stripNulls(flat));
    } else {
      const flat = decodeServer(b64ToBytes(f.frameB64));
      const again = decodeServer(encodeServer(flat));
      assert.deepEqual(stripNulls(again), stripNulls(flat));
    }
  }
});

test("a provision answer's provisioner token decodes to 16 bytes (D-324)", () => {
  // The firmware's MeshAdminResult: op 1 (provision), OK, the token as bytes field 4.
  const tok = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const wire = encodeServer({ type: "mesh", admin: { op: 1, error: "MESH_ADMIN_OK", provisionerToken: tok } } as never);
  const back = decodeServer(wire) as unknown as { admin?: { provisionerToken?: unknown } };
  const got = back.admin?.provisionerToken;
  assert.ok(got instanceof Uint8Array, `a Uint8Array, not ${typeof got}`);
  assert.deepEqual([...(got as Uint8Array)], [...tok]);
});
