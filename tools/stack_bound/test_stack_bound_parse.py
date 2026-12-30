"""stack_bound.parse on hand-written objdump: call edges to demangled names with
`<..>` in them, and same-named functions (Rust monomorphizations: `objdump -C`
drops the hashes) kept apart by address."""

import unittest

import stack_bound

DIS = """
42000000 <root>:
42000000:	addi	sp,sp,-16
42000004:	jal	42000100 <<foo::Bar as baz::Qux>::run>
42000008:	jal	42000200 <encode_len_delimited>
4200000c:	ret

42000100 <<foo::Bar as baz::Qux>::run>:
42000100:	addi	sp,sp,-512
42000104:	jal	42000300 <encode_len_delimited>
42000108:	ret

42000200 <encode_len_delimited>:
42000200:	addi	sp,sp,-32
42000204:	jal	42000400 <Outer::encode>
42000208:	ret

42000300 <encode_len_delimited>:
42000300:	addi	sp,sp,-48
42000304:	ret

42000400 <Outer::encode>:
42000400:	addi	sp,sp,-64
42000404:	jal	42000300 <encode_len_delimited>
42000408:	j	42000408 <Outer::encode+0x8>
"""


class ParseTest(unittest.TestCase):
    def setUp(self):
        self.f = stack_bound.parse(DIS)
        self.b = stack_bound.Bound(self.f, {})

    def test_template_named_callee_is_an_edge(self):
        self.assertIn("<foo::Bar as baz::Qux>::run", self.f["root"]["calls"])

    def test_same_named_functions_stay_apart(self):
        self.assertEqual(self.f["encode_len_delimited"]["frame"], 32)
        self.assertEqual(self.f["encode_len_delimited @42000300"]["frame"], 48)
        self.assertEqual(self.f["Outer::encode"]["calls"], {"encode_len_delimited @42000300"})

    def test_no_phantom_cycle_and_true_depth(self):
        # root 16 + run 512 + encode_len_delimited@300 48 (deeper than 32 + 64 + 48).
        self.assertEqual(self.b.depth("root")[0], 16 + 512 + 48)
        self.assertEqual(self.b.cycles, set())


# A PSRAM-stack root (reach / unresolved): one path to a flash entry through a tail jump, one
# indirect call a manifest edge resolves, one it doesn't.
REACH = """
42000000 <task>:
42000000:	addi	sp,sp,-32
42000004:	jal	42000100 <step>
42000008:	jal	42000200 <dispatch>
4200000c:	ret

42000100 <step>:
42000100:	addi	sp,sp,-16
42000104:	j	42000300 <save>

42000200 <dispatch>:
42000200:	addi	sp,sp,-16
42000204:	jalr	a5
42000208:	ret

42000300 <save>:
42000300:	addi	sp,sp,-16
42000304:	jal	42000400 <esp_flash_write>
42000308:	ret

42000400 <esp_flash_write>:
42000400:	addi	sp,sp,-16
42000404:	jalr	a4
42000408:	ret

42000500 <handler_a>:
42000500:	ret
"""


class ReachTest(unittest.TestCase):
    def test_reach_follows_calls_tails_and_resolved_indirect_edges(self):
        b = stack_bound.Bound(
            stack_bound.parse(REACH),
            {"indirect_edges": [{"callers": "^dispatch$", "callees": ["handler_a"]}]},
        )
        seen = b.reach("task")
        self.assertEqual(
            set(seen), {"task", "step", "save", "esp_flash_write", "dispatch", "handler_a"}
        )
        self.assertEqual(
            b.path_to(seen, "esp_flash_write"), ["task", "step", "save", "esp_flash_write"]
        )
        # dispatch's indirect call is resolved by the manifest; esp_flash_write's isn't.
        self.assertEqual(b.unresolved(seen), {"esp_flash_write"})

    def test_pruned_callees_are_not_reached(self):
        b = stack_bound.Bound(stack_bound.parse(REACH), {"noreturn": ["^save$"]})
        self.assertNotIn("esp_flash_write", b.reach("task"))


if __name__ == "__main__":
    unittest.main()
