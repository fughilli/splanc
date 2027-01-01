/**
 * How an effect is getting on, in words, for the control that started it (net/effectLane.ts):
 * "Starting on 3 lamps…", "Next: Pulse", "Playing on 2 of 3 lamps so far · Kitchen
 * hasn't answered yet". A lamp that answers later, or gets the effect when it is back, isn't
 * reported to the app (the gateway only logs it), so the words leave that open.
 */

import type { EffectProgress } from "../net/effectLane";

export interface ProgressWords {
  /** The effect's name. */
  effect: string;
  /** The connected lamp's name. */
  lamp: string;
  /** A mesh node's name. */
  nameOf: (node: number) => string;
  /** "Playing on" a lamp, or what a deck that isn't on the lights does. */
  on?: string;
}

export function progressWords(p: EffectProgress, w: ProgressWords): string {
  const where = p.lamps > 1 ? `${p.lamps} lamps` : w.lamp;
  const on = w.on ?? "Playing on";
  switch (p.phase) {
    case "waiting":
      return `Next: ${w.effect}`;
    case "starting":
      return `Starting on ${where}…`;
    case "sent": {
      if (p.took === undefined) return `Sent to ${where}`;
      if (p.took >= p.lamps) return `${on} ${where}`;
      const missed = p.missed ?? [];
      const silent = missed.filter((m) => !m.answered).map((m) => w.nameOf(m.node));
      const not = missed.filter((m) => m.answered).map((m) => w.nameOf(m.node));
      return [
        `${on} ${p.took} of ${p.lamps} lamps${silent.length ? " so far" : ""}`,
        ...(silent.length ? [`${names(silent)} ${silent.length > 1 ? "haven't" : "hasn't"} answered yet`] : []),
        ...(not.length ? [`${names(not)} couldn't play it`] : []),
      ].join(" · ");
    }
    case "failed":
      return "It didn't play";
    case "replaced":
      return "";
  }
}

const names = (n: string[]): string => (n.length > 2 ? `${n.length} lamps` : n.join(" and "));
