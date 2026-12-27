/**
 * LED groups editor: the Groups panel on Map Detail (docs/design/led-groups.md
 * §7). A tree of the map's named, nested LED groups: tap a row to focus it
 * (its LEDs lit, the rest dimmed), its swatch to recolour, "⋯" for Edit LEDs /
 * Rename / Add child / Move under… / Colour / Delete. While the panel is open
 * the 3D view colours every LED by its deepest group.
 *
 * New group and Edit LEDs run the selection mode (groupSelect.ts), then the
 * name sheet (groupSheets.ts). Save writes the map library; Send to device
 * submits the groups and relinks any running group effect (D-708: between
 * frames, no restart). mapDetail.ts only mounts this.
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { isPartialMap, PARTIAL_MAP_GROUPS_TEXT } from "../../geom/mapComplete";
import {
  autoColor,
  idsToRanges,
  leafGroupOf,
  naturalSortGroups,
  normalizeGroups,
  rangesToIds,
  resolveGroups,
  type LedGroupDef,
  type LedGroupsDoc,
  type ResolvedGroups,
} from "../../geom/ledGroups";
import { groupsHash } from "../../net/ledGroupsWire";
import { mapStore } from "../../store/mapStore";
import { appState } from "../app/state";
import { Button, IconButton, icon, toast } from "../kit";
import type { MapView } from "../mapview";
import { deviceGroupsLink, type DeviceGroupsState } from "./groupDevice";
import { openGroupSelect, type GroupSelectHandle } from "./groupSelect";
import {
  allPaths,
  deleteSubtree,
  depthOf,
  leafName,
  parentPath,
  renamePrefix,
  runCount,
} from "./groupSelectModel";
import {
  cssColor,
  openColorSheet,
  openDeleteSheet,
  openMenu,
  openNameSheet,
  openSendSheet,
  type MenuItem,
} from "./groupSheets";
import { installGroupsStyles } from "./groupsPanel.css";

export interface GroupsPanelOpts {
  mapId: string;
  /** The working map (may hold unsaved transform edits; LED ids don't change). */
  map: () => OutputMap;
  topology: () => Topology | null;
  view: () => MapView | null;
  /** The Map Detail screen element and its viewport (for selection mode). */
  screenEl: HTMLElement;
  stage: HTMLElement;
  initial: LedGroupsDoc | null;
  /** The panel's height changed (rows added, banner shown). */
  onLayout: () => void;
}

export interface GroupsPanelHandle {
  el: HTMLElement;
  /** Panel shown: colour the view by group and check the device. */
  activate: () => void;
  /** Panel hidden: back to the normal view colours. */
  deactivate: () => void;
  /** Start "New group" directly (the empty state / a deep link). */
  newGroup: () => void;
  dirty: () => boolean;
  /** Leave any selection mode (screen unmount). */
  dispose: () => void;
}

/** The colour a path shows in (its own, else the palette by position). */
export function colorOfPath(doc: LedGroupsDoc, path: string, order: string[] = allPaths(doc.groups)): number {
  const own = doc.groups.find((g) => g.path === path)?.color ?? 0;
  if (own) return own;
  const i = order.indexOf(path);
  return autoColor(i < 0 ? 0 : i);
}

/** Per map.leds index: the CSS colour of the LED's deepest group (null = in no
 * group), or with `focus`, the focused group's colour on its members only. */
export function groupColorsFor(
  doc: LedGroupsDoc,
  res: ResolvedGroups,
  map: OutputMap,
  focus: string | null,
): (string | null)[] {
  const order = allPaths(doc.groups);
  if (focus !== null) {
    const m = res.byPath.get(focus);
    const set = new Set(m ? Array.from(m.members) : []);
    const c = cssColor(colorOfPath(doc, focus, order));
    return map.leds.map((l) => (set.has(l.id) ? c : null));
  }
  const cache = new Map<string, string>();
  return map.leds.map((l) => {
    const p = leafGroupOf(res, l.id);
    if (p === null) return null;
    let c = cache.get(p);
    if (c === undefined) {
      c = cssColor(colorOfPath(doc, p, order));
      cache.set(p, c);
    }
    return c;
  });
}

const sig = (d: LedGroupsDoc): string => JSON.stringify(normalizeGroups(d).groups);

export function GroupsPanel(o: GroupsPanelOpts): GroupsPanelHandle {
  installGroupsStyles();
  const ledCount = (): number => o.map().ledCount;
  let doc: LedGroupsDoc = o.initial
    ? { mapId: o.map().mapId, groups: o.initial.groups.map((g) => ({ ...g, ranges: g.ranges.slice() })) }
    : { mapId: o.map().mapId, groups: [] };
  let saved: LedGroupsDoc = doc;
  let savedSig = sig(doc);
  let res: ResolvedGroups = resolveGroups(doc, ledCount());
  let focus: string | null = null;
  let active = false;
  let selecting: GroupSelectHandle | null = null;
  let device: DeviceGroupsState | null = null;

  const el = document.createElement("div");
  el.className = "grp-panel";

  // Header: title, summary, and the panel overflow.
  const head = document.createElement("div");
  head.className = "grp-head";
  const headText = document.createElement("div");
  const title = document.createElement("div");
  title.className = "grp-head-title";
  title.textContent = "Groups";
  const meta = document.createElement("div");
  meta.className = "grp-head-meta";
  headText.append(title, meta);
  const headMore = IconButton("more", {
    title: "More",
    onClick: () =>
      openMenu(
        "Groups",
        [
          {
            label: "Delete all groups",
            icon: "trash",
            danger: true,
            onClick: () => {
              const leds = grouped();
              if (doc.groups.length === 0) return;
              const n = allPaths(doc.groups).length;
              openDeleteSheet("", 0, leds, () => setDoc({ ...doc, groups: [] }, false), `Delete all ${n} groups (${leds} LEDs)?`);
            },
          },
        ],
        headMore,
      ),
  });
  head.append(headText, headMore);

  const banner = document.createElement("div");
  banner.className = "grp-banner";
  banner.style.display = "none";

  const tree = document.createElement("ul");
  tree.className = "grp-tree";
  tree.setAttribute("aria-label", "LED groups");

  const empty = document.createElement("div");
  empty.className = "grp-empty";

  const footer = document.createElement("div");
  footer.className = "grp-footer";
  const newBtn = Button({ label: "New group", icon: "plus", variant: "quiet", onClick: () => newGroup() });
  const saveBtn = Button({ label: "Save", icon: "save", onClick: () => void save() });
  footer.append(newBtn, saveBtn);

  // Send to device: its own full-width row, only with a device that stores groups.
  const sendBtn = Button({
    label: "Send to device",
    icon: "map-to-device",
    variant: "quiet",
    block: true,
    onClick: () => send(),
  });
  sendBtn.classList.add("grp-send");
  sendBtn.style.display = "none";
  const sendNote = document.createElement("p");
  sendNote.className = "gsheet-note";
  sendNote.style.display = "none";

  el.append(head, banner, tree, empty, footer, sendBtn, sendNote);

  // -- state changes ---------------------------------------------------------------

  function setDoc(next: LedGroupsDoc, keepFocus = true): void {
    doc = next;
    res = resolveGroups(doc, ledCount());
    if (!keepFocus || (focus !== null && !res.byPath.has(focus))) focus = null;
    render();
  }

  function paintView(): void {
    const v = o.view();
    if (!v) return;
    if (!active) {
      v.setGroupColors(null);
      return;
    }
    v.setGroupColors(groupColorsFor(doc, res, o.map(), focus));
  }

  function render(): void {
    const order = allPaths(doc.groups);
    const n = doc.groups.length;
    meta.textContent =
      n === 0 ? "No groups yet" : `${order.length} group${order.length === 1 ? "" : "s"} · ${grouped()} of ${ledCount()} LEDs grouped`;
    tree.innerHTML = "";
    for (const p of order) tree.append(row(p, order));
    tree.style.display = order.length ? "" : "none";
    empty.style.display = order.length ? "none" : "";
    if (!order.length) {
      empty.innerHTML = "";
      const t = document.createElement("p");
      t.textContent = "Name parts of the fixture (tips, faces, rings) so effects can light them on their own.";
      empty.append(t);
    }
    const dirty = sig(doc) !== savedSig;
    saveBtn.disabled = !dirty;
    paintView();
    o.onLayout();
  }

  function grouped(): number {
    const s = new Set<number>();
    for (const r of res.byPath.values()) for (const id of r.members) s.add(id);
    return s.size;
  }

  function row(p: string, order: string[]): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "grp-row" + (focus === p ? " grp-row--focus" : "");
    li.style.setProperty("--grp-depth", String(depthOf(p)));
    li.dataset["path"] = p;
    const listed = doc.groups.find((g) => g.path === p);
    const r = res.byPath.get(p);
    const members = r ? r.members.length : 0;
    const direct = listed ? rangesToIds(listed.ranges) : [];
    const kids = r ? r.children.length : 0;

    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "grp-swatch";
    sw.title = `Colour of ${p}`;
    sw.setAttribute("aria-label", `Colour of ${p}`);
    const dot = document.createElement("span");
    dot.className = "grp-swatch-dot";
    dot.style.background = cssColor(colorOfPath(doc, p, order));
    sw.append(dot);
    sw.addEventListener("click", () => recolor(p));

    const main = document.createElement("button");
    main.type = "button";
    main.className = "grp-main";
    main.setAttribute("aria-pressed", String(focus === p));
    const name = document.createElement("span");
    name.className = "grp-name" + (listed ? "" : " grp-name--implicit");
    name.textContent = leafName(p);
    const cnt = document.createElement("span");
    cnt.className = "grp-count";
    const runs = runCount(direct);
    cnt.textContent =
      `${members} LED${members === 1 ? "" : "s"}` +
      (kids ? ` · ${kids} subgroup${kids === 1 ? "" : "s"}` : "") +
      (runs > 1 ? ` · ${runs} runs` : "");
    main.append(name, cnt);
    main.addEventListener("click", () => {
      focus = focus === p ? null : p;
      render();
    });

    const more = IconButton("more", { title: `Options for ${p}`, className: "grp-more" });
    more.addEventListener("click", () => openMenu(p, menuFor(p), more));
    li.append(sw, main, more);
    return li;
  }

  function menuFor(p: string): MenuItem[] {
    return [
      { label: "Edit LEDs", icon: "edit", onClick: () => editLeds(p) },
      { label: "Rename", icon: "tag", onClick: () => rename(p, "Rename") },
      { label: "Add child", icon: "plus", onClick: () => newGroup(p) },
      { label: "Move under…", icon: "folder", onClick: () => rename(p, "Move under…") },
      { label: "Colour", icon: "sparkles", onClick: () => recolor(p) },
      { label: "Delete", icon: "trash", danger: true, onClick: () => del(p) },
    ];
  }

  // -- edits -----------------------------------------------------------------------

  function upsert(p: string, patch: Partial<LedGroupDef>): LedGroupDef[] {
    const i = doc.groups.findIndex((g) => g.path === p);
    if (i >= 0) return doc.groups.map((g, k) => (k === i ? { ...g, ...patch } : g));
    // An implicit group becomes listed, after its last descendant.
    let at = -1;
    doc.groups.forEach((g, k) => {
      if (g.path.startsWith(p + ".")) at = k;
    });
    const out = doc.groups.slice();
    out.splice(at + 1, 0, { path: p, ranges: [], ...patch });
    return out;
  }

  function newGroup(parent = ""): void {
    select({
      title: "New group",
      subtitle: parent ? `in ${parent}` : undefined,
      initial: [],
      requireSome: true,
      nextLabel: "Next",
      onNext: (ids) => nameStep(ids, parent),
    });
  }

  function nameStep(ids: number[], parent: string): void {
    const order = allPaths(doc.groups);
    openNameSheet({
      title: "Name the group",
      step: `Step 2 of 2 · ${ids.length} LED${ids.length === 1 ? "" : "s"}`,
      doc,
      ledCount: ledCount(),
      initialParent: parent,
      initialColor: autoColor(order.length),
      confirmLabel: "Create",
      backLabel: "Back to selection",
      onBack: () =>
        select({
          title: "New group",
          subtitle: parent ? `in ${parent}` : undefined,
          initial: ids,
          requireSome: true,
          nextLabel: "Next",
          onNext: (again) => nameStep(again, parent),
        }),
      onConfirm: (path, color) => {
        const next = naturalSortGroups({ ...doc, groups: [...doc.groups, { path, ranges: idsToRanges(ids), color }] });
        focus = path;
        setDoc(next);
        toast(`Group '${path}' created: ${ids.length} LEDs`);
      },
    });
  }

  function editLeds(p: string): void {
    const listed = doc.groups.find((g) => g.path === p);
    const direct = listed ? rangesToIds(listed.ranges) : [];
    const directSet = new Set(direct);
    const members = res.byPath.get(p)?.members ?? new Uint32Array();
    const inherited = Array.from(members).filter((id) => !directSet.has(id));
    select({
      title: "Edit LEDs",
      subtitle: p,
      initial: direct,
      locked: inherited,
      requireSome: false,
      nextLabel: "Done",
      onNext: (ids) => {
        setDoc({ ...doc, groups: upsert(p, { ranges: idsToRanges(ids) }) });
        focus = p;
        render();
      },
    });
  }

  function rename(p: string, title: string): void {
    openNameSheet({
      title,
      doc,
      ledCount: ledCount(),
      initialName: leafName(p),
      initialParent: parentPath(p),
      moving: p,
      showColor: false,
      confirmLabel: title === "Rename" ? "Rename" : "Move",
      onConfirm: (to) => {
        const next = renamePrefix(doc.groups, p, to);
        if (next === null) return;
        if (focus !== null && (focus === p || focus.startsWith(p + "."))) focus = to + focus.slice(p.length);
        setDoc({ ...doc, groups: next });
      },
    });
  }

  function recolor(p: string): void {
    openColorSheet(`Colour of ${p}`, colorOfPath(doc, p), (c) => setDoc({ ...doc, groups: upsert(p, { color: c }) }));
  }

  function del(p: string): void {
    const subs = allPaths(doc.groups).filter((q) => q !== p && q.startsWith(p + ".")).length;
    const leds = res.byPath.get(p)?.members.length ?? 0;
    openDeleteSheet(p, subs, leds, () => {
      setDoc({ ...doc, groups: deleteSubtree(doc.groups, p) }, false);
      toast(`Deleted '${p}'`);
    });
  }

  function select(s: {
    title: string;
    subtitle?: string | undefined;
    initial: number[];
    locked?: number[];
    requireSome: boolean;
    nextLabel: string;
    onNext: (ids: number[]) => void;
  }): void {
    const v = o.view();
    if (!v) return;
    selecting?.close();
    // Show the groups in their colours under the selection (not one focused group).
    const prevFocus = focus;
    focus = null;
    paintView();
    selecting = openGroupSelect({
      screenEl: o.screenEl,
      stage: o.stage,
      view: v,
      map: o.map(),
      topology: o.topology(),
      title: s.title,
      ...(s.subtitle ? { subtitle: s.subtitle } : {}),
      initial: s.initial,
      locked: s.locked ?? [],
      nextLabel: s.nextLabel,
      requireSome: s.requireSome,
      onNext: (ids) => {
        selecting = null;
        s.onNext(ids);
      },
      onCancel: () => {
        selecting = null;
        focus = prevFocus;
        render();
      },
    });
  }

  async function save(): Promise<void> {
    const norm = normalizeGroups({ ...doc, mapId: o.map().mapId });
    await mapStore.setGroups(o.mapId, norm.groups.length ? norm : null);
    saved = norm;
    savedSig = sig(doc);
    render();
    toast(norm.groups.length ? `Saved ${norm.groups.length} group${norm.groups.length === 1 ? "" : "s"}` : "Groups cleared");
  }

  // -- device ----------------------------------------------------------------------

  const link = deviceGroupsLink();

  function send(): void {
    const c = appState.client;
    if (!c?.isConnected) {
      toast("No device connected", { error: true });
      return;
    }
    if (isPartialMap(o.map())) {
      // Groups made on a lamp's partial copy would replace the lamp's groups without the
      // LEDs that couldn't be loaded.
      toast(PARTIAL_MAP_GROUPS_TEXT, { error: true });
      return;
    }
    const norm = normalizeGroups({ ...doc, mapId: o.map().mapId });
    if (device && device.mapId !== norm.mapId) {
      toast("The device has a different map. Push this map first (the Push tile), then send its groups.", {
        error: true,
        ms: 6000,
      });
      return;
    }
    openSendSheet({
      deviceName: c.welcome?.deviceName || "the device",
      before: device?.groups?.groups ?? (device && device.groupsHash === 0 ? [] : null),
      deviceHasGroups: (device?.groupsHash ?? 0) !== 0,
      next: norm,
      send: async () => {
        if (sig(doc) !== savedSig) await save();
        const lines = await link.send(c, norm, ledCount());
        device = await link.read(c).catch(() => device);
        refreshBanner();
        return lines;
      },
    });
  }

  function refreshDevice(): void {
    const c = appState.client;
    sendBtn.style.display = "none";
    sendNote.style.display = "none";
    if (!c?.isConnected) {
      device = null;
      refreshBanner();
      return;
    }
    if (!link.supported(c)) {
      sendNote.style.display = "";
      sendNote.textContent = "This fixture's firmware can't store groups. Update it to use groups in effects.";
      o.onLayout();
      return;
    }
    sendBtn.style.display = "";
    void link
      .read(c)
      .then((d) => {
        device = d;
        refreshBanner();
      })
      .catch(() => {
        device = null;
        refreshBanner();
      });
    o.onLayout();
  }

  /** "Device has different groups": shown when the connected device holds this
   * map and its groups hash differs from the saved one here. */
  function refreshBanner(): void {
    banner.innerHTML = "";
    // Against what's saved on this phone (not unsaved edits in progress).
    const local = normalizeGroups({ ...saved, mapId: o.map().mapId });
    const localHash = local.groups.length ? groupsHash(local) : 0;
    const show = device !== null && device.mapId === local.mapId && device.groupsHash !== localHash;
    banner.style.display = show ? "" : "none";
    if (show && device) {
      const d = device;
      const n = d.groups?.groups.length;
      const text = document.createElement("p");
      text.className = "grp-banner-text";
      const strong = document.createElement("strong");
      strong.textContent = "Device has different groups";
      text.append(
        strong,
        n === undefined
          ? d.groupsHash === 0
            ? `The fixture has no groups; this map has ${local.groups.length}. Pick which to keep.`
            : `The fixture's groups don't match the ones saved here. Pick which to keep.`
          : `The fixture has ${n} group${n === 1 ? "" : "s"}; this map has ${local.groups.length}. Pick which to keep.`,
      );
      const btns = document.createElement("div");
      btns.className = "grp-banner-btns";
      btns.append(
        Button({
          label: "Use device's",
          icon: "download",
          variant: "quiet",
          onClick: () => {
            const c = appState.client;
            if (!c?.isConnected) return;
            void link
              .pull(c)
              .then(async (full) => {
                device = full;
                setDoc({ mapId: o.map().mapId, groups: (full.groups?.groups ?? []).map((g) => ({ ...g })) }, false);
                await save();
                refreshBanner();
              })
              .catch((e: unknown) =>
                toast(`Couldn't read the device's groups: ${e instanceof Error ? e.message : e}`, { error: true }),
              );
          },
        }),
        Button({ label: "Send mine", icon: "map-to-device", onClick: () => send() }),
      );
      banner.append(text, btns);
    }
    o.onLayout();
  }

  render();

  return {
    el,
    activate: () => {
      active = true;
      paintView();
      refreshDevice();
    },
    deactivate: () => {
      active = false;
      focus = null;
      selecting?.close();
      selecting = null;
      render();
    },
    newGroup: () => newGroup(),
    dirty: () => sig(doc) !== savedSig,
    dispose: () => {
      selecting?.close();
      selecting = null;
    },
  };
}
