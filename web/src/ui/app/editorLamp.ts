/**
 * The lamp an editor saves to. The editor is opened over one connection, which another phone
 * can get once nobody has used this app for a while (flowHold.ts). "Save" then needs the
 * app's present connection to the same lamp; without one, tapping it asks for the lamp again.
 * The editor keeps what was made either way.
 */

import { isBleUrl } from "../../net/bleTransport";
import type { LedMapperClient } from "../../net/client";
import { deviceStore } from "../../store/deviceStore";
import { appState, type ConnStatus } from "./state";

/** A lamp somebody else uses refuses every try; a free one is there within a few seconds. */
const BACK_MS = 20_000;
/** A mesh member says so right after the connection. */
const MESH_MS = 5_000;
const KEPT = "Your changes are still here.";

interface Conn {
  client: LedMapperClient | null;
  status: Pick<ConnStatus, "state">;
  connect(url: string, label?: string, opts?: { coldRetryLimit?: number }): void;
  subscribe(fn: () => void): () => void;
}

const macOf = (c: LedMapperClient): string => (c.welcome?.mac ?? "").toUpperCase();

/** Call it when the editor opens. The result gives the connection to save over, or rejects
 * with what the user can do about it. */
export function editorLamp(
  app: Conn = appState,
  wait = { back: BACK_MS, mesh: MESH_MS },
): () => Promise<LedMapperClient> {
  const first = app.client;
  const id = deviceStore.activeId();
  const mac = first ? macOf(first) : "";
  const name = first?.welcome?.deviceName || (id && deviceStore.get(id)?.label) || "the lamp";
  const member = !!first?.meshState?.member;
  const same = (c: LedMapperClient): boolean => c === first || (mac ? macOf(c) === mac : c.url === first?.url);

  /** Until `ready`, or `ms`. */
  const until = (ready: () => boolean, ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      let timer: ReturnType<typeof setInterval> | null = null;
      const end = Date.now() + ms;
      const look = (): void => {
        const ok = ready();
        if (!ok && Date.now() < end) return;
        if (timer !== null) clearInterval(timer);
        resolve(ok);
      };
      timer = setInterval(look, 100);
      look();
    });

  return async () => {
    if (!first) throw new Error("no lamp is connected");
    if (!app.client?.isConnected) {
      if (app.client === null && app.status.state !== "connecting") {
        if (isBleUrl(first.url)) throw new Error(`${name} isn't connected any more. ${KEPT} Connect to it, then save again`);
        app.connect((id && deviceStore.get(id)?.wssUrl) || first.url, undefined, { coldRetryLimit: 6 });
      }
      if (!(await until(() => !!app.client?.isConnected && app.status.state === "connected", wait.back))) {
        throw new Error(`${name} can't be reached, another phone or browser tab may be using it. ${KEPT} Try again once it is free`);
      }
    }
    const c = app.client!;
    if (!same(c)) throw new Error(`the app is connected to another lamp now. ${KEPT} Connect to ${name} again, then save`);
    if (member) await until(() => !!c.meshState?.member, wait.mesh);
    return c;
  };
}
