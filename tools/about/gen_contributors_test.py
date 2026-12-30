import unittest

from tools.about import gen_contributors as gen


class GenContributorsTest(unittest.TestCase):
    def test_the_longest_prefix_names_the_subsystem(self):
        self.assertEqual(gen.subsystem("web/src/ui/app/app.css"), "Web app")
        self.assertEqual(gen.subsystem("web/src/effects/quickPlay.ts"), "Effects editor")
        self.assertEqual(gen.subsystem("firmware/mesh/src/lib.rs"), "Mesh and wireless")
        self.assertIsNone(gen.subsystem("pnpm-lock.yaml"))

    def test_a_commit_counts_once_per_subsystem_for_each_author(self):
        authors = {"1": {"ada", "bob"}, "2": {"ada"}, "3": {"ada"}}
        touched = {"1": {"Web app"}, "2": {"Mapping"}, "3": {"Mapping"}}
        self.assertEqual(
            gen.areas_by_login(authors, touched),
            {"ada": ["Mapping", "Web app"], "bob": ["Web app"]},
        )


if __name__ == "__main__":
    unittest.main()
