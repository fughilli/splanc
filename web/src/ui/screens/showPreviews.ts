/**
 * Show Mode's live previews: for every fixture in the show, what each deck's effect looks
 * like on it, and what comes out through the crossfader. They run the firmware VM in a worker
 * (fx/liveTiles.ts), so cueing and crossfading work the same with no fixture connected.
 * They share one clock, the connected lamp's when there is one, so they are in step with each
 * other and with the lights.
 */

import type { FixtureLayout } from "./effectFixturePreview";
import type { UniformValueFlat } from "../../net/proto";
import type { RoomPlace } from "../../fx/preview";
import { wallNow, type ShowSync } from "../../fx/liveTiles";
import type { ThumbnailReply, ThumbnailRequest } from "../../fx/thumbnailFrames";

type Deck = 0 | 1;

export interface PreviewDeck {
  effectId: string;
  source: string;
  playing: boolean;
}

export interface PreviewFixture {
  key: string;
  name: string;
  /** Where it is in the room. */
  room?: RoomPlace | undefined;
}

/** Previews at once (two effects each); the rest of a big mesh is counted, not drawn. */
export const MAX_PREVIEWED = 8;
/** CSS px of a tile and of a fixture's output, and the most device px either is drawn at. */
const TILE_PX = 72;
const MAX_TILE_EDGE = 256;
const MAX_OUTPUT_EDGE = 160;

interface Job {
  id: number;
  signature: string;
  canvas: HTMLCanvasElement;
}

interface Tile {
  figure: HTMLElement;
  host: HTMLElement;
  /** On screen. */
  shown?: Job | undefined;
  /** Started, not painted yet: `shown` stays up meanwhile. */
  next?: Job | undefined;
}

interface Row {
  /** Where the fixture is in the room. */
  room?: RoomPlace | undefined;
  /** undefined while its map loads; null when none is saved (a sample shape is drawn). */
  layout: FixtureLayout | null | undefined;
  tiles: [Tile, Tile];
  output: { id: number; canvas: HTMLCanvasElement } | null;
}

export class ShowPreviews {
  /** Each deck's row of tiles, one per fixture in the show. */
  readonly decks: [HTMLElement, HTMLElement];
  private readonly rows = new Map<string, Row>();
  private readonly playing: [PreviewDeck | null, PreviewDeck | null] = [null, null];
  private readonly black: [boolean, boolean] = [true, true];
  private readonly values: [readonly UniformValueFlat[], readonly UniformValueFlat[]] = [[], []];
  private worker: Worker | null = null;
  private failed = typeof HTMLCanvasElement === "undefined" || !("transferControlToOffscreen" in HTMLCanvasElement.prototype);
  private fader = { position: 0, mode: 0 };
  /** When the show's time was 0, and when each deck's effect was cued (wallNow ms). */
  private origin = wallNow();
  private readonly since: [number, number] = [wallNow(), wallNow()];
  private nextId = 0;
  private disposed = false;

  constructor(
    private readonly makeWorker: () => Worker,
    private readonly loadLayout: (key: string) => Promise<FixtureLayout | null>,
    private animate: boolean,
    /** A fixture's map was found, or it has none. */
    private readonly onLayout: () => void = () => {},
  ) {
    this.decks = [0, 1].map((deck) => {
      const el = document.createElement("div");
      el.className = "show-deck-previews";
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", `Deck ${deck === 0 ? "A" : "B"} preview`);
      return el;
    }) as HTMLElement[] as [HTMLElement, HTMLElement];
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  /** The fixtures in the show, in order. */
  setFixtures(fixtures: readonly PreviewFixture[]): void {
    const drawn = fixtures.slice(0, MAX_PREVIEWED);
    for (const [key, row] of this.rows) {
      if (drawn.some((f) => f.key === key)) continue;
      this.rows.delete(key);
      this.close(row);
    }
    for (const { key, room } of drawn) {
      const known = this.rows.get(key);
      if (known) {
        if (JSON.stringify(known.room) === JSON.stringify(room)) continue;
        known.room = room;
        this.sync(known);
        continue;
      }
      const row: Row = { room, layout: undefined, tiles: [makeTile(), makeTile()], output: null };
      this.rows.set(key, row);
      void this.loadLayout(key).catch(() => null).then((layout) => {
        if (this.disposed || this.rows.get(key) !== row) return;
        row.layout = layout;
        this.sync(row);
        this.onLayout();
      });
    }
    for (const deck of [0, 1] as const) {
      const figures = drawn.map(({ key, name }) => {
        const { figure } = this.rows.get(key)!.tiles[deck];
        figure.lastElementChild!.textContent = name;
        figure.title = name;
        return figure;
      });
      const el = this.decks[deck];
      // Re-parenting a canvas is a repaint: leave the row alone when nothing moved.
      const same = figures.length === el.children.length && figures.every((f, i) => el.children[i] === f);
      if (!same) el.replaceChildren(...figures);
    }
  }

  /** Look again for the maps of these fixtures, if they had none. */
  retryLayouts(keys: readonly string[]): void {
    for (const key of keys) {
      const row = this.rows.get(key);
      if (row?.layout !== null) continue;
      void this.loadLayout(key).catch(() => null).then((layout) => {
        if (!layout || this.disposed || this.rows.get(key) !== row || row.layout !== null) return;
        row.layout = layout;
        this.sync(row);
        this.onLayout();
      });
    }
  }

  /** What a fixture shows through the crossfader; null until there is something to blend. */
  output(key: string): HTMLCanvasElement | null {
    return this.rows.get(key)?.output?.canvas ?? null;
  }

  /** The fixture has no saved map, so its previews use a sample shape. */
  sampleShape(key: string): boolean {
    return this.rows.get(key)?.layout === null;
  }

  /** Whether a deck with nothing on it is black, or leaves the other one at full. */
  setBlack(deck: Deck, black: boolean): void {
    if (this.black[deck] === black) return;
    this.black[deck] = black;
    for (const row of this.rows.values()) this.sync(row);
  }

  setDeck(deck: Deck, next: PreviewDeck | null): void {
    const before = this.playing[deck];
    if (before?.effectId !== next?.effectId || before?.source !== next?.source) {
      this.values[deck] = [];
      this.since[deck] = wallNow();
    }
    this.playing[deck] = next;
    this.decks[deck].classList.toggle("show-deck-previews--paused", !!next && !next.playing);
    for (const row of this.rows.values()) this.sync(row);
  }

  /** The deck's uniforms as they are on the lamp. */
  setValues(deck: Deck, values: readonly UniformValueFlat[]): void {
    if (JSON.stringify(values) === JSON.stringify(this.values[deck])) return;
    this.values[deck] = values;
    for (const { tiles } of this.rows.values()) {
      for (const job of [tiles[deck].shown, tiles[deck].next]) if (job) this.sendValues(deck, job.id);
    }
  }

  /** Follow the connected lamp's show clock and `shared state`. */
  follow(sync: ShowSync): void {
    this.origin = sync.origin;
    this.send({ sync });
  }

  setFader(position: number, mode: number): void {
    this.fader = { position, mode };
    this.send({ fader: this.fader });
  }

  setAnimate(animate: boolean): void {
    if (animate === this.animate) return;
    this.animate = animate;
    for (const row of this.rows.values()) this.sync(row);
  }

  private sync(row: Row): void {
    if (row.layout === undefined || this.failed) return;
    for (const deck of [0, 1] as const) {
      const tile = row.tiles[deck];
      const effect = this.playing[deck];
      if (!effect) {
        this.stop(tile);
        tile.host.replaceChildren();
        continue;
      }
      const signature = `${this.animate}|${row.layout !== null}|${JSON.stringify(row.room)}|${effect.effectId}|${effect.source}`;
      if ((tile.next ?? tile.shown)?.signature !== signature) this.start(row, deck, effect.source, signature);
      for (const job of [tile.shown, tile.next]) if (job) this.send({ freeze: { id: job.id, on: !effect.playing } });
    }
    this.syncOutput(row);
  }

  private start(row: Row, deck: Deck, source: string, signature: string): void {
    const tile = row.tiles[deck];
    if (tile.next) this.send({ cancel: tile.next.id });
    const id = ++this.nextId;
    const canvas = document.createElement("canvas");
    const layout = row.layout ?? undefined;
    try {
      const offscreen = canvas.transferControlToOffscreen();
      this.ensureWorker().postMessage({
        live: {
          id, source, animate: this.animate, canvas: offscreen, size: devicePixels(MAX_TILE_EDGE),
          layout: layout && { map: layout.map, topology: layout.topology, groups: layout.groups },
          // A cue sends the program alone, so the deck starts on its defaults.
          uniforms: undefined,
          assetRoot: new URL(".", document.baseURI).href,
          show: { deck, since: this.since[deck] },
          room: layout && row.room,
        },
      } satisfies ThumbnailRequest, [offscreen]);
    } catch {
      this.fail();
      return;
    }
    tile.next = { id, signature, canvas };
    this.sendValues(deck, id);
  }

  /** Blend what the two tiles show now. */
  private syncOutput(row: Row): void {
    const source = (deck: Deck): number | "black" | null => {
      const on = this.playing[deck];
      if (!on) return this.black[deck] ? "black" : null;
      return on.playing ? row.tiles[deck].shown?.id ?? null : null;
    };
    const a = source(0);
    const b = source(1);
    if (row.output) {
      this.send({ mixSources: { id: row.output.id, a, b } });
      return;
    }
    if (typeof a !== "number" && typeof b !== "number") return;
    const id = ++this.nextId;
    const canvas = document.createElement("canvas");
    try {
      const offscreen = canvas.transferControlToOffscreen();
      this.ensureWorker().postMessage(
        { mix: { id, a, b, canvas: offscreen, size: devicePixels(MAX_OUTPUT_EDGE) } } satisfies ThumbnailRequest,
        [offscreen],
      );
      row.output = { id, canvas };
      this.onLayout();
    } catch {
      this.fail();
    }
  }

  private sendValues(deck: Deck, id: number): void {
    const values = this.values[deck];
    if (values.length) this.send({ values: { id, values: values.map(({ slot, value }) => ({ slot, value: [...value] })) } });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.makeWorker();
    this.worker = worker;
    worker.onmessage = this.onReply;
    worker.onerror = () => this.fail();
    this.send({ fader: this.fader });
    this.send({ sync: { origin: this.origin } });
    if (document.hidden) this.send({ pause: true });
    return worker;
  }

  private send(message: ThumbnailRequest): void {
    this.worker?.postMessage(message);
  }

  private onReply = ({ data }: MessageEvent<ThumbnailReply>): void => {
    for (const row of this.rows.values()) {
      const tile = row.tiles.find((t) => t.next?.id === data.id);
      if (!tile?.next) continue;
      const old = tile.shown;
      if ("painted" in data) {
        tile.shown = tile.next;
        tile.next = undefined;
        tile.host.replaceChildren(tile.shown.canvas);
      } else {
        // It doesn't compile here. Not drawing it beats leaving the last effect up. The
        // failed job stays as `shown`, so it isn't tried again on every sync.
        tile.shown = tile.next;
        tile.next = undefined;
        tile.host.replaceChildren("No preview");
      }
      this.syncOutput(row);
      if (old) this.send({ cancel: old.id });
      return;
    }
  };

  /** No worker or no canvas to give it: the show runs without previews. */
  private fail(): void {
    this.failed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const { tiles } of this.rows.values()) for (const { host } of tiles) host.replaceChildren("No preview");
  }

  private stop(tile: Tile): void {
    for (const job of [tile.shown, tile.next]) if (job) this.send({ cancel: job.id });
    tile.shown = undefined;
    tile.next = undefined;
  }

  private close(row: Row): void {
    for (const tile of row.tiles) {
      this.stop(tile);
      tile.figure.remove();
    }
    if (row.output) {
      this.send({ cancel: row.output.id });
      row.output.canvas.remove();
    }
  }

  private onVisibility = (): void => this.send({ pause: document.hidden });

  dispose(): void {
    this.disposed = true;
    document.removeEventListener("visibilitychange", this.onVisibility);
    for (const row of this.rows.values()) this.close(row);
    this.rows.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}

function devicePixels(max: number): number {
  return Math.min(max, Math.round(TILE_PX * (window.devicePixelRatio || 1)));
}

function makeTile(): Tile {
  const figure = document.createElement("div");
  figure.className = "show-preview";
  const host = document.createElement("div");
  host.className = "show-preview-tile";
  const name = document.createElement("span");
  name.className = "show-preview-name";
  figure.append(host, name);
  return { figure, host };
}
