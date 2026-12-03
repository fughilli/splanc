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
  check: tablerIcons["check"],
  code: tablerIcons["code"],
  eye: tablerIcons["eye"],
  "eye-off": tablerIcons["eye-off"],
  wifi: tablerIcons["wifi"],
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
