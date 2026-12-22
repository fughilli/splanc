"""The fight half of the mesh sync/fight gate (PR-50), on the fake mesh of
test_mesh_sync_fight: who wins when control of a mesh conflicts, by a fixed rule, with no
reload loop. Each test injects the firmware behaviour the gate must catch."""

from __future__ import annotations

import unittest

import mesh_sync_fight_core as core
from test_mesh_sync_fight import failed, run_flow


class Fights(unittest.TestCase):
    def test_healthy_fights_pass(self):
        gate, rc, _ = run_flow(phases="fight-local,fight-two")
        self.assertEqual(rc, 0, [failed(gate, p) for p in ("fight-local", "fight-two")])

    def test_catch_up_overwrites_the_local_load(self):
        gate, rc, _ = run_flow({"old_rule"}, phases="fight-local")
        self.assertIn("catch_up_kept_local", failed(gate, "fight-local"))
        self.assertEqual(rc, 1)

    def test_reload_loop_after_a_local_load(self):
        gate, rc, _ = run_flow({"reload_loop"}, phases="fight-local")
        self.assertEqual(rc, 1)
        self.assertTrue(
            any(
                w.endswith("no_reload_loop") or w == "no_fight_while_live"
                for w in failed(gate, "fight-local")
            )
        )

    def test_two_clients_split_the_mesh(self):
        gate, rc, _ = run_flow({"arrival_order"}, phases="fight-two")
        self.assertEqual(rc, 1)
        self.assertIn("deterministic", failed(gate, "fight-two"))

    def test_two_gateways_wall_clocks_alternate(self):
        # Run 2: after the session moved and moved back, both gateways kept sending their
        # wall-clock record and members took each in turn.
        gate, rc, _ = run_flow({"wall_alternate"}, phases="gateway,soak", soak_min=5)
        self.assertEqual(rc, 1)
        self.assertTrue(any(w.endswith("_wall_clock_one_origin") for w in failed(gate, "soak")))


class Rule(unittest.TestCase):
    def test_fight_rule(self):
        r = [
            core.Round("A", {"A": "x", "B": "y"}, "y", 0),
            core.Round("B", {"A": "z", "B": "w"}, "z", 0),
        ]
        self.assertEqual(core.fight_rule(r)[0], "last_sender")
        r[1] = core.Round("B", {"A": "z", "B": "w"}, "w", 0)
        self.assertEqual(core.fight_rule(r)[0], "client:B")
        r[1] = core.Round("B", {"A": "z", "B": "w"}, None, 0)
        self.assertIsNone(core.fight_rule(r)[0])


if __name__ == "__main__":
    unittest.main()
