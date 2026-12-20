/**
 * BLE upload benchmark (HITL only): `?blebench` lazy-loads this instead of the app.
 *
 * One button, because Web Bluetooth's `requestDevice` needs a user gesture (the HITL
 * script taps it over adb and picks the DUT in the OS chooser). It then connects over
 * the app's own BLE transport (BleSocket + LedMapperClient, exactly what "Connect over
 * Bluetooth" uses), and times what a user waits for:
 *
 *   - control round trips (get_clock) on an idle link;
 *   - map uploads (synthetic solved maps, every LedEntry field filled as a real solve
 *     does) of each size in `?maps=` (LED counts, default 512,2048), with get_clock
 *     probes running alongside so a starved control link shows up;
 *   - the effect at `blebench/effect.fx`: compiled on the phone (timed apart) and sent.
 *
 * Results go to `window.__bleBench` (read over DevTools) and the page text.
 */

import { LedMapperClient } from "../net/client";
import { BLE_UPLOAD_CHUNK_BYTES, BleSocket, requestBleDevice } from "../net/bleTransport";
import { encodeClient } from "../net/proto";
import type { OutputMap } from "@ledmapper/protocol";

interface BenchResult {
  name: string;
  bytes: number;
  ms: number;
  kBps: number;
  writes: number;
  writeMs: number;
  notifies: number;
  /** Control round trips measured while this upload ran (ms). */
  probeMs?: number[];
}

interface BenchState {
  state: "idle" | "connecting" | "running" | "done" | "error";
  error?: string;
  welcomeMs?: number;
  features?: string[];
  firmware?: string;
  rttMs?: number[];
  compileMs?: number;
  results: BenchResult[];
  log: string[];
}

declare global {
  interface Window {
    __bleBench?: BenchState;
  }
}

/** A solved map of `n` LEDs with every field a phone solve fills (pure; unit-tested). */
export function syntheticMap(n: number, id = `bench-${n}`): OutputMap {
  const leds = [];
  for (let i = 0; i < n; i++) {
    const t = i / Math.max(1, n - 1);
    leds.push({
      id: i,
      xyz: [Math.cos(t * 40) * 0.2 + t * 1e-3, t * 1.7 - 0.85, Math.sin(t * 40) * 0.2] as [number, number, number],
      confidence: 0.5 + 0.5 * Math.abs(Math.sin(i * 1.7)),
      nViews: 3 + (i % 9),
      rmsReprojPx: 0.3 + (i % 17) * 0.071,
      parallaxDeg: 4 + (i % 23) * 0.37,
    });
  }
  return {
    mapId: id,
    createdAt: new Date(0).toISOString(),
    units: "meters",
    frame: "gravity_leveled",
    ledCount: n,
    leds,
    unmapped: [],
    stats: { rmsReprojPxGlobal: 0.81, medianParallaxDeg: 9.4 },
  } as OutputMap;
}

export function initBleBench(): void {
  const st: BenchState = { state: "idle", results: [], log: [] };
  window.__bleBench = st;
  document.body.innerHTML = "";
  const btn = document.createElement("button");
  btn.textContent = "Start BLE benchmark";
  btn.style.cssText = "font-size:28px;padding:32px;margin:48px auto;display:block;width:80%";
  const out = document.createElement("pre");
  out.style.cssText = "font-size:13px;white-space:pre-wrap;padding:8px";
  document.body.append(btn, out);
  const log = (m: string): void => {
    st.log.push(m);
    out.textContent = st.log.join("\n");
    console.log(`[blebench] ${m}`);
  };
  btn.onclick = () => {
    btn.disabled = true;
    run(st, log).catch((e: unknown) => {
      st.state = "error";
      st.error = e instanceof Error ? e.message : String(e);
      log(`ERROR ${st.error}`);
    });
  };
}

async function run(st: BenchState, log: (m: string) => void): Promise<void> {
  const qs = new URLSearchParams(location.search);
  const sizes = (qs.get("maps") ?? "512,2048").split(",").map(Number).filter((n) => n > 0);
  st.state = "connecting";
  // `?name=` narrows the chooser to the DUT (a bench has many fixtures in range).
  const name = qs.get("name") ?? "";
  const dev = await requestBleDevice(name ? { name } : undefined); // first await: the tap's gesture
  let sock: BleSocket | null = null;
  const client = new LedMapperClient("ble://bench", {
    socketFactory: () => (sock = new BleSocket(dev)),
    uploadChunkBytes: BLE_UPLOAD_CHUNK_BYTES,
    coldRetryLimit: 6,
    clientName: "blebench",
  });
  const t0 = performance.now();
  // Like the app (addDevice: coldRetryLimit 6), ride out a failed first GATT connect:
  // Android's "Connection attempt failed" right after the chooser is common, and the
  // client's backoff makes a fresh socket. A first-attempt failure is logged, not fatal.
  const welcomed = client.waitForWelcome(() => true, 45_000);
  void client.connect().catch((e: unknown) => {
    log(`connect attempt failed: ${e instanceof Error ? e.message : String(e)} (socket: ${(sock as BleSocket | null)?.lastError ?? "?"}); retrying`);
  });
  const w = await welcomed;
  st.welcomeMs = Math.round(performance.now() - t0);
  st.features = w.features ?? [];
  st.firmware = `${w.fwVersion} ${w.fwGitCommit.slice(0, 9)}${w.fwGitDirty ? "+" : ""}`;
  log(`connected in ${st.welcomeMs} ms, firmware ${st.firmware}`);
  st.state = "running";

  const rtt: number[] = [];
  for (let i = 0; i < 8; i++) {
    const a = performance.now();
    await client.getClock();
    rtt.push(Math.round(performance.now() - a));
  }
  st.rttMs = rtt;
  log(`get_clock round trips (ms): ${rtt.join(" ")}`);

  const timed = async (name: string, bytes: number, fn: () => Promise<unknown>, probe: boolean): Promise<void> => {
    const s = sock!.stats;
    const before = { ...s };
    const probes: number[] = [];
    let busy = true;
    const prober = (async () => {
      while (probe && busy) {
        await new Promise((r) => setTimeout(r, 250));
        if (!busy) break;
        const a = performance.now();
        try {
          await client.getClock(20_000);
          probes.push(Math.round(performance.now() - a));
        } catch {
          probes.push(-1);
        }
      }
    })();
    const a = performance.now();
    try {
      await fn();
    } finally {
      busy = false;
    }
    const ms = performance.now() - a;
    await prober;
    const r: BenchResult = {
      name,
      bytes,
      ms: Math.round(ms),
      kBps: Math.round((bytes / ms) * 100) / 100,
      writes: s.writes - before.writes,
      writeMs: Math.round(s.writeMs - before.writeMs),
      notifies: s.notifies - before.notifies,
      ...(probe ? { probeMs: probes } : {}),
    };
    st.results.push(r);
    log(
      `${name}: ${bytes} B in ${r.ms} ms = ${r.kBps} kB/s (${r.writes} writes, ${r.writeMs} ms in writes, ` +
        `${r.notifies} notifies)${probe ? ` control probes ms: ${probes.join(" ")}` : ""}`,
    );
  };

  for (const n of sizes) {
    const map = syntheticMap(n);
    const enc = encodeClient({ type: "submit_map", map } as never);
    await timed(`map${n}`, enc.length, () => client.submitMap(map), true);
  }

  const src = await (await fetch("blebench/effect.fx")).text();
  const { FxCompilerWorker } = await import("../effects/editor/compiler");
  const worker = new FxCompilerWorker();
  worker.warm();
  const c0 = performance.now();
  const compiled = await worker.compile(src); // includes the compiler download on a cold load
  const c1 = performance.now();
  const again = await worker.compile(src);
  st.compileMs = Math.round(performance.now() - c1);
  log(`effect compile: first ${Math.round(c1 - c0)} ms (incl. compiler load), warm ${st.compileMs} ms`);
  if (!compiled.ok || !again.ok) throw new Error(`effect did not compile: ${JSON.stringify(compiled.diagnostics)}`);
  const fxb = compiled.bytecode;
  const effEnc = encodeClient({ type: "submit_effect", effectId: "bench", fxb, activate: true } as never);
  for (let i = 0; i < 3; i++) {
    await timed(`effect#${i}`, effEnc.length, () => client.submitEffect("bench", fxb, true), false);
  }
  st.state = "done";
  log("DONE");
  client.close();
}
