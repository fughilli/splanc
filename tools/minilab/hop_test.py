import unittest

import hop


class HopTest(unittest.TestCase):
    def test_words(self):
        w = [0xC000 | 0, 0x0000 | 10, 0x4000 | (-3 & 0x3FFF), 0xC000 | 4, 0x0000 | 1]
        self.assertEqual(
            hop.decode(w, ["aaaa", "bbbb", "0000"]),
            [(0, 1, "aaaa", 5706), (0, 1, "bbbb", 5693), (4, 6, "aaaa", 5697)],
        )

    def test_words_of_a_walk_with_responses(self):
        w = [0xC000 | 4, 1, 0xC000 | 11, 1]
        rows = hop.decode(w, ["aaaa", "bbbb", "0000"], hop.CH_CSI)
        self.assertEqual([r[1] for r in rows], [5, 1])

    def test_summary_keeps_the_channels_apart(self):
        rows = [(0, 1, "aaaa", 5696), (1, 6, "aaaa", 5696 + 40), (3, 1, "aaaa", 5696)]
        s = hop.summary("bbbb", rows)
        self.assertEqual([(r["ch"], r["n"], r["median"]) for r in s], [(1, 2, 0.0), (6, 1, 2.34)])


if __name__ == "__main__":
    unittest.main()
