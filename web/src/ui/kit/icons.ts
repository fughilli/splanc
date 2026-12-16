/**
 * Inline SVG icon sprite (design doc §2.4). One line set, 1.5px stroke, 24px
 * grid. Injected once into <body>, then referenced via <svg><use href="#…">.
 * No icon-font dependency — keeps the static-bundle story.
 */

export type IconName =
  | "device"
  | "map-to-device"
  | "effect-to-device"
  | "effect-from-device"
  | "link"
  | "share"
  | "link-off"
  | "camera"
  | "map"
  | "graph"
  | "tree"
  | "cube"
  | "autoscale"
  | "center"
  | "reset"
  | "gamma"
  | "play"
  | "pause"
  | "upload"
  | "download"
  | "copy"
  | "search"
  | "sort"
  | "tag"
  | "trash"
  | "edit"
  | "save"
  | "back"
  | "menu"
  | "sidebar"
  | "more"
  | "settings"
  | "plus"
  | "close"
  | "bluetooth"
  | "ble-search"
  | "plug"
  | "plug-off"
  | "sparkles"
  | "alert"
  | "thumbs-down"
  | "help"
  | "info"
  | "arrow-up"
  | "folder"
  | "chevron-down"
  | "move"
  | "grid"
  | "triad"
  | "camera-path"
  | "midi"
  | "chip"
  | "mic"
  | "check"
  | "code"
  | "eye"
  | "eye-off"
  | "wifi"
  | "groups"
  | "tap"
  | "lasso"
  | "box-select"
  | "segment"
  | "range"
  | "invert"
  | "eraser";

// -- shared fragments for the device-transfer glyphs (24x24, top→bottom layout:
//    content (map / sparkle) over a device pentagon, joined by a "cut" arrow) --
/** Device pentagon (the transfer target — centre ≈ y17.8). */
const DEVICE_MAP = `<path d="M12 13 17 16.4 15 21.6 9 21.6 7 16.4Z"/>`;
/** Folded map at the top — tall enough to read clearly (centre ≈ y6). */
const MAP_TOP = `<path d="M6 3 10 2 14 3 18 2 18 9 14 10 10 9 6 10Z"/><path d="M10 2V9"/><path d="M14 3V10"/>`;
/** Four-point sparkle, compact, at the top. */
const SPARK_TOP = `<path d="M12 1.9 12.78 4.32 15.2 5.1 12.78 5.88 12 8.3 11.22 5.88 8.8 5.1 11.22 4.32Z"/>`;

// Transfer arrows run centre-to-centre — from the content's centre (≈y6) to the
// device's centre (≈y17.8) — so the arrow visually links the two pictograms.
const MAP_ARROW_DOWN = `M12 6V17.8M9.6 15.4 12 17.8 14.4 15.4`;
const MAP_ARROW_UP = `M12 17.8V6M9.6 8.4 12 6 14.4 8.4`;
// Draw the arrow twice: first a fat stroke in the surface colour (a "cut" halo
// that carves a gap where the shaft crosses the map/device outlines), then the
// arrow itself on top. `--icon-cut` lets each surface set the halo to its own
// background (defaults to --surface-2, the tile/sheet colour these sit on).
const cut = (d: string): string =>
  `<path style="stroke:var(--icon-cut,var(--surface-2));stroke-width:3.6;fill:none" d="${d}"/><path d="${d}"/>`;

// Each entry is the inner markup of a 24x24 <symbol> (currentColor stroke).
const PATHS: Record<IconName, string> = {
  // A "device" is a distinctive upward pentagon — the shared glyph for a player
  // everywhere in the app (tabs, status, transfer buttons).
  device: `<path d="M12 4.5 19.6 10 16.7 19 7.3 19 4.4 10Z"/>`,
  // Transfer glyphs: content (map / sparkle) over the device pentagon, with a
  // vertical arrow — pointing DOWN into the device (send) or UP out of it
  // (pull). One consistent design language for send/pull across maps + effects.
  "map-to-device": `${MAP_TOP}${DEVICE_MAP}${cut(MAP_ARROW_DOWN)}`,
  "effect-to-device": `${SPARK_TOP}${DEVICE_MAP}${cut(MAP_ARROW_DOWN)}`,
  "effect-from-device": `${SPARK_TOP}${DEVICE_MAP}${cut(MAP_ARROW_UP)}`,
  share: `<path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M6 11H5v9h14v-9h-1"/>`,
  link: `<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>`,
  "link-off": `<path d="M9 15l6-6"/><path d="M11 6l1-1a5 5 0 0 1 7 7l-1 1"/><path d="M13 18l-1 1a5 5 0 0 1-7-7l1-1"/><path d="M3 3l18 18"/>`,
  camera: `<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>`,
  map: `<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>`,
  graph: `<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M8 17l8-9M8 18h8"/>`,
  // Four diagonal arrows to the corners (fit / autoscale to bounds).
  autoscale: `<path d="M9 9 4 4M4 4h4M4 4v4M15 9 20 4M20 4h-4M20 4v4M9 15 4 20M4 20h4M4 20v-4M15 15 20 20M20 20h-4M20 20v-4"/>`,
  // Bullseye (center on origin): concentric rings + a filled centre dot.
  center: `<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/>`,
  // Counter-clockwise circular arrow (reset / revert).
  reset: `<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>`,
  // 3-tier binary tree (topology): root → 2 → 4, nodes as small filled dots.
  tree: `<path d="M12 4 6.5 12M12 4 17.5 12M6.5 12 4 20M6.5 12 9 20M17.5 12 15 20M17.5 12 20 20"/><g fill="currentColor" stroke="none"><circle cx="12" cy="4" r="1.3"/><circle cx="6.5" cy="12" r="1.3"/><circle cx="17.5" cy="12" r="1.3"/><circle cx="4" cy="20" r="1.3"/><circle cx="9" cy="20" r="1.3"/><circle cx="15" cy="20" r="1.3"/><circle cx="20" cy="20" r="1.3"/></g>`,
  // Gamma/exponential curve on axes (color-correction curve).
  gamma: `<path d="M5 3v16h16"/><path d="M5 19c6 0 10-3 14-14"/>`,
  play: `<path d="M8 5v14l11-7z"/>`,
  pause: `<rect x="7" y="5" width="3" height="14"/><rect x="14" y="5" width="3" height="14"/>`,
  upload: `<path d="M12 16V5"/><path d="M7 9l5-5 5 5"/><path d="M5 19h14"/>`,
  download: `<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 19h14"/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>`,
  search: `<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/>`,
  // Tabler Icons 3.55.0, sort-descending. See web/public/licenses/tabler-icons.txt.
  sort: `<g stroke-width="2"><path d="M4 6l9 0"/><path d="M4 12l7 0"/><path d="M4 18l7 0"/><path d="M15 15l3 3l3 -3"/><path d="M18 6l0 12"/></g>`,
  tag: `<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8.5" cy="8.5" r="1.2"/>`,
  trash: `<path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/>`,
  edit: `<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>`,
  // Floppy disk (save): notched body, bottom label, top shutter.
  save: `<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>`,
  back: `<path d="M15 5l-7 7 7 7"/>`,
  menu: `<path d="M4 6h16M4 12h16M4 18h16"/>`,
  sidebar: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>`,
  more: `<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>`,
  settings: `<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>`,
  plus: `<path d="M12 5v14M5 12h14" style="stroke-width:var(--plus-stroke-width,1.5)"/>`,
  close: `<path d="M6 6l12 12M18 6L6 18"/>`,
  bluetooth: `<path d="M7 8l10 8-5 4V4l5 4-10 8"/>`,
  // Power plug: two prongs up, the plug head, a cord down.
  plug: `<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>`,
  // Same plug with a slash through it — disconnect.
  "plug-off": `<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/><path d="M3 3l18 18"/>`,
  // Bluetooth rune (upper-left) under a magnifier — "discover over Bluetooth".
  "ble-search": `<path d="M5 5 10 9 7.5 11 7.5 3 10 5 5 9"/><circle cx="15.5" cy="15.5" r="3.5"/><path d="M18 18l3.6 3.6"/>`,
  sparkles: `<path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z"/><path d="M18 15l.8 2 2 .8-2 .8L18 21l-.8-2-2-.8 2-.8z"/>`,
  alert: `<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>`,
  "thumbs-down": `<path d="M7 4h9.5a2 2 0 0 1 2 1.7l1.2 7A2 2 0 0 1 17.7 15H14l.8 3.6a1.8 1.8 0 0 1-3.4 1.1L8 14V4z"/><path d="M4 4h3v10H4z"/>`,
  help: `<circle cx="12" cy="12" r="9"/><path d="M9.2 9.3a2.8 2.8 0 0 1 5.3 1.2c0 1.9-2.6 2.3-2.6 4"/><path d="M12 17.5h.01"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>`,
  "arrow-up": `<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>`,
  folder: `<path d="M3 7a2 2 0 0 1 2-2h3.5l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`,
  "chevron-down": `<path d="m6 9 6 6 6-6"/>`,
  // Four-way move arrows (relocate a pane between regions).
  // Isometric wireframe cube (the digital-twin mesh overlay).
  cube: `<path d="M12 2.8 20 7.4V16.6L12 21.2 4 16.6V7.4Z"/><path d="M4 7.4 12 12 20 7.4M12 12V21.2"/>`,
  move: `<path d="M12 3v18M3 12h18"/><path d="M12 3l-2.5 2.5M12 3l2.5 2.5"/><path d="M12 21l-2.5-2.5M12 21l2.5-2.5"/><path d="M3 12l2.5-2.5M3 12l2.5 2.5"/><path d="M21 12l-2.5-2.5M21 12l-2.5 2.5"/>`,
  // 3x3 reference grid (floor overlay toggle).
  grid: `<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16"/>`,
  // World triad: three axes radiating from a common origin (XYZ guidance).
  triad: `<path d="M12 21V8"/><path d="M12 21 4 16.5"/><path d="M12 21 20 16.5"/><path d="M12 8l-1.6 1.8M12 8l1.6 1.8"/>`,
  // Camera trajectory: an arced path between two marked viewpoints.
  "camera-path": `<path d="M4.5 18C8 7 16 7 19.5 18"/><circle cx="4.5" cy="18" r="1.6"/><circle cx="19.5" cy="18" r="1.6"/>`,
  // MIDI: a DIN-5 connector — outer ring with five pins in the standard arc.
  midi: `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="6.2" r="1"/><circle cx="6.7" cy="9.4" r="1"/><circle cx="17.3" cy="9.4" r="1"/><circle cx="8.4" cy="15.4" r="1"/><circle cx="15.6" cy="15.4" r="1"/>`,
  // Microcontroller: a chip die with pins on all four sides (flash/commission).
  chip: `<rect x="8" y="8" width="8" height="8" rx="1"/><path d="M10 8V5M14 8V5M10 19v-3M14 19v-3M8 10H5M8 14H5M19 10h-3M19 14h-3"/>`,
  // Microphone: a rounded capsule over a stand — the voice-input affordance.
  mic: `<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4M9 21h6"/>`,
  // Checkmark (download complete).
  check: `<path d="M5 12.5 10 17.5 19 7"/>`,
  // Angle brackets </> (load model).
  code: `<path d="M9 8 5 12 9 16"/><path d="M15 8 19 12 15 16"/>`,
  // Eye (show password): an almond outline around a round pupil.
  eye: `<path d="M2.5 12C4.8 7.6 8.1 5.5 12 5.5s7.2 2.1 9.5 6.5c-2.3 4.4-5.6 6.5-9.5 6.5S4.8 16.4 2.5 12Z"/><circle cx="12" cy="12" r="3"/>`,
  // Eye with a slash (hide password): the same eye, struck through.
  "eye-off": `<path d="M2.5 12C4.8 7.6 8.1 5.5 12 5.5s7.2 2.1 9.5 6.5c-2.3 4.4-5.6 6.5-9.5 6.5S4.8 16.4 2.5 12Z"/><circle cx="12" cy="12" r="3"/><path d="M4 4 20 20"/>`,
  // LED groups: three clusters of dots, one ringed (a named set of LEDs).
  groups: `<circle cx="7" cy="7" r="4.2"/><g fill="currentColor" stroke="none"><circle cx="5.6" cy="6" r="1.1"/><circle cx="8.4" cy="6" r="1.1"/><circle cx="7" cy="8.6" r="1.1"/><circle cx="16" cy="6" r="1.1"/><circle cx="18.6" cy="8" r="1.1"/><circle cx="6" cy="16.5" r="1.1"/><circle cx="8.6" cy="18.6" r="1.1"/><circle cx="16" cy="16" r="1.1"/><circle cx="18.6" cy="18.4" r="1.1"/><circle cx="15.4" cy="19" r="1.1"/></g>`,
  // Selection tools (LED groups editor).
  tap: `<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9.5a1.5 1.5 0 0 1 3 0V12"/><path d="M15 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.6a6 6 0 0 1-4.9-2.6L4 14.6a1.5 1.5 0 0 1 2.4-1.8L9 15.5"/>`,
  lasso: `<path d="M7.5 17.2C4.6 16 3 14 3 11.5 3 7.4 7 4 12 4s9 3.4 9 7.5-4 7.5-9 7.5c-1 0-1.9-.1-2.8-.4" stroke-dasharray="3 2.2"/><circle cx="7.6" cy="18.8" r="1.8"/><path d="M7.4 20.6C7 21.6 6 22 5 22"/>`,
  "box-select": `<rect x="4" y="4" width="16" height="16" rx="1.5" stroke-dasharray="3 2.4"/><g fill="currentColor" stroke="none"><circle cx="9.5" cy="10" r="1.3"/><circle cx="14.5" cy="10" r="1.3"/><circle cx="12" cy="14.5" r="1.3"/></g>`,
  segment: `<path d="M3 18c4-1 5-9 9-9s5 8 9 7"/><g fill="currentColor" stroke="none"><circle cx="7" cy="14.2" r="1.5"/><circle cx="12" cy="9" r="1.5"/><circle cx="17" cy="14.4" r="1.5"/></g>`,
  range: `<path d="M4 7v10M20 7v10"/><path d="M4 12h16"/><path d="M7.5 9.5 4.8 12l2.7 2.5M16.5 9.5l2.7 2.5-2.7 2.5"/>`,
  invert: `<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>`,
  eraser: `<path d="M8.5 20H20"/><path d="M4.6 14.6 13.8 5.4a2 2 0 0 1 2.8 0l3.4 3.4a2 2 0 0 1 0 2.8L11.4 20H8.6l-4-4a1 1 0 0 1 0-1.4z"/><path d="M9 10l5 5"/>`,
  wifi: `<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.4a9.5 9.5 0 0 1 13 0"/><path d="M8.6 15.7a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1"/>`,
};

let installed = false;

/** Install the SVG sprite once (idempotent). Called by the app shell on boot. */
export function installIconSprite(): void {
  if (installed) return;
  installed = true;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  let markup = "";
  for (const [name, inner] of Object.entries(PATHS)) {
    markup +=
      `<symbol id="ic-${name}" viewBox="0 0 24 24" fill="none" ` +
      `stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ` +
      `stroke-linejoin="round">${inner}</symbol>`;
  }
  svg.innerHTML = markup;
  document.body.prepend(svg);
}

/** Build an <svg> that references a sprite symbol. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#ic-${name}`);
  svg.appendChild(use);
  return svg;
}
