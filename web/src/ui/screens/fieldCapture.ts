/**
 * Field capture: record the microphones and beat nodes of one or more fixtures until
 * stopped (net/fieldSession.ts), with a live view of each node and of how far apart the
 * fixtures' beats are. Sessions are kept on the phone and exported as one .tar each.
 *
 * The session outlives this screen: leaving it keeps recording (the banner on return
 * shows it); only Stop ends it.
 */

import { Button, Card } from "../kit";
import type { Router, Screen } from "../app/router";
import { deviceStore, type KnownDevice } from "../../store/deviceStore";
import { fieldCaptureStore, type FieldSessionMeta } from "../../store/fieldCaptureStore";
import { FieldSession, type CaptureClient, type CaptureOpener } from "../../net/fieldSession";
import { openMeshFixture } from "./meshFlow";
import { saveFile } from "../saveFile";
import { clock, megabytes, num, phaseSpread } from "./fieldCaptureModel";

const SELECTION_KEY = "splanc.fieldCapture.selection";
const UI_MS = 500;

/** The running session, across visits to the screen, and its markers so far. */
let active: FieldSession | null = null;
let marks = 0;

const opener: CaptureOpener = async (t) => {
  const dev = deviceStore.get(t.key);
  if (!dev) throw new Error("not a known fixture any more");
  const { client, release } = await openMeshFixture(dev);
  return { client: client as unknown as CaptureClient, release };
};

let stylesInstalled = false;
function installStyles(): void {
  if (stylesInstalled || typeof document === "undefined") return;
  stylesInstalled = true;
  const style = document.createElement("style");
  style.textContent = `
.screen--fieldcap { display:flex; flex-direction:column; gap:var(--sp-3); }
.fc-h { font-weight:600; margin-bottom:var(--sp-1); }
.fc-note { color:var(--text-dim); font-size:13px; }
.fc-pick { display:flex; align-items:center; gap:var(--sp-2); padding:6px 0; font-size:15px; }
.fc-pick input[type=checkbox] { width:20px; height:20px; }
.fc-label { width:100%; box-sizing:border-box; padding:8px; font-size:15px; margin:var(--sp-2) 0; }
.fc-big { font-size:2rem; font-weight:700; font-variant-numeric:tabular-nums; }
.fc-bar { display:flex; gap:var(--sp-2); align-items:center; flex-wrap:wrap; }
.fc-rec { display:inline-block; width:12px; height:12px; border-radius:50%; background:var(--err); animation:fc-blink 1s infinite; }
@keyframes fc-blink { 50% { opacity:0.2; } }
.fc-board { display:grid; grid-template-columns:auto 1fr; gap:2px var(--sp-3); font-size:13px; font-variant-numeric:tabular-nums; }
.fc-board > span:nth-child(odd) { color:var(--text-dim); }
.fc-state-recording { color:var(--ok); }
.fc-state-lost, .fc-state-unreachable { color:var(--err); }
.fc-state-connecting, .fc-state-no\\ audio { color:var(--warn); }
.fc-peers { width:100%; font-size:12px; font-variant-numeric:tabular-nums; border-collapse:collapse; margin-top:var(--sp-1); }
.fc-peers td, .fc-peers th { text-align:right; padding:1px 4px; }
.fc-peers th { color:var(--text-dim); font-weight:500; }
.fc-sess { display:flex; justify-content:space-between; align-items:center; gap:var(--sp-2); padding:6px 0; border-top:1px solid var(--border, #8883); font-size:13px; }
`;
  document.head.append(style);
}

function div(cls: string, ...kids: (Node | string)[]): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  d.append(...kids);
  return d;
}

function loadSelection(devs: KnownDevice[]): Set<string> {
  try {
    const s = JSON.parse(localStorage.getItem(SELECTION_KEY) ?? "null") as string[] | null;
    if (Array.isArray(s)) return new Set(s.filter((id) => devs.some((d) => d.id === id)));
  } catch {
    /* fall through */
  }
  const a = deviceStore.activeId();
  return new Set(a ? [a] : []);
}

const f1 = (v: number | string | undefined, d = 1): string => {
  const x = num(v);
  return Number.isFinite(x) ? x.toFixed(d) : "–";
};
const pct = (v: number | undefined): string => (v === undefined ? "–" : `${Math.round(v * 100)}%`);

export function FieldCaptureScreen(_router: Router): Screen {
  installStyles();
  const el = div("screen screen--fieldcap");
  const devs = deviceStore.list();
  const selected = loadSelection(devs);

  // -- Setup (when not recording) ------------------------------------------------
  const setup = Card(
    div("fc-h", "Fixtures to record"),
    div(
      "fc-note",
      "Each records its microphone (16 kHz) and its beat node. Fixtures on one mesh also show how far apart their beats are.",
    ),
  );
  for (const d of devs) {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selected.has(d.id);
    cb.addEventListener("change", () => {
      if (cb.checked) selected.add(d.id);
      else selected.delete(d.id);
      localStorage.setItem(SELECTION_KEY, JSON.stringify([...selected]));
      recBtn.disabled = selected.size === 0;
    });
    const lab = document.createElement("label");
    lab.className = "fc-pick";
    lab.append(cb, d.label + (d.id === deviceStore.activeId() ? " (connected)" : ""));
    setup.append(lab);
  }
  if (devs.length === 0) setup.append(div("fc-note", "No fixtures yet: set one up first."));
  const label = document.createElement("input");
  label.className = "fc-label";
  label.placeholder = "Label (venue, set…), optional";
  setup.append(label);

  // -- Controls --------------------------------------------------------------------
  const big = div("fc-big", "0:00");
  const sub = div("fc-note", "");
  /** Marks and errors: kept until the next one. */
  const msg = div("fc-note", "");
  const recBtn = Button({ label: "Record", icon: "mic", block: true, disabled: selected.size === 0, onClick: () => void toggle() });
  const markBtn = Button({ label: "Mark", variant: "quiet", onClick: () => mark() });
  const controls = Card(div("fc-bar", big), sub, msg, recBtn, markBtn);

  const boardsEl = div("fc-boards");
  const spreadEl = div("fc-note");
  const live = Card(div("fc-h", "Beat sync"), spreadEl, boardsEl);
  const sessionsEl = div("");
  const saved = Card(div("fc-h", "Saved captures"), sessionsEl);
  el.append(controls, setup, live, saved);

  // -- Wake lock: a sleeping phone drops every connection --------------------------
  type WakeLock = { release(): Promise<void> };
  const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<WakeLock> } };
  let wake: WakeLock | null = null;
  const holdAwake = (): void => {
    if (!active || wake || document.hidden || !nav.wakeLock) return;
    nav.wakeLock.request("screen").then(
      (w) => {
        if (active) wake = w;
        else void w.release().catch(() => undefined);
      },
      () => undefined,
    );
  };
  const letSleep = (): void => {
    void wake?.release().catch(() => undefined);
    wake = null;
  };
  const onVisible = (): void => {
    wake = null;
    holdAwake();
  };

  async function toggle(): Promise<void> {
    recBtn.disabled = true;
    const stopping = active !== null;
    try {
      if (active) {
        const s = active;
        active = null;
        await s.stop();
        letSleep();
      } else {
        const targets = devs.filter((d) => selected.has(d.id)).map((d) => ({ key: d.id, name: d.label }));
        if (targets.length === 0) return;
        const s = new FieldSession(targets, label.value.trim(), opener, fieldCaptureStore);
        marks = 0;
        active = s;
        await s.start().catch((e: unknown) => {
          active = null;
          throw e;
        });
        holdAwake();
      }
    } catch (e) {
      msg.textContent = `Couldn't ${stopping ? "save" : "start"}: ${(e as Error).message}`;
    } finally {
      recBtn.disabled = false;
      render();
      void listSessions();
    }
  }

  function mark(): void {
    if (!active) return;
    marks++;
    active.mark(`mark ${marks}`);
    msg.textContent = `Marked "mark ${marks}" at ${clock(active.elapsedMs)}`;
  }

  function renderBoards(s: FieldSession): void {
    const spread = phaseSpread(s.status.map((b) => ({ key: b.key, beat: b.track.stats.lastBeat })));
    const offs = spread.filter((r) => r.offsetMs !== null).map((r) => r.offsetMs!);
    spreadEl.textContent =
      offs.length >= 2
        ? `Beats ${Math.round(Math.max(...offs) - Math.min(...offs))} ms apart across ${offs.length} fixtures`
        : "Beat offsets show once two or more fixtures on one mesh lock.";
    boardsEl.replaceChildren(
      ...s.status.map((b, i) => {
        const st = b.track.stats;
        const bt = st.lastBeat;
        const off = spread[i]?.offsetMs;
        const cells: [string, string, string?][] = [
          ["State", b.state + (b.detail ? ` (${b.detail})` : ""), `fc-state-${b.state}`],
          ["Audio", `${clock((st.samples / 16000) * 1000)} · ${Math.round(Math.min(100, b.rate / 160))}% of rate · ${st.gaps} gaps`],
        ];
        if (bt) {
          cells.push(
            ["Beat out", `${f1(bt.outBpm)} BPM · ${pct(bt.outConf)} · #${bt.outCount ?? 0}${off != null ? ` · ${off >= 0 ? "+" : ""}${Math.round(off)} ms` : ""}`],
            ["Own mic", `${f1(bt.ownBpm)} BPM · ${pct(bt.ownConf)} (tempo ${f1(bt.ownTempoClarity, 2)}, phase ${f1(bt.ownPhaseClarity, 2)})`],
            ["Pool", `${f1(bt.poolBpm)} BPM · ${pct(bt.poolConf)} · ${bt.poolStreams ?? 0} streams`],
            ["Consensus", `${f1(bt.consensusBpm)} BPM · coherence ${f1(bt.coherence, 2)}${bt.solo ? " · SOLO" : ""}`],
            ["Mesh", `${bt.mesh ? `node ${bt.node} · ${bt.livePeers ?? 0} peers` : "off"} · rx ${bt.rxModels ?? 0}/${bt.rxOnsets ?? 0} tx ${bt.txModels ?? 0}/${bt.txOnsets ?? 0} drop ${bt.txDropped ?? 0}`],
          );
        } else cells.push(["Beat", st.beats > 0 ? "…" : "no beat view yet"]);
        const grid = div("fc-board");
        for (const [k, v, cls] of cells) {
          const a = document.createElement("span");
          a.textContent = k;
          const b2 = document.createElement("span");
          b2.textContent = v;
          if (cls) b2.className = cls;
          grid.append(a, b2);
        }
        const card = div("", div("fc-h", b.name), grid);
        if (bt?.peers && bt.peers.length > 0) {
          const t = document.createElement("table");
          t.className = "fc-peers";
          t.innerHTML = "<tr><th>peer</th><th>age</th><th>BPM</th><th>conf</th><th>Δphase</th><th>Δcount</th></tr>";
          for (const p of bt.peers) {
            const tr = document.createElement("tr");
            const pd = num(p.phaseDiff);
            for (const c of [
              String(p.node ?? "?"),
              `${p.ageMs ?? 0} ms`,
              f1(p.oscBpm),
              pct(p.oscConf),
              Number.isFinite(pd) && (bt.outBpm ?? 0) > 0 ? `${Math.round((pd * 60000) / bt.outBpm!)} ms` : "–",
              String(p.countDiff ?? 0),
            ]) {
              const td = document.createElement("td");
              td.textContent = c;
              tr.append(td);
            }
            t.append(tr);
          }
          card.append(t);
        }
        card.style.marginTop = i > 0 ? "var(--sp-3)" : "0";
        return card;
      }),
    );
  }

  function render(): void {
    const s = active;
    setup.style.display = s ? "none" : "";
    live.style.display = s ? "" : "none";
    const span = recBtn.querySelector("span");
    if (span) span.textContent = s ? "Stop and save" : "Record";
    recBtn.classList.toggle("k-btn--danger", s !== null);
    markBtn.style.display = s ? "" : "none";
    if (s) {
      big.replaceChildren(div("fc-rec"), " " + clock(s.elapsedMs));
      sub.textContent = `${megabytes(s.bytes)} saved on this phone · keep this screen on`;
      renderBoards(s);
    } else {
      big.textContent = "Ready";
      sub.textContent = "Records until you stop it. Leaving this screen keeps recording.";
    }
  }

  async function listSessions(): Promise<void> {
    let all: FieldSessionMeta[] = [];
    try {
      all = await fieldCaptureStore.list();
    } catch (e) {
      sessionsEl.replaceChildren(div("fc-note", `Storage unavailable: ${(e as Error).message}`));
      return;
    }
    if (all.length === 0) {
      sessionsEl.replaceChildren(div("fc-note", "None yet."));
      return;
    }
    sessionsEl.replaceChildren(
      ...all.map((m) => {
        const secs = Math.max(0, ...m.boards.map((b) => b.samples / m.rateHz));
        const when = new Date(m.startedAt).toLocaleString();
        const info = div(
          "",
          div("", `${m.label || "Capture"} · ${when}`),
          div("fc-note", `${clock(secs * 1000)} · ${m.boards.length} fixture${m.boards.length === 1 ? "" : "s"} · ${megabytes(m.bytes)}${m.endedAt ? "" : active?.id === m.id ? " · recording" : " · interrupted"}`),
        );
        const exp = Button({
          label: "Export",
          icon: "download",
          variant: "quiet",
          onClick: () =>
            void (async () => {
              exp.disabled = true;
              try {
                if (active?.id === m.id) await active.flush();
                const { blob, name } = await fieldCaptureStore.exportTar(m.id);
                await saveFile(blob, name, "application/x-tar");
              } catch (e) {
                msg.textContent = `Export failed: ${(e as Error).message}`;
              } finally {
                exp.disabled = false;
              }
            })(),
        });
        const del = Button({
          label: "Delete",
          variant: "quiet",
          disabled: active?.id === m.id,
          onClick: () => {
            if (!confirm(`Delete this capture (${megabytes(m.bytes)})?`)) return;
            void fieldCaptureStore.delete(m.id).then(listSessions);
          },
        });
        return div("fc-sess", info, div("fc-bar", exp, del));
      }),
    );
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    el,
    onMount: () => {
      render();
      void listSessions();
      holdAwake();
      document.addEventListener("visibilitychange", onVisible);
      timer = setInterval(render, UI_MS);
    },
    onUnmount: () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      letSleep();
    },
  };
}
