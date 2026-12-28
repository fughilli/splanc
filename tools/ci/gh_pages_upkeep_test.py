"""gh_pages_upkeep: only closed PRs' previews go, never forced, and the alert is raised once."""

import datetime
import re
import unittest

import gh_pages_upkeep as U

NOW = datetime.datetime(2026, 12, 28, 12, 0, tzinfo=datetime.timezone.utc)


def at(hours_ago):
    return (NOW - datetime.timedelta(hours=hours_ago)).isoformat().replace("+00:00", "Z")


class Fake:
    """The few GitHub endpoints the tool uses, with trees as dicts of name -> sha."""

    def __init__(self, previews, prs, extra=()):
        self.prs = prs  # number -> state
        self.hidden = set()  # open PRs the paged list misses
        self.trees = {
            "PREV": [self.e(p) for p in previews] + [self.e(p, "blob") for p in extra],
            "T0": [self.e("index.html", "blob"), self.e("docs"), self.e("pr-preview", sha="PREV")],
        }
        self.tip, self.commits, self.patches = "T0", {}, []
        self.race = 0  # how many ref updates to reject
        self.live, self.log, self.issues = None, [], []

    @staticmethod
    def e(path, kind="tree", sha=None):
        mode = "040000" if kind == "tree" else "100644"
        return {"path": path, "mode": mode, "type": kind, "sha": sha or f"sha-{path}", "size": 1}

    def __call__(self, method, path, body=None):
        if path == f"/git/ref/heads/{U.NEXT}":
            return {"object": {"sha": self.tip}}
        if m := re.fullmatch(r"/git/trees/(.+)", path):
            sha = self.commits[m[1]]["tree"] if m[1] in self.commits else m[1]
            return {"tree": self.trees[sha], "truncated": False}
        if m := re.search(r"/pulls\?state=open&per_page=100&page=(\d+)", path):
            nums = sorted(n for n, s in self.prs.items() if s == "open" and n not in self.hidden)
            return [{"number": n} for n in nums[(int(m[1]) - 1) * 100 : int(m[1]) * 100]]
        if m := re.fullmatch(r"/pulls/(\d+)", path):
            return {"state": self.prs[int(m[1])]}
        if path == "/git/trees":
            sha = f"new{len(self.trees)}"
            self.trees[sha] = body["tree"]
            return {"sha": sha}
        if path == "/git/commits":
            sha = f"c{len(self.commits)}"
            self.commits[sha] = body
            return {"sha": sha}
        if path == f"/git/refs/heads/{U.NEXT}":
            self.patches.append(body)
            if self.race:
                self.race -= 1
                raise U.ApiError(422, "Update is not a fast forward")
            self.tip = body["sha"]
            return {}
        if path.startswith(f"/actions/runs?branch={U.LIVE}&"):
            return {"workflow_runs": [{"head_sha": self.live}] if self.live else []}
        if path.startswith(f"/commits?sha={U.NEXT}&"):
            n = int(re.search(r"&page=(\d+)", path)[1])
            log = self.log[(n - 1) * 100 : n * 100]
            return [{"sha": s, "commit": {"committer": {"date": d}}} for s, d in log]
        if path.startswith("/issues?"):
            return [i for i in self.issues if i["state"] == "open"]
        if path == "/issues":
            self.issues.append({**body, "number": 7, "state": "open"})
            return self.issues[-1]
        if path == "/issues/7/comments":
            return {}
        if path == "/issues/7":
            self.issues[-1].update(body)
            return {}
        raise AssertionError((method, path))

    def previews(self):
        root = {e["path"]: e for e in self.trees[self.commits[self.tip]["tree"]]}
        self.root = root
        return [e["path"] for e in self.trees[root["pr-preview"]["sha"]]]


def sweep(f):
    return U.sweep(f, sleep=lambda s: None, log=lambda s: None)


class Sweep(unittest.TestCase):
    def test_removes_closed_keeps_open_and_everything_else(self):
        f = Fake(
            ["pr-1", "pr-2", "pr-3", "notes"], {1: "closed", 2: "open", 3: "closed"}, ["pr-1.txt"]
        )
        self.assertEqual(sorted(sweep(f)), [1, 3])
        self.assertEqual(f.previews(), ["pr-2", "notes", "pr-1.txt"])
        self.assertEqual(set(f.root), {"index.html", "docs", "pr-preview"})
        self.assertEqual(f.root["docs"]["sha"], "sha-docs")
        self.assertEqual(f.commits[f.tip]["parents"], ["T0"])
        self.assertEqual([p["force"] for p in f.patches], [False])

    def test_an_open_pr_missing_from_the_list_is_kept(self):
        f = Fake(["pr-1", "pr-2"], {1: "closed", 2: "open"})
        f.hidden = {2}
        self.assertEqual(sweep(f), [1])
        self.assertEqual(f.previews(), ["pr-2"])

    def test_more_than_one_page_of_open_prs(self):
        f = Fake(
            [f"pr-{n}" for n in range(1, 152)], {n: "open" for n in range(1, 151)} | {151: "closed"}
        )
        self.assertEqual(sweep(f), [151])

    def test_nothing_to_do_makes_no_commit(self):
        f = Fake(["pr-2"], {2: "open"})
        self.assertEqual(sweep(f), [])
        self.assertEqual((f.commits, f.tip), ({}, "T0"))

    def test_a_push_in_between_starts_again(self):
        f = Fake(["pr-1", "pr-2"], {1: "closed", 2: "open"})
        f.race = 2
        self.assertEqual(sweep(f), [1])
        self.assertEqual(len(f.patches), 3)

    def test_an_api_error_removes_nothing(self):
        f = Fake(["pr-1", "pr-9"], {1: "closed"})

        def api(method, path, body=None):
            if path == "/pulls/9":
                raise U.ApiError(500, "oops")
            return f(method, path, body)

        with self.assertRaises(U.ApiError):
            sweep(api)
        self.assertEqual(f.tip, "T0")


class Check(unittest.TestCase):
    def check(self, f):
        return U.check(f, NOW, log=lambda s: None)

    def test_all_published(self):
        f = Fake([], {})
        f.log, f.live = [("b", at(30)), ("a", at(40))], "b"
        self.assertTrue(self.check(f))
        self.assertEqual(f.issues, [])

    def test_a_fresh_push_after_a_quiet_day_is_no_alarm(self):
        f = Fake([], {})
        f.log, f.live = [("b", at(0.2)), ("a", at(40))], "a"
        self.assertTrue(self.check(f))
        self.assertEqual(f.issues, [])

    def test_builds_overtaken_for_hours_raise_one_issue_that_closes_itself(self):
        f = Fake([], {})
        f.log, f.live = [("c", at(0.1)), ("b", at(5)), ("a", at(9))], "a"
        self.assertFalse(self.check(f))
        self.assertFalse(self.check(f))
        self.assertEqual(len(f.issues), 1)
        f.live = "c"
        self.assertTrue(self.check(f))
        self.assertEqual(f.issues[0]["state"], "closed")

    def test_more_than_100_commits_since_the_last_build(self):
        f = Fake([], {})
        f.log, f.live = [(f"n{i}", at(i / 25)) for i in range(150)] + [("a", at(9))], "a"
        self.assertAlmostEqual(U.waiting_hours(f, NOW), 149 / 25)

    def test_no_successful_build_at_all(self):
        f = Fake([], {})
        f.log = [("a", at(9))]
        self.assertFalse(self.check(f))


if __name__ == "__main__":
    unittest.main()
