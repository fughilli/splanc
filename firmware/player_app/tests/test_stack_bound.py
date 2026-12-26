"""Gate: every task's static worst-case stack (tools/stack_bound over the shipped
ELF, manifest firmware/player_app/stack_bound.json) fits its reserved stack with
margin, and no unaccounted dynamic allocation or recursion is reachable."""

import json
import os
import re
import unittest

import stack_bound


def runfile(rel):
    from python.runfiles import runfiles

    p = runfiles.Create().Rlocation(rel)
    assert p and os.path.exists(p), rel
    return p


class StackBoundTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(runfile("_main/firmware/player_app/stack_bound.json")) as f:
            cls.manifest = json.load(f)
        # Another image's roots (ROOTS, e.g. the front end's) over the same edges and allowances.
        # Its file may also REPLACE rom_frames (another chip's mask ROM: the P4's) and ADD
        # accepted_cycles / dynamic_allocations (code only that image links).
        if os.environ.get("ROOTS"):
            with open(runfile(os.environ["ROOTS"])) as f:
                over = json.load(f)
            cls.manifest["roots"] = over["roots"]
            if "rom_frames" in over:
                cls.manifest["rom_frames"] = over["rom_frames"]
            cls.manifest["accepted_cycles"] += over.get("accepted_cycles", [])
            cls.manifest["dynamic_allocations"].update(over.get("dynamic_allocations", {}))
            # Stacks in PSRAM (roots with "psram_stack"): what they must never reach.
            for k in ("flash_entries", "psram_indirect_accepted", "flash_op_assert"):
                if k in over:
                    cls.manifest[k] = over[k]
        dis = stack_bound.objdump(runfile(os.environ["OBJDUMP"]), runfile(os.environ["ELF"]))
        cls.b = stack_bound.Bound(stack_bound.parse(dis), cls.manifest)
        cls.results = {r["name"]: (r, cls.b.depth(r["symbol"])) for r in cls.manifest["roots"]}

    def reserved(self, root):
        path, pattern, scale = root["reserved_from"]
        with open(runfile("_main/" + path)) as f:
            m = re.search(pattern, f.read())
        self.assertIsNotNone(m, f"{root['name']}: {pattern!r} not found in {path}")
        return int(m.group(1)) * scale

    def test_every_root_fits_its_stack(self):
        report = []
        for name, (root, (bound, path)) in self.results.items():
            self.assertIn(root["symbol"], self.b.f, f"root {root['symbol']} not in the ELF")
            need = (bound + self.manifest["isr_context_bytes"]) * self.manifest["margin"]
            have = self.reserved(root)
            report.append(
                f"{name}: bound {bound} B, needs {need:.0f} B with margin, reserved {have} B"
            )
            via = " > ".join(p.split("(")[0] for p in path[:12])
            self.assertLessEqual(need, have, f"{name} stack too small: {report[-1]}\n  via {via}")
        print("\n".join(report))

    def test_psram_stacks_reach_no_flash(self):
        """A task whose stack is in PSRAM must not run a flash operation: the cache (and with
        it PSRAM) is off while one runs. No path from its root reaches a flash entry; the
        indirect calls this can't follow are listed (psram_indirect_accepted), and a new one
        fails, so the list can't grow unnoticed. IDF's own assert covers them at run time
        (test_flash_ops_assert_stack_internal)."""
        entries = [re.compile(p) for p in self.manifest.get("flash_entries", [])]
        accepted_all = self.manifest.get("psram_indirect_accepted", {})
        failures = []
        for name, (root, _) in self.results.items():
            if not root.get("psram_stack"):
                continue
            self.assertTrue(entries, "psram_stack roots need flash_entries")
            seen = self.b.reach(root["symbol"])
            hits = sorted(n for n in seen if any(e.search(n) for e in entries))
            via = " > ".join(p.split("(")[0] for p in self.b.path_to(seen, hits[0])) if hits else ""
            self.assertEqual(hits, [], f"{name} (stack in PSRAM) reaches flash: {via}")
            holes = self.b.unresolved(seen)
            accepted = set(accepted_all.get(name, []))
            print(
                f"{name}: {len(seen)} functions reachable, none a flash entry; "
                f"{len(holes)} with indirect calls not followed"
            )
            for gone in sorted(accepted - holes):
                print(f"  {name}: no longer reached (can leave psram_indirect_accepted): {gone}")
            new = sorted(holes - accepted)
            if new:
                failures.append(
                    f"{name}: new indirect calls reachable from a PSRAM stack; check each reaches no flash, then "
                    f"add it to psram_indirect_accepted[{name!r}]:\n  " + "\n  ".join(new)
                )
        self.assertEqual(failures, [], "\n".join(failures))

    def test_flash_ops_assert_stack_internal(self):
        """IDF's flash-op entry asserts the caller's stack is in internal RAM; a build with the
        asserts compiled out (an sdkconfig change) would let a PSRAM stack crash at random."""
        spec = self.manifest.get("flash_op_assert")
        if not spec:
            self.skipTest("no flash_op_assert in this image's manifest")
        fn = self.b.f.get(spec["function"])
        self.assertIsNotNone(fn, f"{spec['function']} not in the ELF")
        self.assertIn(
            spec["calls"],
            fn["calls"] | fn["tails"],
            f"{spec['function']} no longer calls {spec['calls']}",
        )

    def test_dynamic_allocations_are_declared(self):
        undeclared = self.b.dyn_seen - set(self.manifest["dynamic_allocations"])
        self.assertEqual(undeclared, set(), "VLA/alloca reachable from a task without an allowance")

    def test_no_new_recursion(self):
        # By base name: a Rust generic's monomorphizations carry their address (" @addr"),
        # which moves from build to build.
        def base(names):
            return {n.split(" @")[0] for n in names}

        new = base(self.b.cycles) - base(self.manifest["accepted_cycles"])
        self.assertEqual(new, set(), "new recursion reachable from a task (unbounded stack)")


if __name__ == "__main__":
    unittest.main()
