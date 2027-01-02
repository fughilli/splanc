"""main.cpp: a file whose saves go through the write queue is only removed through it.

A plain remove() leaves a queued save in place: the writer puts the file back afterwards
(a removed driver ran again after the restart). fs_remove / fs_remove_async drop it first.
"""

import pathlib
import re
import unittest

SRC = re.sub(r"//[^\n]*", "", (pathlib.Path(__file__).parent / "main.cpp").read_text())


class QueuedPaths(unittest.TestCase):
    def test_no_plain_remove(self):
        # (the first argument, also as `kind == 1 ? kTopoPath : kMapPath`)
        first = re.findall(r"\b(?:fs_write_async|fs_remove_async|fs_wq_put)\(([^,()]*)[,)]", SRC)
        queued = {k for arg in first for k in re.findall(r"\bk[A-Z]\w+", arg)}
        queued |= set(re.findall(r"\bfs_wq_put_op\(\s*\w+,\s*(k\w+)", SRC))
        self.assertLessEqual({"kDriverPath", "kMapPath", "kTopoPath", "kEffectPath"}, queued)
        plain = set(re.findall(r"(?<!\w)(?:remove|unlink)\(\s*(k\w+)", SRC))
        self.assertTrue(plain)  # (the pattern still finds the files that are never queued)
        self.assertEqual(set(), queued & plain, "use fs_remove: a save of it may be queued")

    def test_an_op_is_ended_by_its_own_free(self):
        # A dropped op may hold a lent half, a record or an upload's open file: fs_wq_discard,
        # which ends in fs_wq_free, never free().
        for fn, end in (
            ("fs_wq_supersede(const char *path)", "fs_wq_discard"),
            ("fs_wq_discard(fs_wq::Op *op)", "fs_wq_free"),
        ):
            body = SRC[SRC.index(f"static void {fn} {{") :]
            body = body[: body.index("\n}")]
            self.assertIn(end, body)
            self.assertIsNone(re.search(r"(?<!\w)free\(", body))


if __name__ == "__main__":
    unittest.main()
