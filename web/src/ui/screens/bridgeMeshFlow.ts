/**
 * "Add bridge to mesh" (desk D-629; issue #697): the dedicated flow, one step per screen
 * (owner rule 2026-11-18), from a meshed fixture's Mesh section.
 *
 *   #/mesh/bridge/<mesh id>[?from=<device id>]   check → add (five checked stages) → done
 *
 * The app reaches the paired bridge over its live connection (relay or LAN; the `mesh` query)
 * and a fixture in the mesh as the gateway (the app's own connection, or a short-lived one,
 * as the "Create a mesh" flow opens them). The steps themselves are net/bridgeMeshJoin.ts.
 * Nothing here touches the fixtures' effects: admitting a member never interrupts them.
 */

import { Button, icon, type IconName } from "../kit";
import type { Router, Screen } from "../app/router";
import { installCreditsFlowStyles } from "./creditsFlow.css";
import { installMeshStyles } from "./meshUi.css";
import { deviceStore, type KnownDevice } from "../../store/deviceStore";
import { meshStore, type MeshRecord } from "../../store/meshStore";
import { meshSignerLookup } from "../../store/meshSession";
import { ensureUnlocked, isMemberOf } from "../../net/meshAdmin";
import { BridgeLiveClient } from "../../net/bridgeLive";
import {
  bridgeMeshStart,
  initialStages,
  JoinAborted,
  parseBridgeMeshStatus,
  runBridgeJoin,
  type BridgeMeshLink,
  type BridgeMeshStart,
  type BridgeMeshStatus,
  type StageView,
} from "../../net/bridgeMeshJoin";
import { openMeshFixture, type MeshFlowClient } from "./meshFlow";
import { loadCreds } from "../../net/bridgeHub";
import { BRIDGE_LABEL } from "./meshModel";

/** The paired bridge, as the flow talks to it. */
export type BridgeMeshOpener = () => Promise<{ link: BridgeMeshLink; name: string; release: () => void }>;

/** The bridge this app paired with (Live via bridge), over a short-lived live connection. */
const defaultBridgeOpener: BridgeMeshOpener = async () => {
  const creds = loadCreds();
  if (!creds) throw new Error("NO_BRIDGE");
  const c = new BridgeLiveClient(creds, { preferLan: true });
  try {
    await c.connect();
  } catch (e) {
    c.close();
    throw new Error(`Couldn't reach your bridge (${(e as Error).message}). Is it on and online?`);
  }
  const link: BridgeMeshLink = {
    mesh: async (action, args = {}) => {
      const r = await c.query("mesh", { action, ...args });
      if (!r.ok) throw new Error(r.error ?? "the bridge refused");
      return parseBridgeMeshStatus(r.data);
    },
  };
  return { link, name: "your bridge", release: () => c.close() };
};

let bridgeOpener: BridgeMeshOpener = defaultBridgeOpener;
/** Demo mode and tests swap in a simulated bridge. */
export function setBridgeMeshOpener(o: BridgeMeshOpener | null): void {
  bridgeOpener = o ?? defaultBridgeOpener;
}

/** This app is paired with a bridge (or demo mode simulates one): the Mesh section offers
 * "Add bridge to mesh" only then. */
export function bridgePaired(): boolean {
  return bridgeOpener !== defaultBridgeOpener || loadCreds() !== null;
}

type Step = "check" | "add" | "done";
const STEPS: Step[] = ["check", "add", "done"];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function para(text: string, cls: string): HTMLParagraphElement {
  const p = document.createElement("p");
  p.className = cls;
  p.textContent = text;
  return p;
}

export function BridgeMeshFlowScreen(router: Router, opts: { meshId: number; from?: string }): Screen {
  installCreditsFlowStyles();
  installMeshStyles();
  const el = h("div", "screen screen--mesh");
  const wrap = h("div", "cf");
  el.append(wrap);

  let step: Step = "check";
  let rec: MeshRecord | null = null;
  let disposed = false;
  let error = "";
  /** null while the first check runs. */
  let start: BridgeMeshStart | "no-bridge" | "unreachable" | null = null;
  let status: BridgeMeshStatus | null = null;
  let stages: StageView[] = initialStages();
  let running = false;
  let bridge: { link: BridgeMeshLink; name: string; release: () => void } | null = null;
  let gateway: { client: MeshFlowClient; release: () => void } | null = null;

  const meshName = (): string => rec?.name ?? "your mesh";

  function page(o: { hero?: IconName; heroTone?: "ok" | "warn"; title: string; lead?: string; body?: HTMLElement[]; actions: HTMLElement }): void {
    const out: HTMLElement[] = [];
    const idx = STEPS.indexOf(step) + 1;
    const w = h("div", "cf-progress");
    w.setAttribute("role", "progressbar");
    w.setAttribute("aria-valuemin", "1");
    w.setAttribute("aria-valuemax", String(STEPS.length));
    w.setAttribute("aria-valuenow", String(idx));
    w.append(h("div", "cf-progress-text", `Step ${idx} of ${STEPS.length}`));
    const bar = h("div", "cf-progress-bar");
    for (let i = 1; i <= STEPS.length; i++) bar.append(h("i", i <= idx ? "on" : ""));
    w.append(bar);
    out.push(w);
    if (o.hero) {
      const hero = h("div", "cf-hero" + (o.heroTone ? ` cf-hero--${o.heroTone}` : ""));
      hero.append(icon(o.hero));
      out.push(hero);
    }
    const t = h("h1", "cf-title", o.title);
    t.tabIndex = -1;
    out.push(t);
    if (o.lead) out.push(para(o.lead, "cf-lead"));
    out.push(...(o.body ?? []));
    if (error) {
      const e = para(error, "cf-err");
      e.setAttribute("role", "alert");
      out.push(e);
    }
    out.push(o.actions);
    wrap.replaceChildren(...out);
  }

  function actions(primary: HTMLButtonElement | null, ...secondary: HTMLButtonElement[]): HTMLElement {
    const a = h("div", "cf-actions");
    if (primary) a.append(primary);
    for (const s of secondary) {
      s.classList.add("k-btn--quiet");
      a.append(s);
    }
    return a;
  }

  const goto = (s: Step): void => {
    step = s;
    render();
    wrap.querySelector<HTMLElement>(".cf-title")?.focus({ preventScroll: true });
  };

  const render = (): void => {
    if (disposed) return;
    if (step === "check") renderCheck();
    else if (step === "add") renderAdd();
    else renderDone();
  };

  function facts(): HTMLElement {
    const ul = h("ul", "cf-facts");
    const fact = (ic: IconName, title: string, text: string): void => {
      const li = h("li", "");
      const i = h("span", "cf-fact-icon");
      i.append(icon(ic));
      const body = h("div", "");
      body.append(h("div", "cf-fact-title", title), h("div", "cf-fact-text", text));
      li.append(i, body);
      ul.append(li);
    };
    fact("wifi", "It joins on its own radio", "The bridge talks to your fixtures directly, like they talk to each other. Keep it within a few metres of one of them.");
    fact("check", "This phone admits it", "Only this phone holds the mesh's admin key. The bridge gets the mesh's public key, never a secret.");
    fact("play", "It sends to the whole mesh", "Your AI tools on the bridge can then change every fixture at once. You can revoke that under People with access.");
    return ul;
  }

  function renderCheck(): void {
    if (!rec) {
      page({ title: "Add bridge to mesh", ...(error ? {} : { lead: "Loading…" }), actions: actions(null, Button({ label: "Back", onClick: () => router.back() })) });
      return;
    }
    if (start === null) {
      const spin = h("ul", "mf-steps");
      const li = h("li", "mf-step mf-step--busy");
      const t = h("div", "");
      t.append(h("div", "mf-step-name", "Your bridge"), h("div", "mf-step-text", "Checking it…"));
      li.append(h("span", "mf-step-icon"), t);
      spin.append(li);
      page({
        hero: "graph",
        title: `Add bridge to “${meshName()}”`,
        lead: "Checking your bridge first.",
        body: [spin],
        actions: actions(Button({ label: "Checking…", variant: "primary", disabled: true }), Button({ label: "Not now", onClick: () => router.back() })),
      });
      return;
    }
    if (start === "no-bridge") {
      page({
        hero: "graph",
        title: "Pair your bridge first",
        lead: "This phone isn't paired with a Splanc bridge yet. Pair it under Live via bridge, then come back to this mesh.",
        actions: actions(Button({ label: "Pair a bridge", variant: "primary", onClick: () => router.navigate("/bridge") }), Button({ label: "Back", onClick: () => router.back() })),
      });
      return;
    }
    if (start === "unreachable") {
      page({
        hero: "graph",
        heroTone: "warn",
        title: "Can't reach your bridge",
        actions: actions(Button({ label: "Try again", variant: "primary", onClick: () => void check() }), Button({ label: "Back", onClick: () => router.back() })),
      });
      return;
    }
    if (start === "no-radio") {
      page({
        hero: "graph",
        heroTone: "warn",
        title: "Update your bridge first",
        lead: "Its software has no mesh radio yet. Install the system update from the bridge's Updates screen, then try again. Your lights keep playing while it updates.",
        actions: actions(Button({ label: "Try again", variant: "primary", onClick: () => void check() }), Button({ label: "Back", onClick: () => router.back() })),
      });
      return;
    }
    const body: HTMLElement[] = [facts()];
    let lead = "Put your bridge in this mesh so it shows on the mesh map and can control every fixture together.";
    let label = "Add bridge";
    if (start === "elsewhere") {
      body.push(para("It's in another mesh right now. Adding it here takes it out of that one.", "cf-note"));
    } else if (start === "member-here") {
      lead = "It's already in this mesh. Finish setting it up so it can send your changes to every fixture.";
      label = "Finish setup";
    }
    if (status?.channel_ok === false) body.push(para(status.text.replace(/^Mesh: /, ""), "cf-note"));
    page({
      hero: "graph",
      title: `Add bridge to “${meshName()}”`,
      lead,
      body,
      actions: actions(Button({ label, variant: "primary", onClick: () => void startAdd() }), Button({ label: "Not now", onClick: () => router.back() })),
    });
  }

  function stageList(): HTMLElement {
    const ul = h("ul", "mf-steps");
    for (const s of stages) {
      const li = h("li", `mf-step mf-step--${s.state}`);
      const ic = h("span", "mf-step-icon");
      if (s.state === "ok") ic.append(icon("check"));
      else if (s.state === "err") ic.append(icon("alert"));
      const t = h("div", "");
      t.append(h("div", "mf-step-name", s.title), h("div", "mf-step-text", s.text));
      li.append(ic, t);
      ul.append(li);
    }
    return ul;
  }

  function renderAdd(): void {
    const failed = stages.some((s) => s.state === "err");
    page({
      title: running ? "Adding your bridge" : failed ? "The bridge didn't join" : "Adding your bridge",
      lead: running || !failed ? "Keep this screen open. This takes up to a minute; your lights keep playing." : "Fix what the step says, then try again.",
      body: [stageList()],
      actions: running
        ? actions(Button({ label: "Adding…", variant: "primary", disabled: true }))
        : actions(Button({ label: "Try again", variant: "primary", onClick: () => void startAdd() }), Button({ label: "Back", onClick: () => router.back() })),
    });
  }

  function renderDone(): void {
    page({
      hero: "check",
      heroTone: "ok",
      title: `Your bridge is in “${meshName()}”`,
      lead: "It shows on the mesh map as a square, linked to the fixtures it hears. Its AI tools can now change every fixture at once.",
      body: [stageList()],
      actions: actions(Button({ label: "Show the mesh map", variant: "primary", onClick: () => router.replace("/mesh/topology") }), Button({ label: "Done", onClick: finish })),
    });
  }

  async function openBridge(): Promise<void> {
    if (bridge) return;
    bridge = await bridgeOpener();
  }

  async function check(): Promise<void> {
    start = null;
    error = "";
    render();
    try {
      await openBridge();
      status = await bridge!.link.mesh("status");
      start = bridgeMeshStart(status, rec!.meshId);
    } catch (e) {
      bridge?.release();
      bridge = null;
      if ((e as Error).message === "NO_BRIDGE") start = "no-bridge";
      else {
        start = "unreachable";
        error = (e as Error).message;
      }
    }
    if (!disposed) render();
  }

  /** A fixture of this mesh to admit through: the one the flow was opened from, the app's
   * own connection, then the others this app knows. */
  async function openGateway(): Promise<MeshFlowClient> {
    if (gateway) return gateway.client;
    const mesh = rec!;
    const known = new Set(mesh.members.map((m) => m.deviceId).filter(Boolean));
    const order = (d: KnownDevice): number => (d.id === opts.from ? 0 : d.id === deviceStore.activeId() ? 1 : 2);
    const devs = deviceStore
      .list()
      .filter((d) => known.has(d.id) || d.id === opts.from)
      .sort((a, b) => order(a) - order(b));
    let why = "";
    for (const d of devs) {
      try {
        const g = await openMeshFixture(d);
        const s = await g.client.getMesh();
        if (isMemberOf(s, mesh.meshId) && (await ensureUnlocked(g.client as MeshFlowClient & object, meshSignerLookup, s))) {
          gateway = g;
          return g.client;
        }
        g.release();
        why = `${d.label} isn't in this mesh right now.`;
      } catch (e) {
        why = (e as Error).message;
      }
    }
    throw new Error(`Couldn't reach a fixture in “${mesh.name}” to admit the bridge through. Connect to one of them, then try again.${why ? ` (${why})` : ""}`);
  }

  async function startAdd(): Promise<void> {
    if (running || !rec) return;
    const mesh = rec;
    running = true;
    error = "";
    stages = initialStages();
    goto("add");
    try {
      await openBridge();
      // Re-read: a retry may find it further along.
      status = await bridge!.link.mesh("status");
      const member = bridgeMeshStart(status, mesh.meshId) === "member-here";
      const gw = member ? null : await openGateway();
      await runBridgeJoin(
        {
          bridge: bridge!.link,
          gateway: gw,
          meshId: mesh.meshId,
          adminPublic: mesh.adminPublic,
          remember: async (node, keyHash) => {
            rec = await meshStore.putMember(mesh.meshId, { deviceId: "", label: BRIDGE_LABEL, node, keyHash });
          },
          certify: (key) => meshStore.certifyKey(mesh.meshId, key, BRIDGE_LABEL),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          now: () => Date.now(),
          aborted: () => disposed,
        },
        status,
        (s) => {
          stages = s;
          if (!disposed && step === "add") render();
        },
      );
      running = false;
      if (!disposed) goto("done");
    } catch (e) {
      running = false;
      if (e instanceof JoinAborted || disposed) return;
      // A failure before the stages started (the bridge or the gateway unreachable).
      if (!stages.some((s) => s.state === "err")) error = (e as Error).message;
      render();
    }
  }

  function finish(): void {
    router.leave(router.origin() ?? "/maps");
  }

  return {
    el,
    onMount: () => {
      void (async () => {
        rec = (await meshStore.get(opts.meshId)) ?? null;
        if (!rec) {
          error = "This device doesn't hold that mesh's key.";
          render();
          return;
        }
        if (rec.role !== "admin") {
          error = "Only the phone that owns this mesh can add a bridge to it.";
          rec = null;
          render();
          return;
        }
        await check();
      })();
    },
    onUnmount: () => {
      disposed = true;
      bridge?.release();
      bridge = null;
      gateway?.release();
      gateway = null;
    },
  };
}
