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
        queued = set(re.findall(r"\b(?:fs_write_async|fs_remove_async|fs_wq_put)\(\s*(k\w+)", SRC))
        queued |= set(re.findall(r"\bfs_wq_put_op\(\s*\w+,\s*(k\w+)", SRC))
        self.assertLessEqual({"kDriverPath", "kMapPath", "kTopoPath", "kEffectPath"}, queued)
        plain = set(re.findall(r"(?<!\w)(?:remove|unlink)\(\s*(k\w+)", SRC))
        self.assertTrue(plain)  # (the pattern still finds the files that are never queued)
        self.assertEqual(set(), queued & plain, "use fs_remove: a save of it may be queued")

    def test_an_op_is_ended_by_its_own_free(self):
        # A dropped op may hold a lent half and a record: fs_wq_free, never free().
        body = SRC[SRC.index("static void fs_wq_supersede(const char *path) {") :]
        body = body[: body.index("\n}")]
        self.assertIn("fs_wq_free", body)
        self.assertIsNone(re.search(r"(?<!\w)free\(", body))


if __name__ == "__main__":
    unittest.main()
