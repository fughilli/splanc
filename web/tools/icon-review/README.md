# Splanc icon review

Start the Vite development server, then open the [icon walkthrough][walkthrough]. It loads
real app screens with the existing `?demo=` scenarios.

```sh
pnpm --dir web dev --host 127.0.0.1 --port 5187 --strictPort
```

- **Before** replays the original sprite from `5ad5cf384`. All three modes use the current menu
  layout so the full labels are visible.
- **Current** shows the icons used by the app. Pick a decision in the sidebar to open its
  corresponding screen.
- **Options** previews alternatives. Choose a glyph beside the running app to compare it with
  the approved choice.

The [Device decision][device] shows Rack hardware in the app's bottom nav. Fixture identity is
shared by the Device tab, fixture map header, bridge discovery, mesh setup and fixture empty states.
The performance gauge and file import glyph identify calibration and measurement import. The app bar
pill and Device sheet rows display connection through their status dots and connect/disconnect
controls. The Splanc Mini alternative is drawn from the enclosure illustrated in
`web/public/connect/setup-ble.png`.

The usage catalog groups source references by file with line numbers and snippets. It counts shared
icon references in source, so a single reference in a repeated row or shared component can produce
multiple on-screen instances. The catalog also lists UI marks outside the sprite. To refresh the
source index after edits, run `node web/tools/icon-review/inventory.mjs` from the repository root.

## Adding artwork

[Tabler Icons 3.55.0][tabler] is the source for the outline set. Add the children of the relevant
`icons/outline/<name>.svg` in `web/src/ui/kit/tablerIcons.ts`. Omit the invisible 24 × 24 bounds path.
Register the semantic name in `web/src/ui/kit/icons.ts`, which applies the grid, stroke and
accessibility attributes. See the [app iconography guide][iconography] for approved meanings and
links to the complete upstream icon library.

The Vite production inputs exclude the walkthrough, its copy of the original sprite, and alternative
candidates.

[walkthrough]: http://127.0.0.1:5187/tools/icon-review/
[device]: http://127.0.0.1:5187/tools/icon-review/?decision=device
[tabler]: https://github.com/tabler/tabler-icons/tree/v3.55.0
[iconography]: ../../../docs/design/iconography.md
