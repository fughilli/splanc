import { tablerIcons } from "./tablerIcons";

/** Splanc icon names are stable across surfaces and independent of artwork filenames. */
const paths = {
  device: tablerIcons["server"],
  "map-to-device": tablerIcons["arrow-bar-to-down"],
  "effect-to-device": tablerIcons["arrow-bar-to-down"],
  "effect-from-device": tablerIcons["arrow-bar-up"],
  "show-mode": tablerIcons["adjustments-alt"],
  bridge: tablerIcons["router"],
  cue: tablerIcons["arrow-down-to-arc"],
  performance: tablerIcons["gauge"],
  link: tablerIcons["link"],
  share: tablerIcons["share"],
  "link-off": tablerIcons["unlink"],
  camera: tablerIcons["camera"],
  map: tablerIcons["chart-scatter-3d"],
  graph: tablerIcons["chart-dots-3"],
  tree: tablerIcons["git-fork"],
  cube: tablerIcons["box"],
  autoscale: tablerIcons["arrows-maximize"],
  center: tablerIcons["target"],
  reset: tablerIcons["rotate"],
  gamma: `<path d="M5 3v16h16"/><path d="M5 19c6 0 10-3 14-14"/>`,
  play: tablerIcons["player-play"],
  pause: tablerIcons["player-pause"],
  step: tablerIcons["player-skip-forward"],
  upload: tablerIcons["upload"],
  download: tablerIcons["download"],
  "file-import": tablerIcons["file-import"],
  "file-export": tablerIcons["file-export"],
  duplicate: tablerIcons["copy"],
  search: tablerIcons["search"],
  // Tabler Icons 3.55.0, sort-descending. See web/public/licenses/tabler-icons.txt.
  sort: `<path d="M4 6h9M4 12h7M4 18h7M15 15l3 3 3-3M18 6v12"/>`,
  tag: tablerIcons["tag"],
  trash: tablerIcons["trash"],
  edit: tablerIcons["pencil"],
  save: tablerIcons["device-floppy"],
  back: tablerIcons["chevron-left"],
  more: tablerIcons["dots-vertical"],
  menu: `<path d="M4 6h16M4 12h16M4 18h16"/>`,
  "sidebar-right": `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>`,
  tiles: `<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>`,
  list: `<path d="M9 6h11M9 12h11M9 18h11M5 6v.01M5 12v.01M5 18v.01"/>`,
  sidebar: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>`,
  settings: tablerIcons["settings"],
  plus: `<g style="stroke-width:var(--plus-stroke-width,2)">${tablerIcons["plus"]}</g>`,
  close: tablerIcons["x"],
  bluetooth: tablerIcons["bluetooth"],
  "ble-search": `<path d="M5 5 10 9 7.5 11 7.5 3 10 5 5 9"/><circle cx="15.5" cy="15.5" r="3.5"/><path d="M18 18l3.6 3.6"/>`,
  plug: tablerIcons["plug"],
  "plug-off": tablerIcons["plug-off"],
  sparkles: tablerIcons["sparkles"],
  ai: tablerIcons["wand"],
  blink: tablerIcons["brightness-up"],
  alert: tablerIcons["alert-triangle"],
  "thumbs-down": tablerIcons["thumb-down"],
  help: tablerIcons["help-circle"],
  docs: tablerIcons["book-2"],
  info: tablerIcons["info-circle"],
  "arrow-up": tablerIcons["arrow-up"],
  folder: tablerIcons["folder"],
  chevron: tablerIcons["chevron-right"],
  "chevron-down": `<path d="m6 9 6 6 6-6"/>`,
  move: tablerIcons["arrows-move"],
  grid: tablerIcons["grid-3x3"],
  triad: `<path d="M12 21V8"/><path d="M12 21 4 16.5"/><path d="M12 21 20 16.5"/><path d="M12 8l-1.6 1.8M12 8l1.6 1.8"/>`,
  "camera-path": tablerIcons["route-2"],
  "localize-room": tablerIcons["viewfinder"],
  midi: tablerIcons["dialpad"],
  chip: tablerIcons["cpu"],
  mic: tablerIcons["microphone"],
  volume: tablerIcons["volume"],
  "volume-off": tablerIcons["volume-off"],
  check: tablerIcons["check"],
  code: tablerIcons["code"],
  eye: tablerIcons["eye"],
  "eye-off": tablerIcons["eye-off"],
  wifi: tablerIcons["wifi"],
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
} as const;

export type IconName = keyof typeof paths;

export const iconNames = Object.keys(paths) as readonly IconName[];

const svgNamespace = "http://www.w3.org/2000/svg";
const viewBox = "0 0 24 24";
let installed = false;

/** Install the inline sprite once so every surface resolves the same artwork. */
export function installIconSprite(): void {
  if (installed) return;
  const sprite = document.createElementNS(svgNamespace, "svg");
  sprite.setAttribute("aria-hidden", "true");
  sprite.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  sprite.innerHTML = Object.entries(paths)
    .map(([name, inner]) =>
      `<symbol id="ic-${name}" viewBox="${viewBox}" fill="none" ` +
      `stroke="currentColor" stroke-width="2" stroke-linecap="round" ` +
      `stroke-linejoin="round">${inner}</symbol>`,
    )
    .join("");
  document.body.prepend(sprite);
  installed = true;
}

/** Build a decorative icon. Its enclosing control supplies the accessible name. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(svgNamespace, "use");
  use.setAttribute("href", `#ic-${name}`);
  svg.append(use);
  return svg;
}
