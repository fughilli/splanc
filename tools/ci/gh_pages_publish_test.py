"""gh_pages_publish: one build at a time carries everything collected, and nothing is lost."""

import re
import unittest

import gh_pages_publish as P
from gh_pages_upkeep import LIVE, NEXT, ApiError


class Fake:
    """Branches, commits and nested trees, and a Pages that builds every push to gh-pages for
    BUILD polls and cancels the build before it."""

    BUILD = 4

    def __init__(self):
        self.trees, self.commits, self.runs, self.log = {}, {}, [], []
        self.now, self.on_sleep, self.pages_starts, self.fails = 0, {}, True, set()
        base = self.commit(
            {"index.html": "v1", "docs": "d1", "pr-preview": {"pr-1": "a", "pr-2": "a"}}
        )
        self.heads = {LIVE: base, NEXT: base}
        self.build(base)
        self.sleep(0)
        for _ in range(self.BUILD):
            self.sleep(0)

    # --- the repository
    def tree(self, d):
        entries = [
            {"path": k, "mode": "0", "type": "tree" if isinstance(v, dict) else "blob"}
            | {"sha": self.tree(v) if isinstance(v, dict) else v, "size": 1}
            for k, v in sorted(d.items())
        ]
        return self.add(entries)

    def add(self, entries):
        sha = "T" + str(sorted((e["path"], e["sha"]) for e in entries))
        self.trees[sha] = entries
        return sha

    def commit(self, files, *parents):
        sha = f"c{len(self.commits)}"
        self.commits[sha] = {"tree": self.tree(files), "parents": list(parents)}
        return sha

    def files(self, tree):
        return {
            e["path"]: self.files(e["sha"]) if e["sha"] in self.trees else e["sha"]
            for e in self.trees[tree]
        }

    def site(self, branch):
        return self.files(self.commits[self.heads[branch]]["tree"])

    def push(self, branch, change):
        """An ordinary push: `change` edits the files of the branch tip."""
        files = self.site(branch)
        change(files)
        self.heads[branch] = self.commit(files, self.heads[branch])
        if branch == LIVE:
            self.build(self.heads[LIVE])

    def history(self, sha):
        seen, todo = [], [sha]
        while todo:
            c = todo.pop(0)
            if c not in seen:
                seen.append(c)
                todo += self.commits[c]["parents"]
        return seen

    # --- Pages
    def build(self, sha):
        for r in self.runs:
            if r["status"] != "completed":
                r.update(status="completed", conclusion="cancelled")
        run = {"id": len(self.runs), "head_sha": sha, "status": "in_progress", "conclusion": None}
        self.runs.insert(0, run | {"ends": self.now + self.BUILD})

    def sleep(self, _s):
        self.now += 1
        for r in self.runs:
            if r["status"] != "completed" and r["ends"] <= self.now:
                r["status"] = "completed"
                r["conclusion"] = "failure" if r["head_sha"] in self.fails else "success"
        if act := self.on_sleep.pop(self.now, None):
            act()

    def ends(self, conclusion):
        return [r["head_sha"] for r in self.runs if r["conclusion"] == conclusion]

    # --- the API
    def __call__(self, method, path, body=None):
        if path.startswith(f"/actions/runs?branch={LIVE}"):
            want = re.search(r"head_sha=(\w+)", path)
            return {"workflow_runs": [r for r in self.runs if not want or r["head_sha"] == want[1]]}
        if m := re.fullmatch(r"/git/ref/heads/(.+)", path):
            return {"object": {"sha": self.heads[m[1]]}}
        if m := re.fullmatch(r"/compare/(\w+)\.\.\.(\w+)", path):
            a, b = self.history(m[1]), self.history(m[2])
            ahead, behind = len(set(b) - set(a)), len(set(a) - set(b))
            status = {(0, 0): "identical", (1, 0): "ahead", (0, 1): "behind", (1, 1): "diverged"}
            common = next(c for c in a if c in b)
            return {
                "status": status[(int(ahead > 0), int(behind > 0))],
                "ahead_by": ahead,
                "merge_base_commit": {"sha": common},
            }
        if m := re.fullmatch(r"/git/trees/(.+)", path):
            sha = self.commits[m[1]]["tree"] if m[1] in self.commits else m[1]
            return {"tree": self.trees[sha], "truncated": False}
        if path == "/git/trees":
            return {"sha": self.add(body["tree"])}
        if path == "/git/commits":
            sha = f"c{len(self.commits)}"
            self.commits[sha] = {"tree": body["tree"], "parents": body["parents"]}
            return {"sha": sha}
        if m := re.fullmatch(r"/git/refs/heads/(.+)", path):
            assert body["force"] is False
            if self.heads[m[1]] not in self.history(body["sha"]):
                raise ApiError(422, "Update is not a fast forward")
            self.heads[m[1]] = body["sha"]
            if m[1] == LIVE and self.pages_starts:
                self.build(body["sha"])
            return {}
        if path == "/pages/builds":
            self.build(self.heads[LIVE])
            return {}
        raise AssertionError((method, path))


def preview(n, text):
    return lambda files: files["pr-preview"].update({f"pr-{n}": text})


class Publish(unittest.TestCase):
    def setUp(self):
        self.f = Fake()
        self.assertEqual(self.f.ends("success"), ["c0"])

    def publish(self):
        return P.publish(self.f, sleep=self.f.sleep, log=lambda s: None)

    def test_everything_collected_goes_out_in_one_build(self):
        for n in range(3, 9):
            self.f.push(NEXT, preview(n, "x"))
        self.assertEqual(self.publish(), self.f.heads[NEXT])
        self.assertEqual(self.f.site(LIVE), self.f.site(NEXT))
        self.assertEqual((len(self.f.runs), self.f.ends("cancelled")), (2, []))

    def test_pushes_during_the_build_wait_for_the_next_publisher(self):
        self.f.push(NEXT, preview(3, "x"))
        self.f.on_sleep = {self.f.now + 2: lambda: self.f.push(NEXT, preview(4, "x"))}
        self.publish()
        self.assertNotIn("pr-4", self.f.site(LIVE)["pr-preview"])
        self.publish()
        self.assertIn("pr-4", self.f.site(LIVE)["pr-preview"])
        self.assertEqual(self.f.ends("cancelled"), [])

    def test_a_running_build_is_not_cancelled(self):
        self.f.push(LIVE, preview(1, "direct"))
        self.f.push(NEXT, preview(3, "x"))
        self.publish()
        self.assertEqual(self.f.ends("cancelled"), [])

    def test_nothing_new(self):
        self.assertIsNone(self.publish())
        self.assertEqual(len(self.f.runs), 1)

    def test_direct_pushes_are_merged_directory_by_directory(self):
        def change(files):
            files["pr-preview"].update({"pr-3": "old workflow"})
            del files["pr-preview"]["pr-2"]
            files["docs"] = "d2"

        self.f.push(LIVE, change)
        self.f.push(NEXT, lambda f: f.update({"index.html": "v2"}))
        self.f.push(NEXT, preview(1, "b"))
        self.publish()
        want = {
            "index.html": "v2",
            "docs": "d2",
            "pr-preview": {"pr-1": "b", "pr-3": "old workflow"},
        }
        self.assertEqual(self.f.site(LIVE), want)
        self.assertEqual(self.f.site(NEXT), want)

    def test_both_changed_the_same_preview_keeps_the_collected_one(self):
        self.f.push(LIVE, preview(1, "old workflow"))
        self.f.push(NEXT, preview(1, "new"))
        self.publish()
        self.assertEqual(self.f.site(LIVE)["pr-preview"]["pr-1"], "new")

    def test_only_a_direct_push_moves_the_collecting_branch_along(self):
        self.f.push(LIVE, preview(3, "direct"))
        self.assertIsNone(self.publish())
        self.assertEqual(self.f.heads[NEXT], self.f.heads[LIVE])

    def test_a_direct_push_during_our_build_starts_again(self):
        self.f.push(NEXT, preview(3, "x"))
        self.f.on_sleep = {self.f.now + 2: lambda: self.f.push(LIVE, preview(4, "direct"))}
        self.publish()
        live = self.f.site(LIVE)["pr-preview"]
        self.assertEqual((live["pr-3"], live["pr-4"]), ("x", "direct"))
        self.assertEqual(self.f.runs[0]["conclusion"], "success")

    def test_a_cancelled_last_build_is_built_again(self):
        self.f.push(LIVE, preview(3, "x"))
        self.f.heads[NEXT] = self.f.heads[LIVE]
        self.f.runs[0].update(status="completed", conclusion="cancelled")
        self.assertEqual(self.publish(), self.f.heads[LIVE])
        self.assertEqual(self.f.runs[0]["conclusion"], "success")

    def test_a_push_that_starts_no_build_asks_for_one(self):
        self.f.pages_starts = False
        self.f.push(NEXT, preview(3, "x"))
        self.assertEqual(self.publish(), self.f.heads[NEXT])

    def test_a_failed_build_is_an_error(self):
        self.f.push(NEXT, preview(3, "x"))
        self.f.fails = {self.f.heads[NEXT]}
        with self.assertRaisesRegex(P.PublishError, "failure"):
            self.publish()


if __name__ == "__main__":
    unittest.main()
