# Snapshot

Snapshot captures the running Splanc UI with Playwright and serves a local screen gallery.
[The screen audit](AUDIT.md) maps the router, tabs, sheets, and setup flows to their review states.

Snapshot opens on **First run**. The sidebar leads to ten flow pages, from setup and
Effects through fixture management, credits, and diagnostics. Each flow's links jump to
its subflows. Each screenshot row shows related states in order.

Select a screenshot to inspect it at full size. Use the arrow keys to move within the
row and Escape to close the viewer. When a row extends past the viewport, use the
scrollbar beneath it. A fade marks a preview with more content below the crop.

## Run locally

Start Vite from this checkout. If dependencies are missing, run
`pnpm install --frozen-lockfile --config.strict-dep-builds=false` first.

```sh
pnpm --dir web dev --host 127.0.0.1 --port 5174 --strictPort
```

Capture and serve the gallery from the same checkout.
[uv](https://docs.astral.sh/uv/) installs the pinned Python Playwright dependency. Install its
Chromium once if it is missing.

```sh
uv run --python 3.13 --with playwright==1.61.0 playwright install chromium
uv run --python 3.13 tools/snapshot/snapshot.py
python3 tools/snapshot/snapshot.py --serve
```

Open [Snapshot](http://127.0.0.1:4174/). Leave the gallery server running when refreshing
captures. Repeat `--only` to select multiple capture ID prefixes, for example
`--only wifi- --only fixtures-schedule-`. Use `--app-url` for a different Vite port.
Run `python3 tools/snapshot/snapshot.py --render` to refresh the pages after editing the
catalog, audit, or gallery assets. Generated PNGs, HTML, and assets live in the ignored
`tools/snapshot/out/` directory. Include representative gallery screenshots in review
material. The full generated gallery stays local.

## Review a change

Use the capture ID to refresh a related group, then open its sidebar link.

```sh
uv run --python 3.13 tools/snapshot/snapshot.py --only wifi-
```

For example, [Wi-Fi setup](http://127.0.0.1:4174/#wifi) shows the form, progress, errors,
and successful connection. Append an individual capture ID as the fragment to link
directly to a state, such as
[Wrong Wi-Fi password](http://127.0.0.1:4174/#wifi-password).

If a card asks to run a capture, start the local app and run its capture command.
`--render` rebuilds the site from images on disk. `--serve` can run during a capture,
so a browser reload is enough to see the new image.

## Add a screen

Add a flow, subflow, or state in [catalog.py](catalog.py). [first_run.py](first_run.py)
contains the original connection, bridge setup, and flash scenarios.
A state defines where to open the app, which actions to replay, and an element that proves
the intended screen rendered. Reuse existing [layout scenarios](../ui_layout/) and app
demo modes where possible.

Each capture opens a fresh dark 390 × 844 Chromium context at 2× scale. The runner
loads the local app, replays the scenario, and checks for an element that confirms the
intended state. Requests outside the app's origin use scripted responses when a scenario
provides them. This lets the runner exercise connection and payment UI with simulated
data. The [audit](AUDIT.md) flags browser prompts, hardware, and services that need
separate verification.

Capture failures report the scenario and preserve its previous screenshot when one
exists. The command exits nonzero if any selected state fails.
