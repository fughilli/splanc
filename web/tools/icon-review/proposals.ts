import type { IconName } from "../../src/ui/kit/icons";

import type { candidateIcons } from "./candidateIcons";
import type { previousIcons } from "./previous";

export type OptionName = keyof typeof candidateIcons;
export type OriginalIconName = keyof typeof previousIcons;
type OriginalOverride = { icon: OriginalIconName; selector?: string; route?: RegExp; label?: string };
type Proposal = {
  id: string;
  title: string;
  scene: string;
  issue: string;
  icon: IconName;
  original: OriginalIconName;
  originalOverrides?: OriginalOverride[];
  options: [OptionName, OptionName, ...OptionName[]];
  reasoning: string;
};

/** The first option is the artwork used in the app. Historical overrides only affect Before. */
export const proposals: Proposal[] = [
  {
    id: "maps", title: "Fixture maps", scene: "maps",
    issue: "The folded sheet suggested streets and locations. This library stores the measured positions of LEDs on a fixture.",
    icon: "map", original: "map",
    options: ["chart-scatter-3d", "grid-dots", "scan", "vector"],
    reasoning: "Use the 3D scatter for the actual spatial data. Grid dots are cleaner at 16 px but imply regular spacing, and scan describes how a map is made. Carry the selected motif into the tab, placeholder, device map and editor picker.",
  },
  {
    id: "show", title: "Show Mode", scene: "effects-menu",
    issue: "The menu opens a performance workspace with two decks and a crossfader. The old transfer glyph was also used for Push.",
    icon: "show-mode", original: "effect-to-device",
    options: ["adjustments-alt", "arrows-cross", "adjustments-horizontal"],
    reasoning: "Use the vertical faders. Their square handles look like a mixing surface, and that silhouette differs from the arrow used to send something.",
  },
  {
    id: "bridge", title: "Live via bridge", scene: "effects-menu",
    issue: "A chain link reads as a URL or a pairing action. This entry opens live control of fixtures through a network appliance.",
    icon: "bridge", original: "link",
    originalOverrides: [
      { icon: "bluetooth", selector: ".bridge-setup-link" },
      { icon: "play", selector: "button", label: "Open the bridge" },
    ],
    options: ["router", "broadcast", "topology-star-2"],
    reasoning: "Use the router for entering live control or opening bridge setup. Broadcast emphasizes live output, and the hub diagram emphasizes one-to-many control. Keep the chain for pairing and Bluetooth for finding a nearby bridge.",
  },
  {
    id: "cue", title: "Cue a deck", scene: "show",
    issue: "Sending an effect to hardware and cueing a particular deck are different decisions. The original cue buttons had identical, unlabeled glyphs for A and B.",
    icon: "cue", original: "effect-to-device",
    options: ["arrow-down-to-arc", "playlist-add", "player-eject"],
    reasoning: "The down arrow into a cradle marks the shared Cue action. The library buttons use A and B labels to show which deck receives the effect.",
  },
  {
    id: "midi", title: "MIDI controllers and mapping", scene: "show",
    issue: "The custom DIN socket looks like a ring of dots, and most supported controllers use USB rather than a visible DIN port.",
    icon: "midi", original: "midi",
    options: ["dialpad", "piano", "adjustments-horizontal"],
    reasoning: "Use the pad grid with the MIDI label. It reads as a controller without promising a keyboard, and keeps the fader silhouette available for Show Mode.",
  },
  {
    id: "performance", title: "Performance and mesh", scene: "effects-menu",
    issue: "The connected-node glyph used to mean frame budget in the menu and a network of fixtures in device views.",
    icon: "performance", original: "graph",
    originalOverrides: [{ icon: "device", selector: ".screen--perf button" }],
    options: ["gauge", "chart-line", "activity"],
    reasoning: "Use the gauge for Performance. The dial suggests how much headroom is left in the frame budget. Keep connected nodes for the fixture mesh.",
  },
  {
    id: "docs", title: "Docs and Help", scene: "effects-menu",
    issue: "The question mark used to open contextual help in the kit and the documentation index from the menu.",
    icon: "docs", original: "help",
    options: ["book-2", "file-text", "lifebuoy"],
    reasoning: "Use a book for a reference library. Keep the question mark on the contextual help controls.",
  },
  {
    id: "import", title: "File import and export", scene: "maps-menu",
    issue: "Import opens a local file chooser. An upload arrow can imply sending the map to a server or fixture.",
    icon: "file-import", original: "upload",
    originalOverrides: [{ icon: "device", selector: "button", label: "Import device measurements" }],
    options: ["file-import", "folder-open", "file-download"],
    reasoning: "Use file-import for the picker. The paired export mark should be file-export. Keep download for saving a copy and upload for actual sends.",
  },
  {
    id: "duplicate", title: "Duplicate an effect or map", scene: "map-actions",
    issue: "Map duplication showed a folded map, and effect duplication showed sparkles. Both actions make a new copy of a library item.",
    icon: "duplicate", original: "sparkles",
    originalOverrides: [{ icon: "map", route: /^#\/maps(?:[/?]|$)/ }],
    options: ["copy", "files", "plus"],
    reasoning: "Use the overlapping pages for both libraries. That gives the same verb the same glyph and leaves the item icon for identification.",
  },
  {
    id: "share", title: "Share and copy link", scene: "diagnostics",
    issue: "Diagnostics and capture bundles showed an upload arrow for Share. The share sheet showed an arrow out of a box for the same action.",
    icon: "share", original: "share",
    originalOverrides: [{ icon: "upload", selector: ".diag-share, .capture-bundle-list button" }],
    options: ["share", "share-2", "external-link"],
    reasoning: "Use the three-node Share icon consistently for sharing. Keep the chain link for Copy link and the upload arrow for Send to server.",
  },
  {
    id: "localize", title: "Localize room", scene: "maps-menu",
    issue: "An axes glyph is useful for the World axes overlay. In the menu, the same shape launches a workflow that aligns multiple fixtures into a room.",
    icon: "localize-room", original: "triad",
    options: ["viewfinder", "focus-centered", "box-model-2"],
    reasoning: "Use the viewfinder for spatial alignment. Keep the 3-axis glyph on the overlay toggle, where it describes exactly what appears.",
  },
  {
    id: "blink", title: "Identify a fixture by blinking", scene: "blink",
    issue: "Sparkles used to mark Effects, AI and Blink during device discovery.",
    icon: "blink", original: "sparkles",
    options: ["brightness-up", "bolt", "bulb"],
    reasoning: "Use the flash of light for the identify action. Blink appears when a fixture has been picked in setup, and on each result in the native Bluetooth picker.",
  },
  {
    id: "ai", title: "Effects and AI", scene: "ai",
    issue: "Sparkles was shared by the Effects tab, generated content, AI setup and AI credits.",
    icon: "ai", original: "sparkles",
    options: ["wand", "sparkles-2", "robot"],
    reasoning: "Sparkles marks Effects. The wand marks AI creation, setup and credits. Keep explicit AI labels on account and model configuration.",
  },
  {
    id: "device", title: "Device and connection", scene: "device-tab",
    issue: "The bottom Device tab opens management for connected and saved fixtures. The fixture icon also marks controllers in Maps, mesh setup and bridge discovery.",
    icon: "device", original: "device",
    options: ["server", "fixture-controller", "lamp-2"],
    reasoning: "Use Rack hardware for fixture controllers. Its stacked housings and status lights read clearly at bottom-tab size. Tap Device to see the separate connection controls. The gauge marks performance calibration, and the file import icon marks measurement imports.",
  },
  {
    id: "geometry", title: "LED wiring topology", scene: "map-detail",
    issue: "A tree hierarchy can look like an organizational chart. This action exposes LED segments, branches, and associations.",
    icon: "tree", original: "tree",
    options: ["git-fork", "topology-bus", "sitemap"],
    reasoning: "Use the simple branch glyph for fixture wiring. Keep the network-of-nodes glyph for mesh topology between fixtures.",
  },
];

export const scenes = [
  { id: "effects-menu", title: "Effects menu", route: "/effects", demo: "device,fxstub", open: 'button[title="More"].k-iconbtn' },
  { id: "maps", title: "Maps library", route: "/maps", demo: "devmap-saved,fxstub" },
  { id: "maps-menu", title: "Maps menu", route: "/maps", demo: "devmap-saved,fxstub", open: 'button[title="More"].k-iconbtn' },
  { id: "map-actions", title: "Map item actions", route: "/maps", demo: "devmap-saved,fxstub", open: '.map-row button[title="More"]' },
  { id: "map-detail", title: "Map viewer", route: "/maps", demo: "devmap-saved,fxstub", open: ".map-row .map-info" },
  { id: "show", title: "Show Mode", route: "/show", demo: "device,fxstub" },
  { id: "bridge", title: "Bridge pairing", route: "/bridge", demo: "offline" },
  { id: "bridge-setup", title: "Bridge setup", route: "/bridge/setup", demo: "bridge-fresh,bluetooth" },
  { id: "effects", title: "Effects library", route: "/effects", demo: "device,fxstub" },
  { id: "editor", title: "Effect editor", route: "/effects/edit/builtin-rainbow-sweep", demo: "device,effect", open: 'button[data-pane="preview"]' },
  { id: "device-tab", title: "Device tab · bottom navigation", route: "/effects", demo: "device,bluetooth,discovered,fxstub" },
  { id: "device", title: "Device sheet", route: "/effects", demo: "device,bluetooth,discovered,fxstub", open: 'button[data-tab="device"]' },
  { id: "blink", title: "Fixture setup · Blink", route: "/effects", demo: "device,bluetooth", script: "blink-preview.ts" },
  { id: "connect", title: "Connect picker", route: "/onboard", demo: "bluetooth", open: ".connect-primary" },
  { id: "mesh", title: "Mesh map", route: "/mesh/topology", demo: "device,meshtopo" },
  { id: "midi", title: "MIDI settings", route: "/settings/midi", demo: "offline" },
  { id: "ai", title: "AI settings", route: "/settings/ai", demo: "offline" },
  { id: "performance", title: "Performance", route: "/perf", demo: "offline" },
  { id: "capture", title: "Capture", route: "/capture?calibrate=__demo__", demo: "device,camera,imu" },
  { id: "docs", title: "Documentation", route: "/about?tab=docs", demo: "offline" },
  { id: "diagnostics", title: "Diagnostics actions", route: "/settings", demo: "offline", open: [".settings-tab:last-child", ".diag-prepare"] },
];
