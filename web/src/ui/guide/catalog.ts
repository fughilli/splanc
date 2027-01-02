/**
 * User-guide catalog (FUG-103) — the SINGLE SOURCE OF TRUTH for both the
 * in-app interactive tutorial and the generated static documentation site.
 *
 * Each {@link GuideTopic} describes one user-facing surface of the app: where
 * it lives (route + tab), a one-line summary, the prose/bullets that document
 * it, and — optionally — the ordered coach-mark {@link GuideStep}s the in-app
 * tour spotlights. Two consumers read this list and NOTHING ELSE:
 *
 *   1. `ui/guide/tour.ts`      — drives the interactive walkthrough overlay.
 *   2. `tests/tools/genUserGuide.ts` — emits `docs/user-guide.md` + the static
 *      `docs/user-guide/` site, gated fresh by CI (mirrors FUG-95's perf doc).
 *
 * So a new feature is documented in BOTH places by editing this one file — the
 * tutorial and the website can't drift from each other. This module is
 * deliberately DOM-free and side-effect-free (it only `import type`s the kit
 * `IconName`, which erases at compile) so the Node doc generator can import it
 * under the plain CJS test build with no browser globals.
 */

import type { IconName } from "../kit/icons";

/** Which tab / area of the app a topic belongs to. Drives grouping in both the
 * docs table-of-contents and the tour's section ordering. */
export type GuideTab = "start" | "maps" | "effects" | "device" | "settings";

/** One coach-mark in the interactive tour. */
export interface GuideStep {
  /** Optional workspace route; defaults to the topic's tour route. */
  route?: string;
  /** Editor pane to reveal before locating the spotlight target. */
  pane?: string;
  /** CSS selector for the element to spotlight on the *currently mounted*
   * screen. Omit for a centered modal step (intro / prose-only). Selectors must
   * point at stable, always-present chrome (e.g. `.tab[data-tab="maps"]`, the
   * `.tab-add`) — a missing target degrades gracefully to a centered step. */
  target?: string;
  title: string;
  body: string;
  /** Preferred bubble side relative to the target; the overlay flips it if it
   * would overflow the viewport. Ignored for centered (targetless) steps. */
  placement?: "top" | "bottom" | "left" | "right";
}

/** A block of documentation prose within a topic. */
export interface GuideSection {
  /** Optional sub-heading (rendered `###` in markdown / `<h3>` on the site). */
  heading?: string;
  /** Paragraphs of prose (each an independent `<p>`). */
  body?: string[];
  /** A bullet list rendered after the prose. */
  bullets?: string[];
}

/** One documented feature area. */
export interface GuideTopic {
  /** Explicit interactive workspace route, independent of the docs link. */
  tourRoute?: string;
  /** Stable slug — the markdown anchor, the site page id, and the tour key. */
  id: string;
  title: string;
  icon: IconName;
  tab: GuideTab;
  /** The hash route this topic lives at, so the docs can deep-link "open in the
   * app" and the tour can navigate to the screen before spotlighting it. */
  route: string;
  /** One sentence, shown in the docs index and the tour's section header. */
  summary: string;
  /** The documentation body. */
  sections: GuideSection[];
  /** Optional interactive coach-mark steps. Topics with no steps are
   * documentation-only (they appear on the site but the tour skips them). */
  steps?: GuideStep[];
  /** Optional hash route (e.g. `"#/maps"`) to capture a REAL app screenshot for
   * this topic. The Playwright capturer (`docs/capture_user_guide.py`) writes
   * `docs/user-guide/img/<id>.png`, which the site and the Markdown guide embed in
   * place of the schematic figure. Only set it for screens that render standalone
   * headless (no live device / camera / specific record id). */
  screenshot?: string;
  /** Optional selector or click sequence for screens reached by interaction. */
  screenshotClick?: string | string[];
  /** Optional extra settle time (ms) before the shot, for screens with a heavier
   * mount (3D solve, editor compile). */
  screenshotWaitMs?: number;
  /** Optional demo/capture scenario (see src/demo/init.ts) to activate via
   * `?demo=` before the shot — mocks hardware so panes that need a device /
   * camera / Bluetooth render: "device", "camera", "bluetooth". */
  screenshotDemo?: string;
  /** Optional extra shots for a multi-state flow (e.g. the effect editor's
   * tabs). Each captures `<id>-<gallery.id>.png` by driving the same
   * route/`screenshotDemo` through its `clicks` sequence. A topic with a gallery
   * becomes a "flow" — it gets its own dedicated sub-page in the docs (with the
   * hero + every gallery shot, each captioned), linked from the top-level. */
  gallery?: GalleryShot[];
}

/** One captioned shot in a flow topic's dedicated sub-page. */
export interface GalleryShot {
  /** Suffix for the file/anchor: `docs/user-guide/img/<topic>-<id>.png`. */
  id: string;
  /** One-line caption shown under the shot on the sub-page. */
  caption: string;
  /** Playwright locator sequence to drive the app to this state (clicked in
   * order after loading the topic's `screenshot` route + `screenshotDemo`). */
  clicks?: string[];
  /** Extra settle time (ms) after the clicks. */
  waitMs?: number;
}

/** Human labels for each tab/area, used as section headers in both outputs. */
export const GUIDE_TAB_LABELS: Record<GuideTab, string> = {
  start: "Getting started",
  maps: "Maps",
  effects: "Effects",
  device: "Devices",
  settings: "Settings & help",
};

/** Tab order for grouping topics in the docs table-of-contents and the tour. */
export const GUIDE_TAB_ORDER: GuideTab[] = ["start", "maps", "effects", "device", "settings"];

/**
 * The catalog. Ordered as a first-time user meets the app: welcome → connect a
 * device → map a fixture → drive it with effects → tune devices → settings.
 */
export const GUIDE_TOPICS: GuideTopic[] = [
  {
    id: "welcome",
    title: "Welcome to Splanc",
    icon: "sparkles",
    tab: "start",
    route: "/onboard",
    summary: "Map, control, and animate addressable LED fixtures from your phone.",
    screenshot: "#/onboard",
    sections: [
      {
        body: [
          "Splanc turns a phone into the control surface for addressable LED art. " +
            "You point the camera at a running fixture, the app watches the LEDs blink " +
            "out their addresses, and it reconstructs where every LED sits in 3D space. " +
            "That map then drives real-time effects on the fixture — authored on the " +
            "phone and played back by the on-device firmware.",
          "Everything lives on the device in front of you: maps and effects are stored " +
            "locally in the browser, and the app works fully offline once loaded. It is " +
            "an installable PWA, so you can add it to your home screen and launch it like " +
            "a native app.",
        ],
      },
      {
        heading: "The three tabs",
        body: ["Use the bottom dock on phones and the sidebar on wider screens."],
        bullets: [
          "**Maps** — your library of captured fixtures and the 3D mapping workspace.",
          "**Effects** — the effect library and the in-app shader editor.",
          "**Devices** — connect to, name, flash, and tune the physical controllers.",
        ],
      },
    ],
    steps: [
      {
        title: "Welcome to Splanc",
        body:
          "This quick tour points out the main surfaces of the app. You can leave " +
          "any time with Skip — it won't ask again — and restart it later from " +
          "Settings ▸ Help & tutorial.",
      },
      {
        target: ".tab-bar, .desktop-nav-primary",
        title: "The three tabs",
        body:
          "Effects is where you author animations, Maps is your fixture library, and Devices " +
          "connects to the hardware. The + button works on the current tab.",
      },
    ],
  },
  {
    id: "connect-device",
    title: "Connecting a device",
    icon: "link",
    tab: "device",
    route: "/onboard",
    summary: "Link a controller over Bluetooth or by address — or start offline.",
    screenshot: "#/onboard",
    screenshotDemo: "bluetooth",
    sections: [
      {
        body: [
          "A Splanc device is an ESP32 controller running the player firmware. The app " +
            "talks to it over a secure WebSocket on your local network; to get there it " +
            "first has to learn the device's Wi-Fi and address.",
        ],
      },
      {
        heading: "Ways to add a device",
        bullets: [
          "**Bluetooth** — the app scans over Web Bluetooth and provisions the board " +
            "onto a Wi-Fi network you pick (Improv). Shown where the browser supports it.",
          "**Manual address** — type a device's LAN address directly if you already " +
            "know it.",
          "**Flash a blank board** — commission a brand-new board over USB (see " +
            "Flashing firmware), then provision it.",
          "**Skip / go offline** — explore maps and effects with no hardware; connect " +
            "later from the Devices tab.",
        ],
      },
      {
        body: [
          "Select the header dot or sidebar status to see the connection state, connect a fixture, or flash a new device.",
        ],
      },
      {
        heading: "The device's security certificate",
        bullets: [
          "Each device creates its **own** security certificate the first time it starts " +
            "(it takes well under a second), and keeps it for life. Your browser asks you " +
            "to trust it once per device.",
          "The app remembers each device's certificate. If a device you know shows up " +
            "with a **different** one, the device sheet warns you: that is expected only " +
            "after a factory reset (its flash erased). Tap **I reset it — trust the new " +
            "certificate** if you did; otherwise disconnect.",
          "Devices updated from older firmware get their own certificate on the first " +
            "start after the update; the app switches to it without a warning.",
        ],
      },
      {
        heading: "If the browser asks about your local network",
        body: [
          "Chrome, and browsers based on it, ask before a website may reach devices on your " +
            "local network. Choose **Allow**: without it the app can't connect to your " +
            "fixtures over Wi-Fi. If you blocked it earlier, the device sheet says so: open " +
            "the browser's settings for this site (the icon next to the address) and allow " +
            "local network access. Bluetooth works without it.",
        ],
      },
    ],
    steps: [
      {
        title: "Connect a device",
        body:
          "Adding a controller is the first step to lighting real hardware. Bluetooth " +
          "provisioning is the easiest path — the app walks you through picking a Wi-Fi " +
          "network. No hardware yet? Skip and explore offline.",
      },
      {
        target: ".tab[data-tab='device'], .desktop-rail a[href='#/devices']",
        placement: "top",
        title: "The Devices tab",
        body:
          "Tap + to add a controller, or use the list to connect to and manage the ones " +
          "you already know.",
      },
    ],
  },
  {
    id: "maps-library",
    title: "The maps library",
    icon: "map",
    tab: "maps",
    route: "/maps",
    summary: "Browse, search, organize, import, and export your captured fixtures.",
    screenshot: "#/maps",
    sections: [
      {
        body: [
          "The Maps tab is your library of captured fixtures. Each row is one map — a " +
            "solved 3D reconstruction of a fixture's LEDs. Search by name, filter by tag, " +
            "and group maps into folders for larger installations.",
        ],
      },
      {
        heading: "Managing the library",
        bullets: [
          "Tap a map for its summary, then choose **Open map details** for the 3D solve and topology tools.",
          "**New map** starts a fresh camera capture. Use the bottom **+** button on phones or **New map** in the details column.",
          "Rename, duplicate, and delete from the header. Tap **Folder** or **Tags** to organize the map.",
          "The app menu on phones and the details column on wider screens **import and export** the whole library as a bundle, so " +
            "you can move maps between phones or back them up.",
        ],
      },
      {
        heading: "The map on your connected device",
        body: [
          "While a device is connected, a card in Maps shows the map stored " +
            "**on the device**: its LED count, how many LEDs were mapped versus interpolated, " +
            "and when it was mapped (when the device knows). A fresh install, or a second phone, " +
            "starts with an empty library, but the fixture still has its map. Use this card to " +
            "copy it here.",
        ],
        bullets: [
          "**Saved in library**: the library already has this map (it was captured or saved " +
            "here). **Open** goes to it.",
          "**Not in library**: **Save to library** copies the map into the library and " +
            "opens it. **Preview** loads it without saving, so you can look at it in 3D or " +
            "export it first.",
          "**Calibrate IMU** appears when the device's motion sensor is running. It copies the " +
            "map first if needed, then opens the calibration. It's also in the device's detail " +
            "sheet. Tap the fixture in **Devices**, then choose **Open device details**.",
          "**No map on this device yet**: map the fixture with **+**, or open a map and **Push** it.",
          "Large maps show a short summary first. The whole map is only downloaded when you " +
            "save or preview it.",
          "Through **Live via bridge**, a fixture's stored map can't be copied yet. Connect to " +
            "the fixture directly to copy it.",
        ],
      },
    ],
    steps: [
      {
        title: "Your fixture library",
        body:
          "Every fixture you map lands here. It's searchable, taggable, and foldered, " +
          "and the whole library imports/exports as a bundle for backup or transfer.",
      },
      {
        target: ".tab-add, .desktop-add",
        placement: "left",
        title: "Map a new fixture",
        body: "The + button starts a camera capture — the subject of the next section.",
      },
    ],
  },
  {
    id: "calibrate-imu",
    title: "Calibrating a fixture's motion sensor",
    icon: "camera",
    tab: "maps",
    route: "/maps",
    summary: "Tell a fixture with an IMU which way its LED map is up, so tilt effects follow it.",
    screenshot: "#/capture?calibrate=__demo__",
    screenshotDemo: "device,camera,imu",
    sections: [
      {
        body: [
          "A fixture with a motion sensor (an MPU-6050 on its I2C pins) learns its tilt " +
            "automatically when you map it. To also fix its heading, open the map and tap " +
            "**Calibrate**. The LEDs play the mapping code and the camera locks onto the known " +
            "map. There are no buttons to press. Each time the map registers and the fixture " +
            "and phone hold still, a pose is taken, and the screen asks for the next one: " +
            "first the normal position, then tilted about 45° to one side, then about 45° " +
            "toward or away from you. A pose too close to an earlier one is refused, and the " +
            "screen says how far to tilt. After the third pose the fit is solved and written " +
            "to the fixture, then read back to confirm it. If the fixture disconnects first, " +
            "the phone keeps the calibration and sends it on the next connection.",
          "The panel also holds the capture settings — diffuse on/off, the LED stride, " +
            "manual camera exposure and LED brightness — so you can make the LEDs readable " +
            "in your lighting. If the map has no saved capture settings (it was mapped " +
            "before they were recorded, or pulled from a device) the panel says what it is " +
            "using instead; what works is saved with the calibration for next time.",
        ],
      },
    ],
  },
  {
    id: "capture",
    title: "Mapping a fixture with the camera",
    icon: "camera",
    tab: "maps",
    route: "/capture",
    summary: "Point the camera at a running fixture to reconstruct its LEDs in 3D.",
    screenshot: "#/capture",
    screenshotDemo: "device,camera",
    sections: [
      {
        body: [
          "Capture is where a physical fixture becomes a map. The connected device runs " +
            "a special addressing pattern — each LED blinks out its own index in a " +
            "gray-coded sequence — and the phone camera decodes those blinks frame by " +
            "frame, building up a per-LED position estimate as you move the phone around " +
            "the fixture.",
        ],
      },
      {
        heading: "How a capture goes",
        bullets: [
          "Grant camera access and frame the fixture so its LEDs fill a good part of view.",
          "Move slowly around the fixture — parallax from multiple angles is what lets " +
            "the solver triangulate depth.",
          "The live overlay shows detected LEDs and decode progress; keep going until " +
            "coverage looks complete.",
          "**Advanced ▸ Manual override** exposes a manual exposure slider for tricky " +
            "lighting (its ceiling is set in Settings ▸ Behavior).",
          "Stop when done — the app runs a final solve and drops you into the new map's " +
            "workspace.",
        ],
      },
      {
        body: [
          "The heavy solve can run on-device (WASM) or on a host server; the app picks " +
            "the better placement automatically.",
          "The final solve starts both from scratch and from the best live-preview solve, " +
            "and keeps whichever comes out better. If it still comes back degenerate (no " +
            "LEDs in front of the camera, a collapsed size, far fewer LEDs than the " +
            "preview had) while the preview looked right, the app keeps the preview's map " +
            "instead and says so in a warning on the map. With debug mode on, such runs " +
            "also save a reproduction bundle (see **Debug mode & capture bundles**).",
        ],
      },
    ],
  },
  {
    id: "map-workspace",
    title: "The mapping workspace",
    icon: "tree",
    tab: "maps",
    route: "/maps",
    summary: "Inspect the 3D solve, clean up topology, and push maps to a device.",
    screenshot: "#/maps",
    screenshotClick: [".map-row", ".k-sheet >> text=Open map details"],
    screenshotWaitMs: 2000,
    sections: [
      {
        body: [
          "Opening a map lands you in its workspace — an orbitable 3D view of the solved " +
            "LEDs plus the tools to refine and use the map.",
        ],
      },
      {
        heading: "What you can do here",
        bullets: [
          "**Inspect the solve** in 3D: orbit, zoom, and auto-scale/recenter the view.",
          "**Edit topology** — the skeleton graph that says which LEDs are neighbors. A " +
            "single Cleanup knob handles most fixtures; a Fine-tune disclosure exposes " +
            "the full extraction options.",
          "**Push to a device** so the fixture gets this map and its topology. To copy a " +
            "device's map into your library, use **Save to library** on its card in Maps.",
          "**Digital twin** imports an OBJ or STL mesh of the fixture so you can align it " +
            "with the LEDs as a gray overlay. It never moves the LEDs.",
          "**Add scan** re-scans part of the fixture and merges the new scan into the map, to " +
            "fill gaps or improve weak LEDs. If the map kept its raw capture data, weak LEDs are " +
            "re-solved from both captures. A map without that data (copied from a device, " +
            "imported, or captured before it was kept) still works: the new scan is aligned to " +
            "the stored positions and averaged with them.",
          "When the connected device's motion sensor is running, **Calibrate** aligns it to " +
            "this map. Use **Recalibrate** to repeat the process. A map copied from the device works too.",
          "**Jump to Effects** to start animating this fixture.",
          "**Export** the LED map for other show software — a CSV for TouchDesigner or a " +
            "Chromatik (LX Studio) fixture file. See below.",
          "**Edit metadata** — name, tags, and folder.",
        ],
      },
      {
        heading: "Exporting a map to other software",
        body: [
          "**Export** opens a sheet with two formats. Both have one entry per LED in output " +
            "order, so entry N is the LED at output index N. The file is named after the map " +
            "plus today's date. On iPhone and iPad it opens the share sheet; choose **Save to Files**.",
        ],
        bullets: [
          "**CSV (TouchDesigner, spreadsheets)** — columns " +
            "`index,P(0),P(1),P(2),mapped,confidence,channel,channel_index,segment,arclength," +
            "segment_arclength,groups`. " +
            "Positions are in **metres**. `groups` lists the LED's most specific LED groups, " +
            "separated by `;` (empty when it is in none). " +
            "In TouchDesigner, point a Table DAT's File at the CSV and wire it into a DAT to SOP's " +
            "Points DAT. You get one point per LED, numbered by `index`, and the other columns " +
            "become point attributes.",
          "**Chromatik fixture (.lxf)** — copy it into the Fixtures folder under your Chromatik " +
            "home directory and add it from the Fixture Chooser. Its points follow output order " +
            "(one component per channel). A **Scale** parameter sets units per metre: the default " +
            "100 means centimetres; set 1 for metres or 39.37 for inches.",
          "**Unmapped LEDs** still get an entry so the indices line up. They have `mapped = 0`, " +
            "and their position is interpolated between their mapped neighbours (clamped at the " +
            "ends), the same place the device renders them.",
          "**Channels** — maps don't store a channel layout. If a connected device's per-channel " +
            "LED counts add up to this map's LED count, the export uses them. Otherwise every LED " +
            "is on channel 0.",
          "**Arclength** — `arclength` is the LED's distance along the strip in metres, counted " +
            "from the first LED of its channel, so it ends near the strip's length. `segment` is " +
            "the topology segment (-1 if none) and `segment_arclength` is the LED's distance along " +
            "that segment. On a coil or tube the topology is the centreline, so " +
            "`segment_arclength` can be much shorter than the strip.",
          "**Axes** — Splanc maps are +Y up, right-handed, which matches TouchDesigner and " +
            "Chromatik, so nothing needs converting. For Z-up tools such as Blender, pick " +
            "**Z up** before exporting the CSV.",
        ],
      },
      {
        body: [
          "The 3D view honors the render knobs in Settings ▸ Appearance (LED size, glow, " +
            "background, ground grid, and axes triad).",
        ],
      },
    ],
  },
  {
    id: "led-groups",
    title: "LED groups",
    icon: "groups",
    tab: "maps",
    route: "/maps",
    summary: "Name parts of a fixture (tips, faces, rings) so effects can light them on their own.",
    sections: [
      {
        body: [
          "A group is a named set of LEDs on one map, such as `tips` or `core.face1`. Groups nest: " +
            "`tips.tip3` is inside `tips`, and a parent includes every LED of its subgroups. Effects " +
            "ask about them with `in_group(\"tips\")`, `group_index(\"tips\")`, `group_count(\"tips\")` " +
            "and `group_t(\"tips.tip3\")`.",
          "Open a map and tap **Groups**. While the panel is open, the 3D view colours each LED by " +
            "its deepest group; LEDs in no group are grey.",
        ],
      },
      {
        heading: "Making a group",
        bullets: [
          "**New group** opens selection mode: the 3D view fills the screen. Pick LEDs with " +
            "**Tap**, **Lasso**, **Box**, **Segment** (a whole topology segment) or **Range** (LED " +
            "numbers in wiring order). Choose **Add** or **Remove**, and use **Invert** or **Clear** " +
            "as needed. Two fingers (or the right mouse button) turn the view.",
          "**Nearest side only** (on by default) keeps a lasso or box to the LEDs facing you, so " +
            "selecting one face of a shell doesn't take the face behind it.",
          "**Next** asks for the name, where it goes (top level or inside another group) and a " +
            "colour. Names become lowercase with underscores: \"Tip 3\" is saved as `tip_3`.",
          "On a computer: T tap, L lasso, B box, I invert, Esc cancel, Enter next.",
        ],
      },
      {
        heading: "Changing groups",
        bullets: [
          "Tap a group to light just its LEDs. Tap its colour dot to recolour it.",
          "**⋯** has Edit LEDs, Rename, Add child, Move under…, Colour and Delete. Renaming or " +
            "moving a group takes its subgroups with it.",
          "A group's row shows how many separate runs of LEDs it has. Fewer, longer runs keep " +
            "effects small on the device.",
          "**Save** keeps the groups with the map on this phone. **Send to device** stores them on " +
            "the fixture; an effect that uses groups switches to the new ones right away, without " +
            "restarting.",
          "If the fixture holds different groups for this map, the panel asks which to keep: " +
            "**Use device's** or **Send mine**.",
        ],
      },
      {
        heading: "Re-mapping",
        body: [
          "A new capture replaces the fixture's map, and the fixture drops its groups. When the " +
            "new map has the same number of LEDs, the app sends the groups again by itself. " +
            "Otherwise it keeps them on the new map and asks you to check them in the Groups editor.",
          "An effect that uses a group a fixture doesn't have still runs there: the group is " +
            "treated as empty, and the app warns which fixtures lack it.",
        ],
      },
    ],
  },
  {
    id: "effects-library",
    title: "The effects library",
    icon: "sparkles",
    tab: "effects",
    route: "/effects",
    summary: "Browse, create, tag, and test the shader effects that drive your LEDs.",
    screenshot: "#/effects",
    sections: [
      {
        body: [
          "The Effects tab is the app's home: a card on top says which fixture is " +
            "connected and what it's playing, then the library: Starters, Examples and " +
            "your own effects. Tap one to play it on your fixture and adjust its sliders " +
            "and colours. In the effect details, tap **Open** for a built-in effect or **Edit** " +
            "for your own effect. The + button creates a new effect.",
        ],
      },
      {
        heading: "In the library",
        bullets: [
          "**Search and tag** effects, and group them into folders.",
          "**List or tiles**: the button beside the sort menu switches between rows with names and a " +
            "grid of previews only. Pinch the grid to fit more or fewer across. Maps has the same button, and " +
            "each remembers its own view.",
          "**More room**: on wider screens, the button at the top of the panel on the right (or a swipe " +
            "to the right on it) shrinks the panel to its icons. It widens again while an effect or a map tool is open.",
          "**Animated previews** can be enabled in Settings ▸ Appearance ▸ Experimental " +
            "(off by default — they're heavy on mobile).",
          "**AI key** — a discoverable affordance to bring your own API key for the " +
            "editor's AI assistant (optional; see the effect editor).",
        ],
      },
    ],
    steps: [
      {
        title: "The effects library",
        body:
          "Animations live here, starters first. Tap one to play it on your fixture and " +
          "adjust it. Open the editor from the effect details. The + button starts a new one.",
      },
      {
        target: ".tab-add, .desktop-add",
        placement: "left",
        title: "Create an effect",
        body: "Starts a new effect from a template and opens it in the editor.",
      },
    ],
  },
  {
    id: "effect-editor",
    tourRoute: "/effects/edit/tutorial-maxa-acid",
    title: "The effect editor",
    icon: "edit",
    tab: "effects",
    route: "/effects",
    summary: "Write, preview, and push shader effects with the exact on-device VM.",
    // A tap on a library row now plays + tunes (the tune sheet); open the
    // editor directly.
    screenshot: "#/effects/edit/builtin-rainbow-sweep",
    screenshotWaitMs: 2800,
    steps: [
      {
        pane: "preview", target: ".fxedit-canvas", title: "Author effects on Resting Deer",
        body: "This is the real editor, running the captured Acid Mode scene on the Resting Deer. Yellow bands move through space; pink floods follow the connected edges. No hardware or AI key is needed.",
      },
      {
        pane: "code", target: ".fxedit-code", title: "Two ways to move light",
        body: "In shade(), dot(led.pos, dir) places bands in 3D space. In update(), flood_from(curNode) sets a graph source; led.dist carries its distance along the edges. Edit this tutorial copy to try your own combination. Edits autosave.",
      },
      {
        pane: "uniforms", target: ".uniform-panel", title: "Tune the live scene",
        body: "These are the captured control positions, including the yellow and pink colors. Change speed, scale or sharpness for the spatial bands, or floodSpeed and floodTail for the topology pulse. The preview and device use the same values.",
      },
      {
        pane: "chat", target: ".fxedit-chatbody", title: "Write it—or ask for a change",
        body: "The AI assistant can draft changes to this same shader when you bring an API key. You can also author directly in Code; compilation and preview work without AI.",
      },
      {
        pane: "diagnostics", target: ".fxedit-diagbody", title: "Take the effect to your fixture",
        body: "With a controller connected, Send uploads the compiled effect and its live uniforms. The preview runs the same firmware VM. Your tutorial copy stays in Effects, and the original Resting Deer demo is available to duplicate again.",
      },
    ],
    gallery: [
      {
        id: "disassembly",
        caption:
          "Disassembly — the compiled `.fxb` bytecode as a readable op listing, straight from " +
          "the Rust disassembler the device uses.",
        clicks: [".fxlayout-tablist >> text=Disassembly"],
        waitMs: 1200,
      },
      {
        id: "device",
        caption:
          "Device — with a controller connected, push the compiled effect and drive its live " +
          "uniforms straight onto the fixture.",
        clicks: [".fxlayout-tablist >> text=Device"],
        waitMs: 1000,
      },
    ],
    sections: [
      {
        body: [
          "The editor is a full-screen workspace for one effect. You write the effect's " +
            "source, and the app compiles it off-thread and previews it live over a map " +
            "using the EXACT same virtual machine the firmware runs — so what you see is " +
            "what the fixture will do. Edits autosave back to the library.",
        ],
      },
      {
        heading: "Editor features",
        bullets: [
          "**Live preview** on a real map with the firmware VM, plus a preview grid.",
          "**Uniforms pane** — expose tunable parameters (speed, color, …) and bind them " +
            "to MIDI controls or the on-screen sliders.",
          "**Compile feedback** — errors surface inline as you type.",
          "**Push to device** — when a controller is connected, send the compiled `.fxb` " +
            "and live uniform values so the fixture updates as you edit.",
          "**Keypoints** — save the live uniform values as a named look stored on the " +
            "controller, tap a pad to morph back to it, or slide the morph fader between " +
            "two looks. The same keypoints appear in Show Mode and to AI agents.",
          "**AI assistant** (optional, bring-your-own-key) — describe a change in words " +
            "and have it drafted for you. With a controller connected it can also measure " +
            "the effect's real frame time on the fixture, not just estimate it.",
        ],
      },
    ],
  },
  {
    id: "show-mode",
    title: "Show Mode & the mixing deck",
    icon: "show-mode",
    tab: "effects",
    route: "/show",
    summary: "Cue effects onto two decks, crossfade live, and browse with a MIDI encoder.",
    // With no fixture connected it runs on the sample ones, so both decks preview.
    screenshot: "#/show",
    screenshotClick: [
      '.show-row:has-text("Texture map") .show-cue-b',
      '.show-row:has-text("Rainbow sweep") .show-cue-a',
      '.k-confirm button:has-text("Cue to A")', // the crossfader is on Deck A
      ".show-xfader-grab",
      '.show-fixture:has-text("Tree of Light")', // two in the show, and back to the top
    ],
    screenshotWaitMs: 1200,
    sections: [
      {
        body: [
          "Open **Show mode** from the sidebar or from the Effects menu on phones. Cue an effect onto Deck A " +
            "or Deck B and crossfade between them on the device, which runs both at once and " +
            "blends their output per LED. Each deck carries its effect's keypoint pads and " +
            "morph fader.",
          "**Adjust** on a deck opens the sliders and colors of the effect on it, and its keypoints, in a " +
            "panel that scrolls, so the effect list stays in view. It opens for both decks together. Both decks can be " +
            "adjusted at any time: the one you are about to fade to changes in its preview, and on the lights " +
            "only as far as the crossfader shows it.",
          "The row at the top lists the lamps in the connected fixture's mesh. Tap one to add it " +
            "to the show or take it out; the connected fixture is always in, because it passes changes on. " +
            "A lamp you add gets both decks right away, and one you take out keeps its last look. " +
            "You can pick up to 8 others, or all of them. Leaving Show mode goes back to the Mesh section's " +
            "**Control the whole mesh** setting.",
          "Each deck previews its effect on every fixture in the show, on that fixture's own map (a sample " +
            "shape when it has none saved). The tiles in the top row show the result of the crossfade. " +
            "The previews run in step with each other and with the connected lamp.",
          "With nothing connected, you can still cue, adjust and crossfade: it all plays in the previews, on " +
            "your saved fixtures or on examples. When you connect, the decks switch to what the lamp is playing.",
          "Drag anywhere on the crossfader strip: it moves with your finger and never jumps. An empty deck is black, " +
            "so with nothing on the other deck you can fade an effect in from the dark, and out again. If you leave Show " +
            "mode with the lights faded down, a bar under the header says so and brings them back.",
          "Each effect in the list shows its preview. To build a set, highlight an effect and tap " +
            "the folder button. The folder tabs above the list then show one folder at a time. " +
            "These are the same folders as in the Effects library, and an effect is in one folder at a time.",
          "The tiles button switches effects and scenes to a grid of previews. Drag a tile onto the deck you " +
            "want: on a touch screen, hold it for a moment or pull it sideways first, so that the grid can still " +
            "scroll. Tapping a tile highlights it and shows its cue buttons. A scene is for every lamp, so " +
            "it goes to both decks wherever you drop it. Pinch the grid to change the size of the tiles.",
          "Cueing to a deck that is on the lights asks first, because the lights change right away: " +
            "that is any deck unless the crossfader is all the way over to the other one. On a MIDI controller, " +
            "press the same button again to go ahead. **Settings ▸ Ask before cueing live** turns the question off.",
          "The effects list is its own scroll area: it scrolls inside the panel (touch, " +
            "wheel or keys) without moving the rest of the page. Tap it, then use ↑/↓, " +
            "Page Up/Down and Home/End to move the highlight; **Enter** loads the highlighted " +
            "effect onto the deck that was browsing, **A**/**B** load it onto that deck.",
        ],
      },
      {
        heading: "MIDI: browse with a knob",
        bullets: [
          "**MIDI map** (the button at the top right) binds every Show Mode control: crossfader, deck play/pause, blend mode, " +
            "keypoints, and per deck a **browse** encoder and a **load** button (an encoder's " +
            "push switch). **Previous folder** and **Next folder** switch folders.",
          "Turning a deck's browse encoder moves the highlight (tinted in that deck's " +
            "colour); a faster turn jumps further. Pushing its load button loads the " +
            "highlighted effect onto that deck.",
          "**Encoder push** picks what load does: **Cue** loads the effect onto the deck; " +
            "**Take** loads it and crossfades to that deck over **Take fade** seconds.",
        ],
      },
      {
        heading: "Relative (endless) encoders",
        body: [
          "A knob in absolute mode sends its position (0–127), so it stops at the ends of its " +
            "travel. An endless encoder in a relative mode sends how far it turned, so the list " +
            "scrolls as far as you like. Each mapping stores its mode; when you learn an " +
            "encoder, turn it slowly a few clicks both ways and Splanc detects the mode from " +
            "the values it sends. You can change it in the mapping row.",
        ],
        bullets: [
          "**Relative — binary offset (3F/41)**: 65 = one step right, 63 = one step left, " +
            "64±n for bigger steps. The Midi Fighter Twister's “ENC 3FH/41H”.",
          "**Relative — two's complement (7F/01)**: 1 = right, 127 = left (1..63 / 127..65).",
          "**Relative — signed bit (41/01)**: 1..63 = right, 65..127 = left.",
          "**Absolute** (the default): the change between positions moves the list, up to the " +
            "knob's end stop.",
        ],
      },
      {
        heading: "Set up a Midi Fighter Twister from Splanc",
        body: [
          "**MIDI map ▸ Set up Midi Fighter Twister** (also in Settings ▸ MIDI) configures the " +
            "Twister over SysEx: pick the encoders for Deck A and Deck B, choose whether a fast " +
            "turn accelerates, and whether pushing loads. Splanc reads the Twister's current " +
            "settings, shows exactly what will change, and after you confirm writes only those " +
            "fields (MIDI type → ENC 3FH/41H, sensitivity, push action, and CC/channel when an " +
            "existing mapping needs them). Everything else on the Twister is kept. It then reads " +
            "the encoders back and maps them in Show Mode.",
          "This needs Web MIDI with SysEx: Chrome or Edge on a computer or Android, which ask " +
            "you to let the site control MIDI devices, or the Splanc app on iPhone and iPad. " +
            "iOS/iPadOS Safari has no Web MIDI; without the app, use " +
            "DJ TechTools' Midi Fighter Utility (set the encoder's MIDI type to " +
            "ENC 3FH/41H), then learn it in Show Mode. If an older Twister firmware doesn't " +
            "answer the settings read, Splanc can still write the chosen encoders after an " +
            "explicit overwrite confirmation; replug the Twister afterwards.",
        ],
      },
    ],
  },
  {
    id: "device-management",
    title: "Managing devices",
    icon: "device",
    tab: "device",
    route: "/maps",
    summary: "Connect, rename, re-discover, and forget the controllers you know.",
    screenshot: "#/maps",
    screenshotClick: ".tab[data-tab='device']",
    screenshotDemo: "device",
    screenshotWaitMs: 700,
    sections: [
      {
        body: [
          "Open Devices to see which controllers are reachable. Tap a saved device for connection controls.",
        ],
      },
      {
        heading: "Per-device actions",
        bullets: [
          "**Connect** to a reachable device to make it the active target for maps and " +
            "effects.",
          "**Re-discover over Bluetooth** when a device has moved networks or gone " +
            "unreachable.",
          "Use the header icons to **rename**, **share**, or **forget** a device. Renaming also " +
            "updates its Bluetooth name.",
          "Choose **Open device details** for fixture settings and **Device information**, which shows " +
            "the recorded LAN address, MAC address, and firmware.",
          "**Wi-Fi rejoin** (device settings) picks how a board finds its network again: " +
            "**Auto** (the default) retries quickly, then once a minute for as long as it " +
            "takes; **Fixed**, **Manual**, or **Offline** for a unit that will never see its " +
            "network again. To save airtime when an Auto board's network may be gone for a " +
            "long time, set **Slow down after unseen for** (hours) to opt in to one scan per " +
            "**Slowed scan interval** (15 min by default). It is off (0) unless you set it.",
        ],
      },
    ],
  },
  {
    id: "mesh",
    title: "Meshing fixtures",
    icon: "graph",
    tab: "device",
    route: "/mesh/new",
    summary: "Link fixtures with mesh firmware so they change together, on the same frame.",
    sections: [
      {
        body: [
          "Fixtures with the mesh firmware (their device settings show a **Mesh** section) can " +
            "talk to each other directly, with no extra hardware. Control one, and every fixture " +
            "in its mesh changes on the same frame.",
        ],
      },
      {
        heading: "Create a mesh",
        bullets: [
          "On **Devices**, tap a fixture, then **Open device details**, then **Create a mesh**.",
          "Pick the fixtures to link (any you have added to the app), then name the mesh.",
          "The app makes the mesh's admin key and keeps it on this phone or browser, sets each " +
            "fixture up in turn over its Wi-Fi or Bluetooth connection, and shows them joining and " +
            "syncing their clocks.",
        ],
      },
      {
        heading: "Managing a mesh",
        bullets: [
          "When the app connects to a fixture in a mesh it created, it unlocks it with the stored key " +
            "by itself.",
          "**Control the whole mesh** sends effects, sliders, brightness and crossfades through " +
            "that fixture to all of them. Each change lands on every fixture on the same frame; a " +
            "slider being dragged follows within a few milliseconds and settles on the same frame " +
            "when you let go.",
          "A lamp that is off while you save a schedule rule, a loop or a scene for the whole mesh " +
            "says so in its **Events**. A missed schedule rule reaches it once it is back on, while " +
            "the app is open and connected to another lamp of the mesh. If the rule was changed on " +
            "that lamp in the meantime, its Events ask first.",
          "The other way round, a lamp that was off while you chose an effect or a scene for the whole " +
            "mesh catches up by itself, within a few minutes when it is the lamp the app is connected to.",
          "**Add a fixture to this mesh** runs the same set-up for more fixtures.",
          "A fixture asking to join shows up with **Admit**. Admit only your own.",
          "Tap a member to **Remove** it (it leaves and can be added again) or, for a lost or " +
            "given-away fixture, **Block it for good** (the mesh changes its keys).",
          "**Back up this mesh** gives you one text with the mesh's admin key. Keep it like a " +
            "password. On another phone, **Use a mesh from another phone** adds the mesh there, so " +
            "both can manage it.",
          "Without that backup only the phone or browser that created a mesh can manage it. If its " +
            "data is cleared, take each fixture out of the mesh yourself and create a new one: switch " +
            "it off and on 6 times, on for about 3 seconds each time. It blinks, and its first light " +
            "pulses for 2 minutes. In that time open the fixture in the app and tap **Take it out of " +
            "this mesh**. The switching alone changes nothing. It works on a locked kiosk too; that " +
            "doesn't unlock it.",
        ],
      },
    ],
  },
  {
    id: "flashing",
    title: "Flashing firmware",
    icon: "chip",
    tab: "device",
    route: "/maps",
    summary: "Commission a blank board over USB, right from the browser.",
    screenshot: "#/maps",
    screenshotDemo: "flash",
    screenshotWaitMs: 1400,
    sections: [
      {
        body: [
          "Splanc can flash the player firmware onto a USB-connected board directly from " +
            "the browser — no toolchain, no command line. **Flash a new device** on the " +
            "Devices screen (on a phone, in its menu) writes the firmware image this build bundles over Web Serial, with live " +
            "progress, a log, and a diagnostics panel.",
        ],
      },
      {
        heading: "Good to know",
        bullets: [
          "Works on desktop Chromium (native Web Serial) and Android Chrome (via a WebUSB " +
            "polyfill).",
          "iOS Safari has neither API, so flashing isn't available there — the sheet says " +
            "so rather than failing silently.",
          "After flashing, provision a fresh board onto Wi-Fi like any other device. Updating a board that was already on Wi-Fi keeps its network (from the firmware release after v1.8.2), so it rejoins by itself.",
        ],
      },
    ],
  },
  {
    id: "color-correction",
    title: "Color correction",
    icon: "gamma",
    tab: "device",
    route: "/settings/color-correction",
    summary: "Tune per-device gamma and white balance so colors read true.",
    screenshot: "#/settings/color-correction",
    sections: [
      {
        body: [
          "Different LED strips render color differently. Color correction is a per-device " +
            "surface for the strip's gamma and white-balance curves: pick a built-in " +
            "profile, tune per-channel gamma and white balance by value or by dragging the " +
            "transfer curve, and preview the effect on real colors before (and while) it's " +
            "on the strip.",
        ],
      },
      {
        body: [
          "The curve math mirrors the firmware exactly, so the on-screen simulator matches " +
            "what the fixture actually shows.",
        ],
      },
    ],
  },
  {
    id: "performance",
    title: "Performance & calibration",
    icon: "performance",
    tab: "device",
    route: "/perf",
    summary: "Watch the live frame budget and calibrate a device's cost model.",
    screenshot: "#/perf",
    sections: [
      {
        body: [
          "Effects have to fit inside the device's per-frame time budget. The Performance " +
            "panel (from the app menu) shows the running effect's frame budget live when a " +
            "device is connected: a frame-time-vs-budget graph, a per-phase breakdown " +
            "(update / shade / show), and a headroom gauge.",
        ],
      },
      {
        heading: "Calibration",
        bullets: [
          "**Calibrate this device** runs ~30 s of tiny benchmark effects on the connected " +
            "controller and least-squares-fits its per-opcode cost model, so the app's " +
            "predictions match your exact hardware.",
          "Offline, the panel shows the predicted cost model from the default table.",
          "**Performance profiles** manages saved per-device cost tables.",
        ],
      },
      {
        heading: "Hardware limits",
        bullets: [
          "The ESP32-C6 player drives two LED channels (GPIO 20 and GPIO 14 by default), up " +
            "to **1024 LEDs on each**, 2048 in all. Set each channel's count on the Hardware " +
            "screen; the device refuses a channel past 1024.",
          "**The device sizes its LED memory for the counts you set**, once at boot, so a " +
            "small fixture keeps its memory for everything else. Raising the total past what " +
            "it booted with saves the counts and restarts the device (a few seconds; the app " +
            "reconnects). A total the board's memory can't hold is refused.",
          "**The wire caps the frame rate.** A WS2812 LED takes 28.8 µs to clock out and the " +
            "two channels go out in parallel, so the longest channel sets a ceiling: 80 fps up " +
            "to about 400 LEDs, 60 at 512, 40 at 768, 30 at 1024. The Hardware screen shows " +
            "the ceiling for your layout; splitting a long strip across both channels halves " +
            "its wire time.",
          "**The effect sets the rest.** Per-LED work grows with the LED count, so a heavy " +
            "effect on 2048 LEDs runs slower than on 300. The player picks the fastest steady " +
            "rate (in 5 fps steps) the effect can hold, and stops it only below a floor: 25 fps " +
            "up to 512 LEDs, lower on longer strips (10 fps at 1024, 5 fps at 2048).",
          "Effects with per-LED `buffer` state share a 24 KB arena, so on very long strips a " +
            "wide buffer may not fit; packed types (`: fixed8`) store it in a quarter of the " +
            "space.",
        ],
      },
    ],
  },
  {
    id: "midi",
    title: "MIDI controllers",
    icon: "midi",
    tab: "settings",
    route: "/settings/midi",
    summary: "Name physical knobs and bind them to effect parameters.",
    screenshot: "#/settings/midi",
    sections: [
      {
        body: [
          "Splanc can drive effect parameters from a hardware MIDI controller. Under " +
            "Settings ▸ MIDI you enable MIDI, see connected devices, and give physical " +
            "controls semantic names: wiggle a knob, type \"speed\", assign.",
        ],
      },
      {
        body: [
          "The browser asks for access to MIDI devices when you enable MIDI. After that, Show " +
            "Mode and Acid Mode turn it on by themselves, but only if you have mapped or named " +
            "a control.",
        ],
      },
      {
        body: [
          "Those names are global, so any effect with a matching uniform can bind to them. " +
            "The per-effect binding itself lives in the effect editor's Uniforms pane.",
        ],
      },
      {
        heading: "Endless encoders",
        body: [
          "Show Mode's MIDI map binds encoders to browse the effects list, in absolute or " +
            "relative mode (see Show Mode & the mixing deck). **Set up Midi Fighter Twister** " +
            "switches a Twister's encoders to relative mode from here.",
        ],
      },
    ],
  },
  {
    id: "osc",
    title: "OSC & TouchOSC",
    icon: "midi",
    tab: "settings",
    route: "/settings/midi",
    summary: "Drive an effect's sliders from TouchOSC, or any OSC app, over Wi-Fi.",
    sections: [
      {
        body: [
          "Every Splanc lamp listens for OSC on UDP port 9000. Each OSC message sets one of " +
            "the running effect's uniforms (the values you see as sliders) by its name. " +
            "Nothing to set up on the lamp, and no bridge or computer in between.",
        ],
      },
      {
        heading: "1. Find the lamp's IP address",
        bullets: [
          "In the app: Devices ▸ tap the lamp ▸ **Open device details** ▸ **Device " +
            "information** shows its LAN address (for example `192.168.1.42`).",
          "Or look it up in your router's list of connected devices.",
          "Give the lamp a fixed address (a DHCP reservation in your router), so TouchOSC " +
            "still finds it after the lamp or the router restarts.",
        ],
      },
      {
        heading: "2. Point TouchOSC at the lamp",
        bullets: [
          "In TouchOSC, open **Connections** ▸ **OSC** and set a connection to **UDP**.",
          "**Host**: the lamp's IP address. **Send port**: `9000`. The receive port does not " +
            "matter.",
          "The phone, tablet or computer running TouchOSC must be on the same network as the " +
            "lamp.",
        ],
      },
      {
        heading: "3. Give each control an address",
        body: [
          "A control's OSC address is `/` followed by the uniform's name. The lamp writes " +
            "the numbers exactly as they arrive and does not rescale them. TouchOSC sends 0 " +
            "to 1 by default, so set each control's value range to the uniform's range.",
        ],
        bullets: [
          "`/speed` with one number sets a float uniform called `speed`.",
          "`/center` with two numbers sets a `vec2` (or the first two parts of a `vec3` or " +
            "`vec4`).",
          "`/center/x`, `/center/y`, `/tint/z`, `/tint/w` set one part and leave the others " +
            "alone.",
          "`/pose/12` with three numbers sets parts 12 to 14 (counted from 0), for matrices.",
          "Whole numbers and true/false work too: true is 1, false is 0.",
        ],
      },
      {
        heading: "Worked examples",
        bullets: [
          "**A fader to a float.** The effect declares " +
            "`uniform float speed : 0.0 .. 4.0 = 1.0;`. Add a fader, set its address to " +
            "`/speed` and its range to 0 to 4. Moving it sends `/speed` with one number, " +
            "such as 2.5.",
          "**An XY pad to a vec2.** The effect declares " +
            "`uniform vec2 center : -1.0 .. 1.0 = 0.0, 0.0;`. Add an XY pad with the address " +
            "`/center` and both axes ranged -1 to 1. It sends both numbers in one message, " +
            "like `/center -0.3 0.6`. If your pad sends each axis on its own, use " +
            "`/center/x` and `/center/y`.",
          "**A button.** The effect declares `uniform bool strobe = false;`. Add a button " +
            "with the address `/strobe`. A momentary button sends 1 when pressed and 0 when " +
            "released, so the strobe runs while you hold it; a toggle button flips it on and " +
            "off.",
        ],
      },
      {
        heading: "Finding an effect's uniform names",
        bullets: [
          "In the app, open the effect in the effect editor. Each `uniform` line in the " +
            "source names one: `uniform float speed ...` is `/speed`. The Uniforms pane shows " +
            "a slider for each.",
          "With an AI agent connected to your lamps, ask it to list the effect's uniforms " +
            "(its `list_uniforms` tool gives each name, size and range).",
          "Names are case-sensitive. A message for a name the effect doesn't have is ignored.",
          "OSC drives the effect that is showing. During a crossfade it follows the effect " +
            "you are fading to.",
        ],
      },
      {
        heading: "Gotchas",
        bullets: [
          "**Same network.** TouchOSC and the lamp must be on the same Wi-Fi or LAN. Guest " +
            "networks and \"client isolation\" settings block it. The lamp listens only while " +
            "it is on Wi-Fi, not when it is connected over Bluetooth alone.",
          "**Send to the lamp's own address.** Broadcast addresses (ending in `.255`) and " +
            "multicast addresses are not a supported way to reach a lamp: Wi-Fi delivers them " +
            "slowly and unreliably, and some routers drop them. To control several lamps, add " +
            "one connection per lamp.",
          "**Rate.** The lamp applies OSC once per frame, and the newest value wins, so a " +
            "fast fader never queues up. It was measured with 4 controls each sending 100 " +
            "messages a second. On a light effect a change was on the LEDs in about 20 ms " +
            "(under 30 ms for 99 % of changes); on a heavy effect running at 15 frames a " +
            "second, it took about two frames. Sending faster than the effect's frame rate " +
            "(at most 60 a second) gains nothing.",
          "**About 12 at once.** Between two frames a lamp keeps the newest value of about " +
            "12 controls (32 on an ESP32-P4 lamp; a big matrix counts as several). Moving more " +
            "controls than that in the same instant can drop some changes.",
          "**Live only.** OSC changes are not saved on the lamp. After a restart, or when the " +
            "effect changes, the uniforms go back to their saved values.",
        ],
      },
    ],
  },
  {
    id: "appearance",
    title: "Appearance & behavior",
    icon: "settings",
    tab: "settings",
    route: "/settings",
    summary: "Theme the app, pick fonts, and tune the 3D view and capture defaults.",
    screenshot: "#/settings",
    sections: [
      {
        body: [
          "Settings is split into Appearance and Behavior. Every control writes through " +
            "immediately and persists across reloads, with a live 3D preview so the render " +
            "knobs show their effect as you drag.",
        ],
      },
      {
        heading: "Appearance",
        bullets: [
          "**Theme** — light/dark and an accent color (presets or a custom picker).",
          "**Typography** — a workspace font, a monospace font for the editor, and a UI " +
            "scale.",
          "**3D view** — LED point size, glow, background, and default ground grid / axes.",
          "**Startup** — toggle the branded launch splash.",
          "**Experimental** — opt into animated effect previews in the library.",
        ],
      },
      {
        heading: "Behavior",
        bullets: [
          "**Manual exposure ceiling** — the top of the capture screen's manual exposure " +
            "slider, for lighting a frame under artificial light.",
        ],
      },
    ],
  },
  {
    id: "debug-bundles",
    title: "Debug mode & capture bundles",
    icon: "alert",
    tab: "settings",
    route: "/settings",
    summary: "Turn on debug mode to save and share everything needed to reproduce a failed mapping run.",
    sections: [
      {
        body: [
          "**Settings ▸ Behavior ▸ Developer ▸ Enable Debug Settings** is the app's debug " +
            "mode. It adds a **Debugging** tab, and while it's on, every mapping run that " +
            "fails, comes out degenerate, falls back to its live preview, or disagrees with " +
            "the preview saves a **capture bundle** on the phone.",
          "A bundle holds what a developer needs to replay the run's solves exactly: every " +
            "LED detection with its timestamp and camera intrinsics, the motion-sensor " +
            "stream, the capture settings (stride, diffuse mode, exposure, brightness, LED " +
            "count, the fixture and its firmware version), the live-preview solves, the " +
            "final solve's result and diagnostics, and the app, solver and phone versions.",
        ],
      },
      {
        heading: "Export or share a bundle",
        bullets: [
          "Open **Settings ▸ Debugging ▸ Mapping capture bundles**. Each run is listed " +
            "with its outcome (for example `fallback-degenerate`), LED count and size.",
          "**Export** saves the bundle as one `.splanc-capture.json` file (on iPhone the " +
            "share sheet opens, so you can **Save to Files**).",
          "**Share** opens the phone's share sheet (AirDrop, Mail, Messages…) with the " +
            "file attached. If it says **Ready — tap Share again**, tap once more.",
          "Attach the file to your bug report. **Delete** removes one bundle; **Delete " +
            "all** clears them. The phone keeps the newest 20 (up to 150 MB).",
        ],
      },
      {
        heading: "Options",
        bullets: [
          "**Keep successful runs too** saves a bundle for runs that ended fine, to " +
            "compare against a failed one.",
          "**Include camera frames** adds a small camera snapshot every 2 seconds (about " +
            "1–2 MB per minute). Not available with the native iPhone camera.",
        ],
      },
      {
        body: [
          "Bundles stay on your phone until you export or share them. They contain the " +
            "capture's measurements and your fixture's name, nothing from the camera " +
            "unless you turn on camera frames.",
        ],
      },
    ],
  },
  {
    id: "help",
    title: "Help, tutorial & about",
    icon: "help",
    tab: "settings",
    route: "/settings",
    summary: "Restart this tutorial any time, and find licensing and credits.",
    screenshot: "#/about",
    sections: [
      {
        body: [
          "The interactive tutorial you can launch in the app is dismissible — once you " +
            "skip or finish it, it won't nag you again. You can restart it any time from " +
            "**Settings ▸ Help & tutorial**, which also links back to this documentation.",
        ],
      },
      {
        body: [
          "The **About** page (from the app menu) describes the project, states the license and " +
            "copyright, links to the source, and lists the open-source components the app " +
            "ships.",
        ],
      },
    ],
  },
];
