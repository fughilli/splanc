# App iconography

Splanc uses [Tabler outline icons](https://tabler.io/icons) on a 24 × 24 grid with a
2-unit stroke, rounded caps and joins, and `currentColor`. The app bundles the
selected SVG shapes from [Tabler Icons 3.55.0](https://github.com/tabler/tabler-icons/tree/v3.55.0)
in [tablerIcons.ts](../../web/src/ui/kit/tablerIcons.ts) and ships the
[MIT license](../../web/public/licenses/tabler-icons.txt). The shared
[icon registry](../../web/src/ui/kit/icons.ts) maps the app's semantic names to
artwork. Gamma, world axes and Bluetooth discovery have Splanc-specific shapes.

## Approved icons

| Use | Registry name | Tabler artwork |
| --- | --- | --- |
| Effects tab, library and effect placeholders | `sparkles` | `sparkles` |
| Fixture maps, LED positions and map picker | `map` | `chart-scatter-3d` |
| Device tab, fixture controllers and fixture states | `device` | `server` (Rack hardware) |
| Show Mode workspace | `show-mode` | `adjustments-alt` |
| Live via bridge and bridge setup entry points | `bridge` | `router` |
| Cue into a deck | `cue` | `arrow-down-to-arc` |
| MIDI setup, controllers and mapping | `midi` | `dialpad` |
| Performance and performance calibration | `performance` | `gauge` |
| Mesh network between fixtures | `graph` | `chart-dots-3` |
| Wiring topology within a fixture | `tree` | `git-fork` |
| Documentation index | `docs` | `book-2` |
| Contextual help | `help` | `help-circle` |
| Import a local file | `file-import` | `file-import` |
| Export a library to a file | `file-export` | `file-export` |
| Duplicate a map or effect | `duplicate` | `copy` |
| Share through the OS or a share sheet | `share` | `share` |
| Copy a link or pair a device | `link` | `link` |
| Align fixtures in a shared room | `localize-room` | `viewfinder` |
| Identify a fixture by flashing its lights | `blink` | `brightness-up` |
| AI creation, Remap, model setup and credits | `ai` | `wand` |

The [registry](../../web/src/ui/kit/icons.ts) also lists standard actions such as
search, settings, camera, close and delete. Use `plug` and `plug-off` for
connection controls, and the status pill or row dot with text for connection
state. Use `upload` for a send to a server, `download` for saving a copy, and
the transfer icons for pushing or pulling between the app and a fixture. Label
Show Mode's per-deck buttons with A and B.

## Add or reuse an icon

1. Match the control's meaning against the registry and the usage catalog.
   Reuse its semantic name wherever the same action or object appears.
2. If the registry has no suitable match, [browse the full Tabler catalog](https://tabler.io/icons).
   Choose an outline from the pinned release and compare it with neighboring
   icons at actual sizes, especially 18 px menus and 24 px tabs.
3. Copy the SVG's child elements into [tablerIcons.ts](../../web/src/ui/kit/tablerIcons.ts),
   omitting the invisible bounds path. Register the artwork in
   [icons.ts](../../web/src/ui/kit/icons.ts) under a name that describes its
   meaning in Splanc. Keep the dimensions and stroke on the shared sprite.
4. Render with the kit's `Button`, `IconButton`, or `icon(name)` from a screen.
   Pair unfamiliar icons with visible labels and give icon-only controls an
   accessible name. The SVG itself is decorative.
5. Check the normal app screen in light and dark mode, then regenerate the
   catalog with `node web/tools/icon-review/inventory.mjs`.

The [local review](../../web/tools/icon-review/README.md) renders the whole
registered set, earlier artwork, alternative candidates, and a source index by
screen. The full Tabler library and the review alternatives are reference
material. The app bundles the glyphs registered in the shared sprite.
