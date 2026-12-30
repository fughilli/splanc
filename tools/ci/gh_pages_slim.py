#!/usr/bin/env python3
"""Store what the PR previews have in common once, so that a Pages build stays small.

    gh_pages_slim.py

A preview is a whole site of about 65 MB, most of it the same in every one (#2066: 113 previews
held 7.4 GB, 0.8 GB of it different files; GitHub allows 1 GB per upload). So:

- assets/ (scripts, styles, large .wasm) moves to pr-preview/shared/assets/, one directory for all
  previews. Vite names each file after its content and that of its imports, so a name means the
  same file everywhere; a preview where that isn't so keeps its own. Only the HTML pages say
  "./assets/", and they get the new address. The styles load ../fonts/, so fonts/ is there too.
  The effect compiler's worker loads ../fx-compiler/, which differs between previews: that small
  file stays, and the script that starts it (app-startup-*.js or index-*.js) looks beside the page.
- whatsnew/ (release notes with videos, made from the published releases) goes; the one script that
  loads it gets the address of the main site's. A PR that changes how it is made keeps everything.
- docs/ keeps the pages whose source the PR changes. The others forward to the main site's docs.
- the .wasm of fx-compiler/, fx-vm/ and solver/, and images in docs/ and user-guide/, move to
  pr-preview/shared/files/, under a name made of their hash.

It works on git trees through the API, without a clone, and is run by gh-pages-publish.yaml before
each publish. pr-preview/shared/used.json says which previews it has been over, and what each uses;
what no preview uses any more is removed. One commit, never forced. Needs GH_TOKEN and
GITHUB_REPOSITORY.
"""

from __future__ import annotations

import base64
import hashlib
import json
import posixpath
import re
import sys
import time

from gh_pages_upkeep import NEXT, UMBRELLA, Api, ApiError, entry, github

SHARED = "shared"  # under pr-preview/: the main site's deploys leave that directory alone
USED = "used.json"
FORWARD = r"""<!doctype html><meta charset="utf-8"><title>Main site</title>
<p>This PR doesn't change this page: <a href="/">see the main site</a>.</p>
<script>
const to = location.href.replace(/pr-preview\/pr-\d+\//, "");
document.querySelector("a").href = to;
location.replace(to);
</script>
"""
# assetUrl's argument, in whatsNew-<hash>.js; older builds have it in index-<hash>.js.
NOTES_URL = "(`whatsnew/index.json`)"
# wasm-bindgen's loader: take the .wasm beside the script unless the caller names one. The app names
# one, always that same file.
DEFAULT_WASM = """if (module_or_path === undefined) {
        module_or_path = new URL('%s', import.meta.url);"""
NOTES = re.compile(r"^tools/whatsnew/|^web/src/ui/whatsnew/")
# Changes that can show on any page of the docs.
ALL_DOCS = re.compile(
    r"^docs/(_sphinx/(conf\.py|_static/|_templates/)|build_docs\.py|gen_figures\.py)"
)
# In sw.js: the address of a file of offline-effects.json.
SW_ASSET = "const url = BASE + file;"
SW_SHARED = """const own = file.startsWith("assets/compile-worker-");
      const url = BASE + (own ? "" : "../shared/") + file;"""
COMPILER = re.compile(r"compile-worker-[\w-]+\.js")
BATCH_FILES = 250
BATCH_CHARS = 1_000_000
IMAGE = (".png", ".gif", ".jpg", ".jpeg", ".webp", ".svg")

Tree = dict[str, dict]


class Slim:
    def __init__(self, api: Api):
        self.api = api
        self.texts: dict[str, str] = {}  # sha -> content that GitHub doesn't have yet
        self.pages: dict[tuple, dict] = {}  # rewritten pages, by what they were made from
        self.shared: Tree = {}  # path under pr-preview/shared/ -> file

    # --- git objects
    def tree(self, sha: str, deep: bool = False) -> Tree:
        t = self.api("GET", f"/git/trees/{sha}" + ("?recursive=1" if deep else ""))
        if t.get("truncated"):
            raise RuntimeError(f"tree {sha} is too large to list")
        return {e["path"]: e for e in t["tree"] if not (deep and e["type"] == "tree")}

    def write(self, tree: Tree, old: Tree | None = None, base: str = "") -> str:
        """Write a tree. With `old`, the files of the tree `base`, only what differs is sent.
        In batches: GitHub answers 502 to a request with thousands of files."""
        old = old or {}
        changes = []
        for path, e in tree.items():
            if path in old and old[path]["sha"] == e["sha"]:
                continue
            new = {**entry(e), "path": path}
            if e["sha"] in self.texts:
                del new["sha"]
                new["content"] = self.texts[e["sha"]]
            changes.append(new)
        changes += [{**entry(e), "sha": None} for path, e in old.items() if path not in tree]
        batch: list[dict] = []
        size = 0
        for n, c in enumerate(changes, 1):
            batch.append(c)
            size += len(c.get("content", ""))
            if n == len(changes) or len(batch) >= BATCH_FILES or size >= BATCH_CHARS:
                body = {"tree": batch, **({"base_tree": base} if base else {})}
                base = self.api("POST", "/git/trees", body)["sha"]
                batch, size = [], 0
        for e in tree.values():
            self.texts.pop(e["sha"], None)
        return base

    def text(self, e: dict) -> str:
        if e["sha"] in self.texts:
            return self.texts[e["sha"]]
        got = self.api("GET", f"/git/blobs/{e['sha']}")
        return base64.b64decode(got["content"]).decode()

    def blob(self, text: str) -> dict:
        """A file with this content. It goes along with the tree that has it: one call less."""
        raw = text.encode()
        sha = hashlib.sha1(b"blob %d\0" % len(raw) + raw).hexdigest()  # git's own name for it
        self.texts.setdefault(sha, text)
        return {"path": "", "mode": "100644", "type": "blob", "sha": sha}

    # --- the rules
    def share_assets(self, site: Tree, changed: list[str]) -> list[str]:
        """Move assets/ (and with it whatsnew/) out. Returns the shared names used."""
        mine = {p[7:]: e for p, e in site.items() if p.startswith("assets/")}
        if not mine or any(NOTES.search(f) for f in changed):
            return []
        new: Tree = {}
        notes = 0
        scripts = [n for n in mine if n.endswith(".js")]
        worker = next((n for n in scripts if COMPILER.fullmatch(n)), "")
        started = 0

        def own_worker(t: str) -> str:
            old = f"new URL(`{worker}`,import.meta.url)"
            return t.replace(old, f"new URL(`./assets/{worker}`,document.baseURI)")

        loaders = [n for n in scripts if n.startswith("whatsNew-")]
        loaders = loaders or [n for n in scripts if n.startswith("index-")]
        for name, e in mine.items():
            if name in loaders and "whatsnew/index.json" in site:
                code = self.page(
                    e, "notes", lambda t: t.replace(NOTES_URL, "(`../../whatsnew/index.json`)")
                )
                notes += code["sha"] != e["sha"]
                e = code
            if COMPILER.fullmatch(name):
                continue
            if worker and name.endswith(".js") and name.startswith(("app-startup-", "index-")):
                e = self.page(e, worker, own_worker)
                started += e["sha"] != mine[name]["sha"]
            at = f"assets/{name}"
            if self.shared.get(at, e)["sha"] != e["sha"]:
                print(f"assets/{name} differs from the shared one: this preview keeps its own")
                return []
            new[at] = e
        if worker and not started:
            print("the compile worker is started in another way: this preview keeps its own assets")
            return []
        fonts = {p: e for p, e in site.items() if p.startswith("fonts/")}
        for p, e in fonts.items():
            if self.shared.get(p, e)["sha"] != e["sha"]:
                print(f"{p} differs from the shared one: this preview keeps its own")
                return []
        new |= fonts
        for p, e in list(site.items()):
            if COMPILER.fullmatch(p.removeprefix("assets/")):
                continue
            if p.startswith("assets/") or (notes == 1 and p.startswith("whatsnew/")):
                del site[p]
            elif p.endswith(".html") and not p.startswith(("docs/", "user-guide/", "licenses/")):
                up = "../" * (p.count("/") + 1)
                here = "../" * p.count("/") or "./"
                site[p] = self.page(
                    e, up, lambda t: t.replace(f'"{here}assets/', f'"{up}{SHARED}/assets/')
                )
        if "sw.js" in site:  # what it stores for use without a network
            site["sw.js"] = self.page(site["sw.js"], "sw", lambda t: t.replace(SW_ASSET, SW_SHARED))
        self.shared.update(new)
        return list(new)

    def page(self, e: dict, how, change) -> dict:
        key = (e["sha"], how)
        if key not in self.pages:
            old = self.text(e)
            new = change(old)
            self.pages[key] = e if new == old else self.blob(new)
        return self.pages[key]

    def share_wasm(self, site: Tree) -> list[str]:
        """Move the .wasm packages out, where it is clear how they are loaded."""
        used = []
        for top in ("fx-compiler", "fx-vm", "solver"):
            found = [p for p in site if p.startswith(top + "/") and p.endswith("_bg.wasm")]
            if len(found) != 1:
                continue
            wasm = posixpath.basename(found[0])
            name = "files/" + site[found[0]]["sha"][:20] + ".wasm"
            to = f"../../{SHARED}/{name}"

            def change(t: str) -> str:
                t = t.replace(DEFAULT_WASM % wasm, "{" + (DEFAULT_WASM % to).split("{")[1])
                return t.replace("${base}/" + wasm, "${base}/" + to)

            loader = found[0].replace("_bg.wasm", ".js")
            scripts = [p for p in (loader, top + "/worker.js") if p in site]
            new = {p: self.page(site[p], name, change) for p in scripts}
            if not new or any(e["sha"] == site[p]["sha"] for p, e in new.items()):
                print(f"{top}: loaded in another way: this preview keeps its own")
                continue
            self.shared[name] = site.pop(found[0])
            site.update(new)
            used.append(name)
            if "sw.js" in site:
                old, new_url = f'"{found[0]}"', f'"../{SHARED}/{name}"'
                site["sw.js"] = self.page(site["sw.js"], name, lambda t: t.replace(old, new_url))
        return used

    def share_images(self, site: Tree, top: str) -> list[str]:
        """Move the images of the pages under `top` out. Returns the shared names used."""
        used = set()
        images = {p: e for p, e in site.items() if p.startswith(top) and p.endswith(IMAGE)}
        for p in [p for p in site if p.startswith(top) and p.endswith(".html")]:
            up = "../" * (p.count("/") + 1)
            if site[p]["sha"] == self.blob(FORWARD)["sha"]:
                continue

            def moved(m: re.Match) -> str:
                e = images.get(posixpath.normpath(posixpath.join(posixpath.dirname(p), m[2])))
                if not e:
                    return m[0]
                name = "files/" + e["sha"][:20] + posixpath.splitext(m[2])[1]
                self.shared[name] = e
                used.add(name)
                return f'{m[1]}="{up}{SHARED}/{name}"'

            text = re.sub(r'\b(src|href|poster)="([^":?#]+)"', moved, self.text(site[p]))
            site[p] = self.blob(text)
        for p in images:
            del site[p]
        return sorted(used)

    def slim_docs(self, site: Tree, changed: list[str]) -> None:
        if any(ALL_DOCS.search(f) for f in changed):
            return
        # docs/_sphinx/x.md is the page docs/x.html, any other y.md is docs/y.html.
        own = {
            "docs/" + posixpath.splitext(f.removeprefix("docs/_sphinx/"))[0] + ".html"
            for f in changed
            if f.endswith((".md", ".rst"))
        }
        keep = own & site.keys()
        for p in [p for p in site if p.startswith("docs/")]:
            if p.endswith(".html") and p not in keep:
                site[p] = self.blob(FORWARD)
            elif not p.endswith(".html") and not (
                keep and (p.endswith((".css", ".woff2", *IMAGE)) or p.startswith("docs/static/"))
            ):
                del site[p]

    def preview(self, pr: int, sha: str) -> tuple[str, list[str]]:
        site = self.tree(sha, deep=True)
        changed = self.changed_files(pr)
        used = self.share_assets(site, changed)
        used += self.share_wasm(site)
        self.slim_docs(site, changed)
        used += self.share_images(site, "docs/") + self.share_images(site, "user-guide/")
        return self.write(site), used

    def changed_files(self, pr: int) -> list[str]:
        out: list[str] = []
        for page in range(1, 31):
            got = self.api("GET", f"/pulls/{pr}/files?per_page=100&page={page}")
            for f in got:
                out += [f["filename"], f.get("previous_filename") or f["filename"]]
            if len(got) < 100:
                break
        return out


def slim(api: Api, limit: int = 20, attempts: int = 5, sleep=time.sleep, log=print) -> list[int]:
    """Go over up to `limit` previews (5 to 20 API calls each; CI has 1,000 an hour). Returns their numbers."""
    s = Slim(api)
    done: dict[tuple, tuple[str, list[str]]] = {}  # (pr-N, tree) -> (slim tree, what it uses)
    for attempt in range(attempts):
        tip = api("GET", f"/git/ref/heads/{NEXT}")["object"]["sha"]
        root = s.tree(tip)
        if UMBRELLA not in root:
            return []
        umbrella = s.tree(root[UMBRELLA]["sha"])
        there = s.tree(umbrella[SHARED]["sha"], deep=True) if SHARED in umbrella else {}
        used = json.loads(s.text(there.pop(USED))) if USED in there else {}
        s.shared = {**there, **s.shared}
        now = {n: e for n, e in umbrella.items() if re.fullmatch(r"pr-\d+", n)}
        keep = {n: u for n, u in used.items() if n in now and u["tree"] == now[n]["sha"]}
        todo = sorted(now.keys() - keep.keys(), key=lambda n: -int(n[3:]))[:limit]
        if not todo and keep == used:
            log("every preview is slim already")
            return []
        for name in todo:
            key = (name, now[name]["sha"])
            if key not in done:
                done[key] = s.preview(int(name[3:]), key[1])
            tree, files = done[key]
            umbrella[name]["sha"] = tree
            keep[name] = {"tree": tree, "files": files}
        wanted = {f for u in keep.values() for f in u["files"]}
        shared = {p: e for p, e in s.shared.items() if p in wanted}
        shared[USED] = s.blob(json.dumps(keep, sort_keys=True))
        at = {
            "path": SHARED,
            "mode": "040000",
            "type": "tree",
            "sha": s.write(shared, there, umbrella[SHARED]["sha"] if there else ""),
        }
        root[UMBRELLA]["sha"] = s.write({**umbrella, SHARED: at})
        message = "Store what previews share once: " + ", ".join("#" + n[3:] for n in todo)
        body = {"message": message, "tree": s.write(root), "parents": [tip]}
        commit = api("POST", "/git/commits", body)["sha"]
        try:
            api("PATCH", f"/git/refs/heads/{NEXT}", {"sha": commit, "force": False})
        except ApiError as e:
            if e.status not in (409, 422):  # not a fast-forward any more: someone pushed
                raise
            log(f"{NEXT} moved (attempt {attempt + 1}), starting again")
            sleep(min(30, 2 * 2**attempt))
            continue
        log(f"went over {len(todo)} previews, {len(now) - len(keep)} left")
        return [int(n[3:]) for n in todo]
    raise RuntimeError(f"{NEXT} kept moving; gave up after {attempts} attempts")


if __name__ == "__main__":
    slim(github)
    sys.exit(0)
