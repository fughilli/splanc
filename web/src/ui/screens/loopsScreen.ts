/**
 * The lamp's loops (route /device/loops; firmware feature "loop", docs/design/loop-mode.md):
 * the playlists stored on the lamp, which one is playing, and the way into the loop builder
 * (/device/loops/new, /device/loops/<id>; ui/screens/loopBuilder.ts). The schedule plays a
 * loop at set times ("Play a loop"); this screen also plays or stops one now.
 */

import { Button, toast } from "../kit";
import type { Router, Screen } from "../app/router";
import { appState } from "../app/state";
import {
  MAX_LOOPS,
  deviceHasLoops,
  loopControlMessage,
  loopNowLine,
  loopResultError,
  pauseWords,
  readLoop,
  summaryDetail,
  type LoopState,
} from "../../net/loop";
import { GroupOutcome, sendToGroup, targetWords, writeTarget, type GroupClient } from "../../net/groupWrite";
import type { ClientMessage } from "@ledmapper/protocol";
import type { MeshStateInfo } from "../../net/mesh";
import { meshMemberName } from "../../store/meshSession";
import { nodeLabel } from "./meshModel";
import { editorLamp } from "../app/editorLamp";
import { LoopBuilder, type LoopBuilderClient } from "./loopBuilder";
import { installPowerStyles } from "./power.css";
import { installScheduleStyles } from "./schedule.css";
import { installLoopStyles } from "./loop.css";

export function LoopsScreen(_router: Router): Screen {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  const el = document.createElement("div");
  el.className = "screen screen--pw";
  let st: LoopState | null = null;
  let err = "";
  /** The button just tapped: a loop to play, or the one that stops. */
  let acting: { action: "play" | "stop"; loopId: number } | null = null;
  /** What came of it, until the next tap or until the lamp plays something else. */
  let result: { text: string; error: boolean; loopId: number } | null = null;
  const names = new Map<string, string>();
  let unsub: (() => void) | null = null;
  const client = () => (appState.client?.isConnected ? appState.client : null);

  function headline(text: string, sub: string): HTMLElement[] {
    const h = document.createElement("h1");
    h.className = "screen-headline";
    h.textContent = text;
    const p = document.createElement("p");
    p.className = "screen-sub";
    p.textContent = sub;
    return [h, p];
  }

  function render(): void {
    const c = client();
    const parts = headline(
      "Loops",
      "Playlists stored on the lamp: it plays each effect for a while, then crossfades to the next, by itself. Play one from the schedule, or now.",
    );
    if (!c || !deviceHasLoops(c.welcome)) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = c ? "This lamp's firmware doesn't play loops yet. Update it from the device sheet." : "Connect a lamp to see its loops.";
      parts.push(p);
      el.replaceChildren(...parts);
      return;
    }
    const target = writeTarget(c as unknown as Partial<GroupClient>);
    if (target.kind === "mesh") {
      const g = document.createElement("div");
      g.className = "lp-group";
      g.textContent = `Changes and Play go to ${targetWords(target)}.`;
      parts.push(g);
    }
    if (!st) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = err || "Reading the lamp's loops…";
      parts.push(p);
      el.replaceChildren(...parts);
      return;
    }
    const now = st.now;
    const status = document.createElement("div");
    status.className = "sc-status";
    const running = st.loops.find((l) => l.id === now.loopId);
    status.textContent = now.loopId ? [loopNowLine(now, running?.name ?? "", (id) => names.get(id)), pauseWords(now)].filter(Boolean).join(" · ") : "No loop playing right now.";
    parts.push(status);
    if (result && !result.error && result.loopId !== (now.loopId || 0)) result = null;
    if (result) {
      const p = document.createElement("div");
      p.className = "sc-status";
      p.dataset["warn"] = String(result.error);
      p.setAttribute("role", "status");
      p.textContent = result.text;
      parts.push(p);
    }
    const list = document.createElement("div");
    list.className = "pw-list";
    for (const l of st.loops) {
      const row = document.createElement("div");
      row.className = "lp-loop-row";
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pw-tile";
      b.setAttribute("aria-pressed", String(l.id === now.loopId));
      const t = document.createElement("div");
      t.className = "pw-tile-text";
      const n = document.createElement("span");
      n.className = "pw-tile-name";
      n.textContent = `${l.name || `Loop ${l.id}`}${l.id === now.loopId ? " · playing" : ""}`;
      const h = document.createElement("span");
      h.className = "pw-tile-hint";
      h.textContent = summaryDetail(l);
      t.append(n, h);
      b.append(t);
      b.addEventListener("click", () => (location.hash = `#/device/loops/${l.id}`));
      row.append(
        b,
        l.id === now.loopId
          ? Button({ label: acting?.action === "stop" ? "Stopping…" : "Stop", variant: "quiet", disabled: acting !== null, onClick: () => void control("stop", l.id) })
          : Button({ label: acting?.action === "play" && acting.loopId === l.id ? "Starting…" : "Play now", icon: "play", variant: "quiet", disabled: acting !== null, onClick: () => void control("play", l.id) }),
      );
      list.append(row);
    }
    if (st.loops.length === 0) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = "No loops yet.";
      list.append(p);
    }
    parts.push(list);
    const full = st.loops.length >= (st.capacity || MAX_LOOPS);
    const f = document.createElement("div");
    f.className = "pw-footer";
    f.append(
      Button({
        label: full ? `The lamp holds ${st.capacity || MAX_LOOPS} loops` : "New loop",
        icon: "plus",
        variant: "primary",
        disabled: acting !== null || full,
        onClick: () => (location.hash = "#/device/loops/new"),
      }),
    );
    parts.push(f);
    el.replaceChildren(...parts);
  }

  async function control(action: "play" | "stop", loopId: number): Promise<void> {
    const c = client();
    if (!c) return;
    if (acting) return;
    acting = { action, loopId };
    result = null;
    render();
    try {
      if (writeTarget(c as unknown as Partial<GroupClient>).kind === "mesh") {
        // One anchor for every fixture (~1 s ahead): they start in step.
        const msg = loopControlMessage(action, action === "play" ? { loopId, anchorUnixMs: Date.now() + 1000 } : {});
        const out = new GroupOutcome();
        await sendToGroup(c as unknown as GroupClient, { type: "loop_control", ...msg } as unknown as ClientMessage, out);
        const mesh = (c as unknown as { meshState?: MeshStateInfo | null }).meshState ?? null;
        out.missRest(mesh);
        const text = out.actionLine(action === "play" ? "Playing" : "Stopped", (n) => meshMemberName({ meshState: mesh }, n) ?? nodeLabel(n));
        result = { text, error: !out.allOk, loopId: action === "play" ? loopId : 0 };
      } else {
        const r = await c.loopControl(loopControlMessage(action, action === "play" ? { loopId } : {}));
        const why = loopResultError(r.result);
        if (why) throw new Error(why);
      }
      st = await c.getLoops(0);
    } catch (e) {
      result = { text: `Couldn't ${action} it: ${e instanceof Error ? e.message : String(e)}`, error: true, loopId: 0 };
    } finally {
      acting = null;
      render();
    }
  }

  async function refresh(): Promise<void> {
    const c = client();
    if (!c || !deviceHasLoops(c.welcome)) {
      render();
      return;
    }
    try {
      st = await c.getLoops(0);
      err = "";
      if (!names.size) {
        const l = await c.listStoredEffects().catch(() => null);
        for (const e of l?.effects ?? []) if (e.name) names.set(e.effectId, e.name);
      }
    } catch (e) {
      err = `Couldn't read the loops: ${e instanceof Error ? e.message : String(e)}`;
    }
    render();
  }

  render();
  return {
    el,
    onMount: () => {
      let bound: unknown = null;
      const bind = (): void => {
        const c = client();
        if (c === bound) return;
        bound = c;
        void refresh();
      };
      unsub = appState.subscribe(bind);
      bind();
    },
    onUnmount: () => unsub?.(),
  };
}

/** /device/loops/<id|new>: the loop builder as a screen. */
export function LoopEditScreen(_router: Router, idParam: string | undefined): Screen {
  installPowerStyles();
  installScheduleStyles();
  installLoopStyles();
  const el = document.createElement("div");
  el.className = "screen screen--pw";
  let builder: { el: HTMLElement; destroy: () => void } | null = null;
  /** Keeps the lamp's session while the loop is edited: it is saved over this connection. */
  let releaseHold: (() => void) | null = null;
  let gone = false;
  const done = (): void => {
    location.hash = "#/device/loops";
  };

  const open = async (): Promise<void> => {
    const c = appState.client?.isConnected ? appState.client : null;
    if (!c || !deviceHasLoops(c.welcome)) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = c ? "This lamp's firmware doesn't play loops yet." : "Connect a lamp to edit its loops.";
      el.replaceChildren(p);
      return;
    }
    const id = idParam && idParam !== "new" ? Number(idParam) : 0;
    try {
      const list = await c.getLoops(0);
      const loop = id ? await readLoop(c, id) : null;
      if (id && !loop) {
        toast("That loop isn't on the lamp any more");
        done();
        return;
      }
      if (gone) return;
      releaseHold = appState.holdFlow("loop");
      builder = LoopBuilder({
        client: c as unknown as LoopBuilderClient,
        lamp: editorLamp() as unknown as () => Promise<LoopBuilderClient>,
        loop,
        usedIds: list.loops.map((l) => l.id),
        onDone: () => done(),
      });
      el.replaceChildren(builder.el);
    } catch (e) {
      const p = document.createElement("p");
      p.className = "pw-empty";
      p.textContent = `Couldn't read the loop: ${e instanceof Error ? e.message : String(e)}`;
      el.replaceChildren(p);
    }
  };

  const p = document.createElement("p");
  p.className = "pw-empty";
  p.textContent = "Reading the loop…";
  el.append(p);
  return {
    el,
    onMount: () => void open(),
    onUnmount: () => {
      gone = true;
      builder?.destroy();
      releaseHold?.();
    },
  };
}
