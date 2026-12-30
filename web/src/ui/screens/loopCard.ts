/**
 * Device sheet: the running loop at a glance (firmware feature "loop",
 * docs/design/loop-mode.md): "Looping Evening · 3/5 Embers · next in 2:41", why it is
 * paused, and Skip / Pause / Back to the loop. Hidden while no loop plays.
 */

import { Button, toast } from "../kit";
import { loopControlMessage, loopNowLine, loopResultError, pauseWords, type LoopClient, type LoopState } from "../../net/loop";
import { installScheduleStyles } from "./schedule.css";
import { installPowerStyles } from "./power.css";

export interface LoopCardClient extends Pick<LoopClient, "getLoops" | "loopControl"> {
  listStoredEffects?(): Promise<{ effects?: { effectId: string; name?: string }[] }>;
}

export function LoopCard(client: LoopCardClient, opts: { onOpen: () => void; now?: () => number }): HTMLElement {
  installPowerStyles();
  installScheduleStyles();
  const now = opts.now ?? (() => Date.now());
  const el = document.createElement("div");
  el.className = "sc-card lp-card";
  el.hidden = true;
  let st: LoopState | null = null;
  let readAt = 0;
  let busy = false;
  const names = new Map<string, string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let titleEl: HTMLElement | null = null;
  const line = (): string => {
    const n = { ...st!.now, endsInMs: Math.max(0, st!.now.endsInMs - (now() - readAt)) };
    return loopNowLine(n, st!.loops.find((l) => l.id === n.loopId)?.name ?? "", (id) => names.get(id));
  };

  const render = (): void => {
    if (!st || st.now.loopId === 0) {
      el.hidden = true;
      el.replaceChildren();
      return;
    }
    el.hidden = false;
    const n = st.now;
    const text = document.createElement("div");
    text.className = "sc-card-text";
    const cap = document.createElement("span");
    cap.className = "sc-cap";
    cap.textContent = "Loop";
    const title = document.createElement("span");
    title.className = "sc-title";
    title.textContent = line();
    titleEl = title;
    text.append(cap, title);
    const why = pauseWords(n);
    if (why) {
      const d = document.createElement("span");
      d.className = "sc-detail";
      d.textContent = why;
      text.append(d);
    }
    const acts = document.createElement("div");
    acts.className = "pw-actions";
    const paused = n.paused !== "none";
    if (paused) {
      acts.append(Button({ label: "Back to the loop", icon: "play", variant: "primary", disabled: busy, onClick: () => void act("resume") }));
    } else {
      if (n.nEntries > 1) acts.append(Button({ label: "Skip to the next", variant: "quiet", disabled: busy, onClick: () => void act("skip") }));
      acts.append(Button({ label: "Pause", variant: "quiet", disabled: busy, onClick: () => void act("pause") }));
    }
    acts.append(Button({ label: "Loops", variant: "quiet", onClick: opts.onOpen }));
    el.replaceChildren(text, acts);
  };

  const read = async (): Promise<void> => {
    try {
      st = await client.getLoops(0);
      readAt = now();
      if (st.now.loopId && st.now.effectId && !names.has(st.now.effectId) && client.listStoredEffects) {
        const l = await client.listStoredEffects().catch(() => ({ effects: [] }));
        for (const e of l.effects ?? []) if (e.name) names.set(e.effectId, e.name);
      }
    } catch {
      st = null;
    }
    render();
  };

  const act = async (a: "resume" | "skip" | "pause"): Promise<void> => {
    busy = true;
    render();
    try {
      const r = await client.loopControl(loopControlMessage(a));
      const why = loopResultError(r.result);
      if (why) throw new Error(why);
      st = r;
      readAt = now();
    } catch (e) {
      toast(`Couldn't ${a === "resume" ? "go back to the loop" : a}: ${e instanceof Error ? e.message : String(e)}`, { error: true });
    } finally {
      busy = false;
      await read();
    }
  };

  // A local countdown, re-read when an entry is due to change (and on each open).
  timer = setInterval(() => {
    if (!el.isConnected && readAt > 0) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    if (!st || st.now.loopId === 0) return;
    if (st.now.paused === "none" && st.now.endsInMs - (now() - readAt) <= -1500) void read();
    else if (titleEl) titleEl.textContent = line();
  }, 1000);
  (timer as { unref?: () => void }).unref?.();

  void read();
  return el;
}
