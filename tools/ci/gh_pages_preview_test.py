"""gh_pages_preview: parallel PR previews never clobber each other on gh-pages-next.

Runs real git against a scratch bare repository standing in for GitHub.
"""

import os
import shutil
import subprocess
import tempfile
import threading
import unittest

import gh_pages_preview as P


def git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout.strip()


def write(root, files):
    for rel, text in files.items():
        p = os.path.join(root, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(text)


class PreviewTest(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.tmp = self._td.name
        os.environ.update(
            GIT_AUTHOR_NAME="t",
            GIT_AUTHOR_EMAIL="t@e",
            GIT_COMMITTER_NAME="t",
            GIT_COMMITTER_EMAIL="t@e",
            GIT_CONFIG_GLOBAL=os.devnull,
            GIT_CONFIG_NOSYSTEM="1",
        )
        self.remote = os.path.join(self.tmp, "remote.git")
        git(self.tmp, "init", "-q", "--bare", "-b", "main", self.remote)
        # gh-pages-next as the main-site deploy leaves it: the app at the root and an
        # existing preview of another PR.
        seed = self.clone("seed")
        # The source branch: an Actions checkout always has a commit checked out.
        write(seed, {"README.md": "src\n"})
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "src")
        git(seed, "push", "-q", "origin", "main")
        git(seed, "checkout", "-q", "--orphan", "gh-pages-next")
        git(seed, "rm", "-rq", "--cached", ".")
        os.remove(os.path.join(seed, "README.md"))
        write(seed, {"index.html": "app\n", ".nojekyll": "", "pr-preview/pr-1/index.html": "pr1\n"})
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "site")
        git(seed, "push", "-q", "origin", "gh-pages-next")

    def tearDown(self):
        self._td.cleanup()

    def clone(self, name):
        d = os.path.join(self.tmp, name)
        git(self.tmp, "clone", "-q", self.remote, d)
        return d

    def site(self, name, files):
        d = os.path.join(self.tmp, "sites", name)
        write(d, files)
        return d

    def opts(self, **kw):
        logs = kw.pop("logs", [])
        return P.Options(sleep=lambda s: None, log=logs.append, **kw)

    def pages(self):
        """{path: text} of the gh-pages-next tip."""
        d = os.path.join(self.tmp, "check")
        shutil.rmtree(d, ignore_errors=True)
        git(self.tmp, "clone", "-q", "-b", "gh-pages-next", self.remote, d)
        out = {}
        for root, _, files in os.walk(d):
            if ".git" in root.split(os.sep):
                continue
            for f in files:
                p = os.path.join(root, f)
                with open(p) as fh:
                    out[os.path.relpath(p, d)] = fh.read()
        return out

    def test_deploy_keeps_everything_else(self):
        P.publish(
            self.clone("a"),
            2,
            self.site("s2", {"index.html": "pr2\n", "js/app.js": "x\n"}),
            self.opts(),
        )
        pages = self.pages()
        self.assertEqual(pages["index.html"], "app\n")
        self.assertEqual(pages["pr-preview/pr-1/index.html"], "pr1\n")
        self.assertEqual(pages["pr-preview/pr-2/index.html"], "pr2\n")
        self.assertEqual(pages["pr-preview/pr-2/js/app.js"], "x\n")

    def test_redeploy_replaces_the_directory(self):
        repo = self.clone("a")
        P.publish(repo, 2, self.site("v1", {"index.html": "v1\n", "old.js": "gone\n"}), self.opts())
        P.publish(repo, 2, self.site("v2", {"index.html": "v2\n"}), self.opts())
        pages = self.pages()
        self.assertEqual(pages["pr-preview/pr-2/index.html"], "v2\n")
        self.assertNotIn("pr-preview/pr-2/old.js", pages)

    def test_unchanged_redeploy_makes_no_commit(self):
        repo = self.clone("a")
        site = self.site("s", {"index.html": "same\n"})
        P.publish(repo, 2, site, self.opts())
        head = git(self.remote, "rev-parse", "gh-pages-next")
        logs = []
        P.publish(repo, 2, site, self.opts(logs=logs))
        self.assertEqual(git(self.remote, "rev-parse", "gh-pages-next"), head)
        self.assertTrue(any("already up to date" in s for s in logs))

    def test_rejected_push_reapplies_on_the_new_tip(self):
        """Another PR pushes between our fetch and our push: ours is rejected
        (never forced), re-applied on top, and both previews survive."""
        rival = self.clone("rival")
        rival_site = self.site("s3", {"index.html": "pr3\n"})
        logs = []

        def race(attempt):
            if attempt == 0:
                P.publish(rival, 3, rival_site, self.opts())

        P.publish(
            self.clone("a"),
            2,
            self.site("s2", {"index.html": "pr2\n"}),
            self.opts(before_push=race, logs=logs),
        )
        pages = self.pages()
        self.assertEqual(pages["pr-preview/pr-2/index.html"], "pr2\n")
        self.assertEqual(pages["pr-preview/pr-3/index.html"], "pr3\n")
        self.assertEqual(pages["pr-preview/pr-1/index.html"], "pr1\n")
        self.assertTrue(any("push rejected (attempt 1)" in s for s in logs), logs)

    def test_parallel_deploys_all_land(self):
        """Eight PRs deploying at once (real threads, real pushes, small real backoff)."""
        n = 8
        repos = [self.clone(f"r{i}") for i in range(n)]
        sites = [self.site(f"p{i}", {"index.html": f"pr{10 + i}\n"}) for i in range(n)]
        start = threading.Barrier(n)
        errors = []

        def run(i):
            start.wait()
            try:
                P.publish(
                    repos[i],
                    10 + i,
                    sites[i],
                    P.Options(
                        base_delay=0.05,
                        max_delay=0.4,
                        attempts=30,
                        log=lambda s: None,
                    ),
                )
            except Exception as e:  # noqa: BLE001 - surfaced below
                errors.append(e)

        threads = [threading.Thread(target=run, args=(i,)) for i in range(n)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(120)
        self.assertEqual(errors, [])
        pages = self.pages()
        for i in range(n):
            self.assertEqual(pages[f"pr-preview/pr-{10 + i}/index.html"], f"pr{10 + i}\n")
        self.assertEqual(pages["pr-preview/pr-1/index.html"], "pr1\n")
        self.assertEqual(pages["index.html"], "app\n")

    def test_remove(self):
        repo = self.clone("a")
        P.publish(repo, 2, self.site("s2", {"index.html": "pr2\n"}), self.opts())
        self.assertEqual(P.publish(repo, 2, None, self.opts()), P.MISSING)
        pages = self.pages()
        self.assertNotIn("pr-preview/pr-2/index.html", pages)
        self.assertEqual(pages["pr-preview/pr-1/index.html"], "pr1\n")
        # Removing again is a no-op, not an error.
        P.publish(repo, 2, None, self.opts())

    def test_first_deploy_creates_the_branch(self):
        git(self.remote, "branch", "-D", "gh-pages-next")
        P.publish(self.clone("a"), 2, self.site("s2", {"index.html": "pr2\n"}), self.opts())
        self.assertEqual(self.pages(), {"pr-preview/pr-2/index.html": "pr2\n"})

    def test_gives_up_after_the_attempt_budget(self):
        rival = self.clone("rival")

        def always_race(attempt):
            write(rival, {f"other-{attempt}.txt": "x\n"})
            git(rival, "fetch", "-q", "origin", "gh-pages-next")
            git(rival, "checkout", "-q", "-B", "gh-pages-next", "origin/gh-pages-next")
            git(rival, "add", "-A")
            git(rival, "commit", "-q", "-m", f"race {attempt}")
            git(rival, "push", "-q", "origin", "gh-pages-next")

        with self.assertRaises(P.PublishError):
            P.publish(
                self.clone("a"),
                2,
                self.site("s2", {"index.html": "pr2\n"}),
                self.opts(before_push=always_race, attempts=3),
            )

    def broken_fetches(self, n):
        """The first n fetches break off, like "fatal: early EOF" in CI."""
        real, seen = P._git, []

        def fake(cwd, *args, check=True):
            if args[0] == "fetch":
                seen.append(args)
                if len(seen) <= n:
                    return subprocess.CompletedProcess(args, 128, "", "fatal: early EOF")
            return real(cwd, *args, check=check)

        self.addCleanup(setattr, P, "_git", real)
        P._git = fake
        return seen

    def test_a_broken_fetch_is_retried(self):
        seen, logs = self.broken_fetches(2), []
        site = self.site("a", {"index.html": "two\n"})
        P.publish(self.clone("run"), 2, site, self.opts(logs=logs))
        self.assertEqual(self.pages()["pr-preview/pr-2/index.html"], "two\n")
        self.assertEqual(len(seen), 3)
        self.assertEqual(sum("early EOF" in x for x in logs), 2)

    def test_a_fetch_that_never_works_fails(self):
        seen = self.broken_fetches(99)
        site = self.site("a", {"index.html": "two\n"})
        with self.assertRaisesRegex(P.PublishError, "failed 4 times: fatal: early EOF"):
            P.publish(self.clone("run"), 2, site, self.opts())
        self.assertEqual(len(seen), 4)

    def test_backoff_grows_and_caps(self):
        o = P.Options(base_delay=2, max_delay=30)
        self.assertLess(P.backoff(0, o), 4.01)
        self.assertGreaterEqual(P.backoff(3, o), 16)
        self.assertLessEqual(P.backoff(10, o), 32.01)


if __name__ == "__main__":
    unittest.main()
