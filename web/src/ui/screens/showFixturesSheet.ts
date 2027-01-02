/**
 * Show Mode's fixtures in full: which are in the show (by room, too), their brightness, a
 * blink to find one, and keeping others at the bridge from changing them.
 */

import type { LedMapperClient } from "../../net/client";
import type { LivePlayer } from "../../net/liveProtocol";
import { bridgeHub } from "../../net/bridgeHub";
import { IconButton, Sheet, Slider, Switch, toast, type SliderHandle, type SwitchHandle } from "../kit";
import type { ShowFixture } from "./showFixtures";

export interface ShowFixturesHost {
  fixtures: () => readonly ShowFixture[];
  connected: () => boolean;
  toggle: (f: ShowFixture) => void;
  /** The fixture's own connection; null: none (a mesh member follows the connected one). */
  client: (f: ShowFixture) => LedMapperClient | null;
  /** The bridge's entry for it. */
  player: (f: ShowFixture) => LivePlayer | undefined;
  onClose: () => void;
}

export interface ShowFixturesSheet {
  update(): void;
  close(): void;
}

const BLINKS = 3;
const BLINK_MS = 350;

const brightnessOf = (c: LedMapperClient): number => (c.welcome as { brightness?: number } | null)?.brightness ?? 1;

/** Dip a lamp's light a few times, and leave it as it was. */
async function blink(c: LedMapperClient): Promise<void> {
  const before = brightnessOf(c);
  const wait = (): Promise<void> => new Promise((r) => setTimeout(r, BLINK_MS));
  try {
    for (let i = 0; i < BLINKS; i++) {
      await c.setBrightness(0.05, undefined, false);
      await wait();
      await c.setBrightness(Math.max(before, 0.6), undefined, false);
      await wait();
    }
  } finally {
    await c.setBrightness(before, undefined, false).catch(() => undefined);
  }
}

/** Send the last value only, one at a time. */
function dimmer(c: () => LedMapperClient | null): (v: number) => void {
  let next: number | null = null;
  let busy = false;
  return (v) => {
    next = v;
    if (busy) return;
    busy = true;
    void (async () => {
      while (next !== null) {
        const now = next;
        next = null;
        await c()?.setBrightness(now).catch(() => undefined);
      }
      busy = false;
    })();
  };
}

interface Row {
  el: HTMLElement;
  update(f: ShowFixture): void;
}

export function openShowFixtures(host: ShowFixturesHost): ShowFixturesSheet {
  const sheet = Sheet("Fixtures", { desktop: "details", onClose: () => host.onClose() });
  sheet.body.className = "sheet-stack show-fixtures-sheet";
  const lockRow = document.createElement("div");
  lockRow.className = "show-lamp-line show-lamp-lock";
  const lockText = document.createElement("span");
  lockText.textContent = "Only this app controls these";
  const lock = Switch({
    on: false,
    label: lockText.textContent,
    onChange: (on) => {
      void bridgeHub.lock(on, atBridge().map((p) => p.id)).catch(() => {
        toast("The bridge didn't answer. Try again.", { error: true });
        update();
      });
    },
  });
  lockRow.append(lockText, lock.el);
  const list = document.createElement("div");
  list.className = "show-lamps";
  const none = document.createElement("p");
  none.className = "device-stale-text";
  sheet.body.append(list, lockRow, none);

  const atBridge = (): LivePlayer[] => host.fixtures().filter((f) => f.on).map((f) => host.player(f)).filter((p) => p !== undefined);
  const now = (key: string): ShowFixture | undefined => host.fixtures().find((f) => f.key === key);

  function makeRow(key: string): Row {
    const el = document.createElement("div");
    el.className = "show-lamp";
    const line = document.createElement("div");
    line.className = "show-lamp-line";
    const text = document.createElement("div");
    text.className = "show-lamp-text";
    const name = document.createElement("span");
    name.className = "show-lamp-name";
    const sub = document.createElement("span");
    sub.className = "show-lamp-sub";
    text.append(name, sub);
    const client = (): LedMapperClient | null => {
      const f = now(key);
      return f ? host.client(f) : null;
    };
    const find = IconButton("blink", {
      title: "Blink",
      onClick: () => {
        const c = client();
        if (!c) return;
        find.disabled = true;
        void blink(c).catch(() => undefined).then(() => { find.disabled = false; });
      },
    });
    const sw = Switch({
      on: false,
      onChange: () => {
        const f = now(key);
        if (f) host.toggle(f);
        update();
      },
    });
    line.append(text, find, sw.el);
    el.append(line);
    const dim = dimmer(client);
    let bright: SliderHandle | null = null;
    return {
      el,
      update(f) {
        name.textContent = f.name;
        const member = f.node !== undefined;
        sub.textContent = f.note ?? (f.connected ? "Connected" : member ? "In the connected fixture's mesh" : f.on ? "In the show" : host.connected() ? "Available" : "Preview only");
        setSwitch(sw, f.on, `${f.name} in the show`);
        // (The connected one is always in it.)
        (sw.el as HTMLButtonElement).disabled = f.fixed !== null;
        sw.el.title = f.fixed ?? "";
        const c = f.on ? client() : null;
        find.hidden = !c;
        if (c && !bright) {
          bright = Slider({
            label: "Brightness", min: 0, max: 1, step: 0, value: brightnessOf(c),
            format: (v) => `${Math.round(v * 100)}%`, onInput: dim,
          });
          el.append(bright.el);
        }
        if (bright) bright.el.hidden = !c;
      },
    };
  }

  const rows = new Map<string, Row>();
  const heads = new Map<string, { el: HTMLElement; sw: SwitchHandle }>();
  function headOf(room: string, title: string): { el: HTMLElement; sw: SwitchHandle } {
    let h = heads.get(room);
    if (!h) {
      const el = document.createElement("div");
      el.className = "show-lamp-line show-lamp-room";
      const t = document.createElement("h3");
      t.textContent = title;
      const sw = Switch({
        on: false,
        onChange: (on) => {
          for (const f of host.fixtures()) if (roomOf(f) === room && f.fixed === null && f.on !== on) host.toggle(f);
          update();
        },
      });
      el.append(t, sw.el);
      h = { el, sw };
      heads.set(room, h);
    }
    return h;
  }
  const roomOf = (f: ShowFixture): string => (rooms().length > 1 ? host.player(f)?.room ?? "" : "");
  const rooms = (): string[] => [...new Set(host.fixtures().map((f) => host.player(f)?.room ?? ""))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));

  function update(): void {
    const fixtures = host.fixtures();
    for (const key of rows.keys()) if (!fixtures.some((f) => f.key === key)) rows.delete(key);
    const els: HTMLElement[] = [];
    const named = rooms();
    for (const room of named.length > 1 ? named : [""]) {
      const here = fixtures.filter((f) => roomOf(f) === room);
      const free = here.filter((f) => f.fixed === null);
      const title = named.length > 1 ? room || "No room" : "All fixtures";
      const h = headOf(room, title);
      h.el.firstElementChild!.textContent = title;
      setSwitch(h.sw, here.every((f) => f.on), `${title} in the show`);
      // Not connected, a tap on one connects to it: that can't be done with all of them.
      h.sw.el.hidden = !host.connected() || free.length < 2;
      els.push(h.el);
      for (const f of here) {
        let r = rows.get(f.key);
        if (!r) rows.set(f.key, (r = makeRow(f.key)));
        r.update(f);
        els.push(r.el);
      }
    }
    if (els.length !== list.children.length || els.some((e, i) => list.children[i] !== e)) list.replaceChildren(...els);
    const lamps = atBridge();
    lockRow.hidden = !host.connected() || lamps.length === 0;
    setSwitch(lock, lamps.length > 0 && lamps.every((p) => p.lock?.mine === true), "Only this app controls these");
    none.hidden = lockRow.hidden && host.connected();
    none.textContent = host.connected()
      ? "Other apps and agents at the bridge can't change these fixtures while this is on."
      : "Connect to a fixture to control it. The others here only choose what the previews are drawn on.";
  }
  update();
  return { update, close: () => sheet.close() };
}

function setSwitch(s: SwitchHandle, on: boolean, label: string): void {
  if (s.el.getAttribute("aria-checked") !== String(on)) s.set(on);
  s.el.setAttribute("aria-label", label);
}
