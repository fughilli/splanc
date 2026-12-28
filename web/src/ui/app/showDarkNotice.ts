/**
 * The bar under the header while the connected lamp is still faded to black from Show Mode
 * (store/showDark.ts): it says why the lamp is dark, and fades it back up.
 */

import { ServerErrorReply, type LedMapperClient } from "../../net/client";
import { deviceStore } from "../../store/deviceStore";
import { setShowDark, showDark, subscribeShowDark, type ShowDark } from "../../store/showDark";
import { Button, toast } from "../kit";
import { BLACK_ID } from "../screens/showEmptyDeck";
import { appState } from "./state";

const FADE_MS = 1500;

/** Fade to the other deck, then take the black off. */
export async function bringBack(c: LedMapperClient, dark: ShowDark, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  if (dark.members !== null) c.setMeshTargets(dark.members);
  try {
    await c.setCrossfade(dark.deck === 0 ? 1 : 0, (c.welcome as { crossfadeMode?: number } | null)?.crossfadeMode ?? 0, undefined, { durationMs: FADE_MS });
    await wait(FADE_MS + 200);
    await c.setEffect("", dark.deck);
  } finally {
    if (dark.members !== null) c.setMeshTargets(null);
  }
}

export function showDarkNotice(): HTMLElement {
  const el = document.createElement("div");
  el.className = "show-dark-notice";
  el.setAttribute("role", "status");
  el.hidden = true;
  const text = document.createElement("span");
  text.textContent = "Faded to black in Show mode";
  const btn = Button({
    label: "Bring back",
    onClick: () => {
      const c = appState.client;
      const id = deviceStore.activeId();
      const dark = showDark(id);
      if (!c?.isConnected || !dark) return;
      btn.disabled = true;
      void bringBack(c, dark)
        .then(() => setShowDark(id, null), () => toast("The lamp didn't answer. Try again.", { error: true }))
        .finally(() => { btn.disabled = false; });
    },
  });
  el.append(text, btn);

  let asked = "";
  let heard: LedMapperClient | null = null;
  const sync = (): void => {
    const c = appState.client;
    if (c && c !== heard) {
      heard = c;
      // Playing something brings the lights back (net/client.ts submitEffect): this lamp's,
      // or with the Mesh switch on everyone's.
      c.onPlayed(() => {
        const played = deviceStore.activeId();
        if (appState.client === c && (showDark(played)?.members === null || c.meshAll)) setShowDark(played, null);
      });
    }
    const id = deviceStore.activeId();
    const dark = showDark(id);
    const inShow = /^#\/show\b/.test(location.hash);
    if (!dark || !c?.isConnected || inShow) {
      el.hidden = true;
      if (!c?.isConnected || inShow) asked = "";
      return;
    }
    // Something else may have changed the decks meanwhile: ask the lamp, once per
    // connection and visit. (On a mesh another member may be the dark one.)
    if (dark.members !== null || asked === id) {
      el.hidden = false;
      return;
    }
    asked = id!;
    void c.getEffectUniforms(undefined, dark.deck, 3000).then(
      (r) => r.effectId === BLACK_ID,
      (e: unknown) => !(e instanceof ServerErrorReply && e.code === "no_effect"),
    ).then((still) => {
      if (!still) setShowDark(id, null);
      sync();
    });
  };
  appState.subscribe(sync);
  subscribeShowDark(sync);
  window.addEventListener("hashchange", sync);
  sync();
  return el;
}
