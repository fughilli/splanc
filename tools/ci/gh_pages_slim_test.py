"""gh_pages_slim: every address in a slim preview leads to the file it led to before."""

import base64
import hashlib
import json
import posixpath
import re
import unittest
import unittest.mock

import gh_pages_slim as S
import gh_pages_upkeep as U

LOADER = """async function init(module_or_path) {
    if (module_or_path === undefined) {
        module_or_path = new URL('p_bg.wasm', import.meta.url);
    }
}"""
WORKER = "const resp = await fetch(`${base}/p_bg.wasm`);"
START = "new Worker(new URL(`compile-worker-1.js`,import.meta.url))"
NOTES = "let e=[a(`whatsnew/index.json`)]"


def site(version="1", **more):
    return {
        "index.html": f'<link href="./fonts/a.woff2"><script src="./assets/app-{version}.js">',
        "connect/index.html": f'<script src="../assets/app-{version}.js">',
        f"assets/app-{version}.js": f'import"./lib-9.js";{version}',
        "assets/lib-9.js": "big",
        "assets/style-1.css": "src: url(../fonts/a.woff2)",
        "assets/whatsNew-7.js": NOTES,
        "fonts/a.woff2": "font",
        "assets/compile-worker-1.js": "import `../fx-compiler/p.js`",
        "assets/app-startup-1.js": START,
        "sw.js": 'WARM = [BASE + "fx-compiler/p_bg.wasm"]; const url = BASE + file;',
        "fx-compiler/p.js": LOADER,
        "fx-compiler/p_bg.wasm": "compiler",
        "fx-vm/p.js": LOADER,
        "fx-vm/p_bg.wasm": "vm code",
        "solver/p.js": LOADER,
        "solver/worker.js": WORKER,
        "solver/p_bg.wasm": "solver code",
        "firmware/app.bin": f"firmware {version}",
        "whatsnew/index.json": "{}",
        "whatsnew/media/a.mp4": "video",
        "docs/index.html": '<img src="images/a.png">',
        "docs/docs/x.html": '<link href="../static/s.css"><img src="../images/a.png"><a href="y.html">',
        "docs/docs/y.html": "y",
        "docs/images/a.png": "picture",
        "docs/images/b.png": "other picture",
        "docs/static/s.css": "css",
        "docs/searchindex.js": "index",
        "user-guide/index.html": '<img src="img/g.png">',
        "user-guide/img/g.png": "guide picture",
        **more,
    }


class Fake:
    """GitHub's git endpoints over an in-memory store."""

    def __init__(self, sites, changed=None):
        self.objects, self.changed, self.race, self.calls = {}, changed or {}, 0, []
        self.sent = []
        self.tip = self.commit(
            {
                "index.html": "main",
                **{f"pr-preview/{p}/{f}": t for p, s in sites.items() for f, t in s.items()},
            }
        )

    def put(self, value):
        raw = (
            value.encode() if isinstance(value, str) else json.dumps(value, sort_keys=True).encode()
        )
        kind = "blob" if isinstance(value, str) else "tree"
        sha = hashlib.sha1(f"{kind} {len(raw)}\0".encode() + raw).hexdigest()
        self.objects[sha] = value
        return sha

    def entry(self, path, value):
        if isinstance(value, str):
            return {
                "path": path,
                "mode": "100644",
                "type": "blob",
                "sha": self.put(value),
                "size": len(value),
            }
        return {"path": path, "mode": "040000", "type": "tree", "sha": self.put(value)}

    def nest(self, entries):
        top, below = {}, {}
        for e in entries:
            first, _, rest = e["path"].partition("/")
            if rest:
                below.setdefault(first, []).append({**e, "path": rest})
            else:
                top[first] = {k: e[k] for k in ("path", "mode", "type", "sha")}
        top |= {d: self.entry(d, self.nest(x)) for d, x in below.items()}
        return [top[p] for p in sorted(top)]

    def commit(self, files):
        return self.put(self.nest([self.entry(p, t) for p, t in files.items()]))

    def files(self, sha=None, pre=""):
        out = {}
        for e in self.objects[sha or self.tip]:
            if e["type"] == "blob":
                out[pre + e["path"]] = self.objects[e["sha"]]
            else:
                out |= self.files(e["sha"], pre + e["path"] + "/")
        return out

    def __call__(self, method, path, body=None):
        self.calls.append((method, path))
        if path == f"/git/ref/heads/{U.NEXT}":
            return {"object": {"sha": self.tip}}
        if m := re.fullmatch(r"/git/trees/(\w+)(\?recursive=1)?", path):
            got = self.objects[m[1]]
            if m[2]:
                got = [self.entry(p, t) for p, t in self.files(m[1]).items()]
            return {"tree": [dict(e) for e in got], "truncated": False}
        if m := re.fullmatch(r"/git/blobs/(\w+)", path):
            return {"content": base64.b64encode(self.objects[m[1]].encode()).decode()}
        if m := re.fullmatch(r"/pulls/(\d+)/files\?per_page=100&page=1", path):
            return [{"filename": f} for f in self.changed.get(int(m[1]), [])]
        if path == "/git/trees":
            self.sent.append([dict(e) for e in body["tree"]])
            assert len(body["tree"]) <= S.BATCH_FILES, "GitHub answers 502"
            base = body.get("base_tree")
            files = {p: self.entry(p, t) for p, t in self.files(base).items()} if base else {}
            for e in body["tree"]:
                if "content" in e:
                    e["sha"] = self.put(e["content"])
                if e["sha"] is None:
                    del files[e["path"]]
                    continue
                assert e["sha"] in self.objects, f"{e['path']} was never uploaded"
                files[e["path"]] = e
            body["tree"] = list(files.values())
            return {"sha": self.put(self.nest(body["tree"]))}
        if path == "/git/commits":
            assert body["parents"] == [self.tip]
            return {"sha": body["tree"]}
        if path == f"/git/refs/heads/{U.NEXT}":
            assert body["force"] is False
            if self.race:
                self.race -= 1
                raise U.ApiError(422, "Update is not a fast forward")
            self.tip = body["sha"]
            return {}
        raise AssertionError(f"unexpected call {method} {path}")


def run(gh, **kw):
    return S.slim(gh, sleep=lambda s: None, log=lambda *a: None, **kw)


def shared(files, name):
    """The shared files of that name: path -> content."""
    return {
        p: t for p, t in files.items() if p.startswith("pr-preview/shared/") and p.endswith(name)
    }


def links(files, page):
    at = posixpath.dirname(page)
    return [
        posixpath.normpath(posixpath.join(at, u))
        for u in re.findall(r'(?:src|href)="([^"]+)"', files[page])
    ]


class SlimTest(unittest.TestCase):
    def test_previews_share_their_scripts_and_nothing_breaks(self):
        gh = Fake({"pr-1": site("1"), "pr-2": site("2")})
        self.assertEqual(run(gh), [2, 1])
        f = gh.files()
        for name in ("app-1.js", "app-2.js", "lib-9.js", "style-1.css", "whatsNew-7.js"):
            self.assertEqual(len(shared(f, "assets/" + name)), 1, name)
        for pr in "12":
            for page in ("index.html", "connect/index.html", "user-guide/index.html"):
                for to in links(f, f"pr-preview/pr-{pr}/{page}"):
                    self.assertIn(to, f)
            self.assertNotIn(f"pr-preview/pr-{pr}/assets/lib-9.js", f)
            self.assertEqual(f[f"pr-preview/pr-{pr}/firmware/app.bin"], f"firmware {pr}")
        self.assertEqual(f["index.html"], "main")

    def test_release_notes_come_from_the_main_site(self):
        gh = Fake({"pr-1": site()})
        run(gh)
        f = gh.files()
        self.assertFalse([p for p in f if "whatsnew/" in p])
        # The address is resolved against the page, not the script.
        self.assertIn("(`../../whatsnew/index.json`)", "".join(shared(f, "whatsNew-7.js").values()))

    def test_release_notes_of_an_older_build(self):
        old = site(**{"assets/index-3.js": NOTES})
        del old["assets/whatsNew-7.js"]
        gh = Fake({"pr-1": old})
        run(gh)
        f = gh.files()
        self.assertFalse([p for p in f if "whatsnew/" in p])
        self.assertIn("../../whatsnew/", "".join(shared(f, "index-3.js").values()))

    def test_wasm_packages_load_the_shared_copy(self):
        gh = Fake({"pr-1": site(), "pr-2": site(**{"solver/worker.js": "loads it in another way"})})
        run(gh)
        f = gh.files()
        at = "pr-preview/pr-1/"
        got = re.search(r"\n    \{\n +module_or_path = new URL\('(.*?)'", f[at + "fx-vm/p.js"])
        self.assertEqual(f[posixpath.normpath(at + "fx-vm/" + got[1])], "vm code")
        got = re.search(r"\$\{base\}/(.*?)`", f[at + "solver/worker.js"])
        self.assertEqual(f[posixpath.normpath(at + "solver/" + got[1])], "solver code")
        self.assertNotIn(at + "solver/p_bg.wasm", f)
        self.assertEqual(f["pr-preview/pr-2/solver/p_bg.wasm"], "solver code")
        self.assertEqual(f["pr-preview/pr-2/solver/p.js"], LOADER)

    def test_a_pr_that_changes_the_release_notes_keeps_everything(self):
        gh = Fake({"pr-1": site()}, {1: ["tools/whatsnew/mirror.py"]})
        run(gh)
        f = gh.files()
        self.assertEqual(f["pr-preview/pr-1/whatsnew/media/a.mp4"], "video")
        self.assertEqual(f["pr-preview/pr-1/assets/whatsNew-7.js"], NOTES)
        self.assertEqual(f["pr-preview/pr-1/index.html"], site()["index.html"])

    def test_notes_stay_when_the_script_loads_them_in_another_way(self):
        gh = Fake({"pr-1": site(**{"assets/whatsNew-7.js": "something else"})})
        run(gh)
        self.assertIn("pr-preview/pr-1/whatsnew/index.json", gh.files())

    def test_a_name_with_another_content_is_never_shared(self):
        gh = Fake({"pr-1": site(**{"assets/lib-9.js": "changed"}), "pr-2": site()})
        run(gh)
        f = gh.files()
        self.assertEqual(list(shared(f, "lib-9.js").values()), ["big"])
        self.assertEqual(f["pr-preview/pr-1/assets/lib-9.js"], "changed")
        self.assertIn("pr-preview/pr-1/assets/app-1.js", links(f, "pr-preview/pr-1/index.html"))

    def test_the_compile_worker_stays_beside_the_compiler_of_its_preview(self):
        gh = Fake({"pr-1": site(**{"fx-compiler/p_bg.wasm": "new compiler"}), "pr-2": site()})
        run(gh)
        f = gh.files()
        # Resolved against the page, so each preview gets its own worker, and that ../fx-compiler/.
        (start,) = shared(f, "app-startup-1.js").values()
        self.assertEqual(
            start, "new Worker(new URL(`./assets/compile-worker-1.js`,document.baseURI))"
        )
        for pr, compiler in ((1, "new compiler"), (2, "compiler")):
            self.assertIn(f"pr-preview/pr-{pr}/assets/compile-worker-1.js", f)
            at = f"pr-preview/pr-{pr}/fx-compiler/"
            wasm = re.search(r"new URL\('(.*?)'", f[at + "p.js"])[1]
            self.assertEqual(f[posixpath.normpath(at + wasm)], compiler)

    def test_the_service_worker_stores_the_shared_files(self):
        gh = Fake({"pr-1": site()})
        run(gh)
        f = gh.files()
        sw = f["pr-preview/pr-1/sw.js"]
        wasm = re.search(r'BASE \+ "(.*?)"\]', sw)[1]
        self.assertEqual(f[posixpath.normpath("pr-preview/pr-1/" + wasm)], "compiler")
        self.assertIn(S.SW_SHARED, sw)

    def test_a_worker_started_in_another_way_keeps_its_assets(self):
        gh = Fake({"pr-1": site(**{"assets/app-startup-1.js": "something else"})})
        run(gh)
        self.assertIn("pr-preview/pr-1/assets/lib-9.js", gh.files())

    def test_another_font_under_the_same_name_is_never_shared(self):
        gh = Fake({"pr-1": site(**{"fonts/a.woff2": "new font"}), "pr-2": site()})
        run(gh)
        f = gh.files()
        self.assertEqual(f["pr-preview/shared/fonts/a.woff2"], "font")  # style-1.css loads it
        self.assertEqual(f["pr-preview/pr-1/fonts/a.woff2"], "new font")
        self.assertIn("pr-preview/pr-1/assets/style-1.css", f)

    def test_docs_forward_to_the_main_site_except_the_changed_pages(self):
        gh = Fake({"pr-1": site(), "pr-2": site()}, {2: ["docs/x.md"]})
        run(gh)
        f = gh.files()
        self.assertEqual(
            {t for p, t in f.items() if p.startswith("pr-preview/pr-1/docs/")}, {S.FORWARD}
        )
        page = "pr-preview/pr-2/docs/docs/x.html"
        self.assertNotEqual(f[page], S.FORWARD)
        for to in links(f, page):
            self.assertIn(to, f)
        self.assertIn("picture", [f[to] for to in links(f, page)])
        self.assertEqual(f["pr-preview/pr-2/docs/docs/y.html"], S.FORWARD)
        self.assertNotIn("other picture", f.values())

    def test_a_pr_that_changes_all_docs_keeps_them(self):
        gh = Fake({"pr-1": site()}, {1: ["docs/_sphinx/conf.py"]})
        run(gh)
        f = gh.files()
        self.assertNotIn(S.FORWARD, f.values())
        self.assertIn("pr-preview/pr-1/docs/searchindex.js", f)

    def test_a_second_run_does_nothing_and_a_new_deploy_is_gone_over(self):
        gh = Fake({"pr-1": site("1"), "pr-2": site("2")})
        run(gh)
        tip = gh.tip
        self.assertEqual(run(gh), [])
        self.assertEqual(gh.tip, tip)
        f = {p: t for p, t in gh.files().items() if not p.startswith("pr-preview/pr-1/")}
        gh.tip = gh.commit({**f, **{f"pr-preview/pr-1/{p}": t for p, t in site("3").items()}})
        self.assertEqual(run(gh), [1])
        f = gh.files()
        self.assertTrue(shared(gh.files(), "app-3.js"))
        self.assertFalse(shared(gh.files(), "app-1.js"))
        self.assertTrue(shared(gh.files(), "app-2.js"))

    def test_large_trees_are_written_in_batches(self):
        with unittest.mock.patch.object(S, "BATCH_FILES", 5):
            gh = Fake({"pr-1": site("1"), "pr-2": site("2")})
            run(gh)
            self.assertEqual(run(gh), [])
        whole = Fake({"pr-1": site("1"), "pr-2": site("2")})
        run(whole)
        self.assertEqual(gh.files(), whole.files())

    def test_only_what_is_new_is_sent_for_the_shared_files(self):
        gh = Fake({"pr-1": site("1")})
        run(gh)
        gh.tip = gh.commit(
            {**gh.files(), **{f"pr-preview/pr-2/{p}": t for p, t in site("2").items()}}
        )
        gh.sent = []
        run(gh)
        shared_write = next(b for b in gh.sent if any(e["path"] == S.USED for e in b))
        self.assertEqual({e["path"] for e in shared_write}, {"assets/app-2.js", S.USED})

    def test_shared_files_go_with_the_last_preview(self):
        gh = Fake({"pr-1": site("1"), "pr-2": site("2")})
        run(gh)
        gh.tip = gh.commit(
            {p: t for p, t in gh.files().items() if not p.startswith("pr-preview/pr-2/")}
        )
        self.assertEqual(run(gh), [])
        self.assertFalse(shared(gh.files(), "app-2.js"))
        self.assertTrue(shared(gh.files(), "app-1.js"))

    def test_a_push_in_between_is_kept(self):
        gh = Fake({"pr-1": site()})
        gh.race = 1
        self.assertEqual(run(gh), [1])
        self.assertEqual(sum(p == "/pulls/1/files?per_page=100&page=1" for _, p in gh.calls), 1)

    def test_the_newest_first_and_only_so_many(self):
        gh = Fake({f"pr-{n}": site() for n in (9, 10, 11)})
        self.assertEqual(run(gh, limit=2), [11, 10])
        self.assertIn("pr-preview/pr-9/assets/app-1.js", gh.files())
        self.assertEqual(run(gh, limit=2), [9])


if __name__ == "__main__":
    unittest.main()
