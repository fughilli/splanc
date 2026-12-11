#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright==1.61.0"]
# ///
"""Capture and serve Splanc UI flows on localhost."""

import argparse
import sys
from base64 import b64encode
from functools import partial
from html import escape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socket import socket
from string import Template
from struct import unpack
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
sys.path.insert(0, str(HERE.parent / "ui_layout"))

from catalog import GROUPS  # noqa: E402
from layout_guard import VIEWPORTS, run_steps, seed_js, shoot  # noqa: E402

BRAND_ICON = HERE.parents[1] / "web" / "public" / "icons" / "app-icon.svg"


def capture_shots(app_url, shots, target):
    from playwright.sync_api import sync_playwright

    address = urlsplit(app_url)
    viewport = VIEWPORTS["phone"]
    failures = []

    def same_origin(url):
        dest = urlsplit(url)
        return dest.scheme == address.scheme and dest.netloc == address.netloc

    # A bound port with no listener refuses off-origin connections, including
    # WebSockets. Vite and its HMR socket stay on loopback.
    with socket() as blocked, sync_playwright() as playwright:
        blocked.bind(("127.0.0.1", 0))
        browser = playwright.chromium.launch(
            proxy={
                "server": f"http://127.0.0.1:{blocked.getsockname()[1]}",
                "bypass": address.hostname,
            }
        )
        for shot in shots:
            scenario = shot.scenario
            ctx = browser.new_context(
                viewport=viewport,
                device_scale_factor=2,
                color_scheme="dark",
                service_workers="block",
            )
            ctx.add_init_script(seed_js(scenario.seed, "dark") + "\n" + scenario.init_js)
            network = scenario.network() if scenario.network else None

            def handle_request(route, request):
                if network and network(route, request):
                    return
                if same_origin(request.url):
                    route.continue_()
                else:
                    route.abort()

            ctx.route("**/*", handle_request)
            page = ctx.new_page()
            page.set_default_timeout(12000)
            page_errors = []
            page.on("pageerror", lambda error: page_errors.append(str(error)))
            try:
                page.goto(
                    f"{app_url}{scenario.search}{scenario.route}", wait_until="load", timeout=15000
                )
                run_steps(page, scenario.steps)
                page.locator(scenario.expect).first.wait_for(state="visible", timeout=12000)
                page.wait_for_timeout(scenario.settle_ms)
                if not page.locator(scenario.expect).first.is_visible():
                    raise RuntimeError(f"State disappeared before capture: {scenario.expect}")
                if page_errors:
                    raise RuntimeError(page_errors[0])
                shoot(page, target / f"{scenario.id}.png", viewport)
                print(f"Captured {scenario.id}", flush=True)
            except Exception as error:
                failures.append(scenario.id)
                print(f"{scenario.id}: {error}", file=sys.stderr, flush=True)
            finally:
                ctx.close()
        browser.close()
    return failures


def screenshot_preview(path: str, label: str) -> str:
    image = OUT / path
    if not image.is_file():
        return '<div class="preview missing">Run a capture to see this state.</div>'

    # PNG stores dimensions in the first 24 bytes. Use them to size the preview
    # before the lazy image loads and fade captures that extend past the frame.
    with image.open("rb") as png:
        width, height = unpack(">II", png.read(24)[16:24])
    phone = VIEWPORTS["phone"]
    tall = " preview--tall" if height * phone["width"] > width * phone["height"] else ""
    return (
        f'<a class="preview{tall}" href="{path}" aria-label="Open full screenshot of {label}">'
        f'<img src="{path}" width="{width}" height="{height}" alt="{label}" loading="lazy"></a>'
    )


def render_subflow(slug, title, shots, heading_level):
    card_level = heading_level + 1
    cards = []
    for shot in shots:
        key = shot.scenario.id
        label = escape(shot.title)
        caption = escape(shot.caption)
        status = ""
        if shot.kind:
            kind = escape(shot.kind)
            symbol = kind.lower()
            status = (
                f'<span class="caption-status caption-status--{symbol}" role="img" '
                f'aria-label="{kind}" title="{kind}">'
                f'<svg aria-hidden="true"><use href="#status-{symbol}"></use></svg></span>'
            )
        preview = screenshot_preview(f"images/{key}.png", label)
        cards.append(
            f'<article id="{key}"><div class="caption-heading">'
            f"<h{card_level}>{label}</h{card_level}>{status}</div>"
            f'<p class="caption-text">{caption}</p>{preview}</article>'
        )
    section_title = escape(title)
    return (
        f'<section class="subflow" id="{slug}" aria-labelledby="{slug}-title">'
        f'<h{heading_level} id="{slug}-title">{section_title}</h{heading_level}>'
        f'<div class="cards" id="{slug}-captures">{"".join(cards)}</div>'
        f'<input type="range" class="row-scroll" min="0" max="0" value="0" hidden '
        f'aria-label="Scroll {section_title} horizontally" aria-controls="{slug}-captures">'
        "</section>"
    )


def write_output(name, content):
    with NamedTemporaryFile(mode="w", dir=OUT, encoding="utf-8", delete=False) as temp:
        temp.write(content)
    Path(temp.name).replace(OUT / name)


def flow_filename(slug):
    return "index.html" if slug == "first-run" else f"{slug}.html"


def render_nav(current_group):
    items = []
    for slug, title, pages in GROUPS:
        filename = flow_filename(slug)
        active = slug == current_group
        current = ' aria-current="page"' if active else ""
        flow_link = f"#{slug}" if active else filename
        prefix = "" if active else filename
        jumps = (
            [(key, name) for page in pages for key, name, _ in page.sections]
            if slug == "first-run"
            else [(page.slug, page.title) for page in pages]
        )
        links = "".join(
            f'<li><a href="{prefix}#{key}">{escape(name)}</a></li>' for key, name in jumps
        )
        items.append(
            f'<li><a class="nav-flow" href="{flow_link}"{current}>{escape(title)}</a>'
            f'<ul class="nav-children">{links}</ul></li>'
        )
    return "\n".join(items)


def render_topic(page, flat):
    heading_level = 2 if flat else 3
    sections = "".join(render_subflow(*section, heading_level) for section in page.sections)
    if flat:
        return f'<div class="topic topic--flat" id="{page.slug}">{sections}</div>'
    return (
        f'<section class="topic" id="{page.slug}" aria-labelledby="{page.slug}-title">'
        f'<header class="topic-header"><h2 id="{page.slug}-title">{escape(page.title)}</h2>'
        f"<p>{escape(page.description)}</p></header>{sections}</section>"
    )


def write_redirect(old_filename, destination):
    href = escape(destination)
    write_output(
        old_filename,
        f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Splanc Snapshot</title>
  <noscript><meta http-equiv="refresh" content="0;url={href}"></noscript>
</head>
<body>
  <a href="{href}">Open the flow in Snapshot</a>
  <script>
    const target = new URL(document.querySelector("a").href);
    if (location.hash) target.hash = location.hash;
    location.replace(target);
  </script>
</body>
</html>
""",
    )


def write_gallery():
    OUT.mkdir(exist_ok=True)
    for asset in ("site.css", "site.js"):
        write_output(asset, (HERE / asset).read_text(encoding="utf-8"))
    write_output("audit.md", (HERE / "AUDIT.md").read_text(encoding="utf-8"))
    template = Template((HERE / "index.html").read_text(encoding="utf-8"))
    logo = b64encode(BRAND_ICON.read_bytes()).decode("ascii")

    for slug, title, pages in GROUPS:
        filename = flow_filename(slug)
        content = "".join(render_topic(page, flat=slug == "first-run") for page in pages)
        write_output(
            filename,
            template.substitute(
                title=escape(title),
                flow=slug,
                logo=logo,
                nav=render_nav(slug),
                sections=content,
            ),
        )
        for page in pages:
            write_redirect(page.filename, f"{filename}#{page.slug}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--app-url", default="http://127.0.0.1:5174/", help="running local Vite app"
    )
    parser.add_argument(
        "--only",
        action="append",
        default=[],
        help="capture ids starting with this prefix (repeatable)",
    )
    parser.add_argument(
        "--render", action="store_true", help="rebuild pages from existing captures"
    )
    parser.add_argument("--serve", action="store_true", help="serve the current walkthrough")
    parser.add_argument("--port", type=int, default=4174, help="localhost port for --serve")
    args = parser.parse_args()

    OUT.mkdir(exist_ok=True)
    if args.render:
        write_gallery()
        return 0
    if args.serve:
        write_gallery()
        handler = partial(SimpleHTTPRequestHandler, directory=str(OUT))
        with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as httpd:
            print(f"Snapshot is at http://127.0.0.1:{httpd.server_port}/", flush=True)
            httpd.serve_forever()
        return

    url = urlsplit(args.app_url)
    if (
        url.scheme not in ("http", "https")
        or url.hostname not in ("127.0.0.1", "localhost", "::1")
        or url.path not in ("", "/")
        or url.query
        or url.fragment
    ):
        parser.error("--app-url must be the root URL of a local Vite server")
    shots = [
        shot
        for _, _, pages in GROUPS
        for page in pages
        for shot in page.shots
        if not args.only or shot.scenario.id.startswith(tuple(args.only))
    ]
    if not shots:
        parser.error("no capture ids match --only")
    with TemporaryDirectory(dir=OUT) as staging:
        try:
            failures = capture_shots(f"{url.scheme}://{url.netloc}/", shots, Path(staging))
        except Exception as error:
            print(f"{error}", file=sys.stderr)
            return 1
        images = OUT / "images"
        images.mkdir(exist_ok=True)
        for path in Path(staging).glob("*.png"):
            path.replace(images / path.name)
    write_gallery()
    print(f"Updated {len(shots) - len(failures)}/{len(shots)} states in {OUT / 'index.html'}")
    if failures:
        print(f"Capture failed for {', '.join(failures)}", file=sys.stderr)
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
