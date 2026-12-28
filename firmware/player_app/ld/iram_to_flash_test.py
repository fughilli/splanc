"""The rewritten sections.ld differs from the SDK's ONLY by the listed moves:
every removed file token belongs to a rule, every rule's RAM placement lines are
gone, and no other line changed."""

import re
import unittest
from pathlib import Path

import iram_to_flash

HERE = Path(__file__).parent


def runfile(suffix):
    hits = [p for p in Path(".").rglob("sections.ld") if str(p).endswith(suffix)]
    assert hits, f"no runfile ending {suffix}"
    return hits[0].read_text()


class RewriteTest(unittest.TestCase):
    def setUp(self):
        self.sdk = runfile("sdk/esp32c6/ld/sections.ld")
        self.ours = runfile("player_app/ld/esp32c6/sections.ld")
        self.rules = iram_to_flash.parse_rules((HERE / "esp32c6_iram_to_flash.txt").read_text())

    def test_only_listed_files_move(self):
        tok = lambda s: re.findall(r"\*lib[^\s()]+", s)  # noqa: E731
        removed = set(tok(self.sdk)) - set(tok(self.ours))
        for t in removed:
            lib = t[1:].split(":", 1)[0]
            self.assertTrue(
                any(r[0].split(":", 1)[0] == lib for r in self.rules),
                f"{t} moved but no rule lists it",
            )
        # The only additions are the per-object carve-outs (rule kind 3): their
        # EXCLUDE_FILE entries + explicit flash statements.
        added = set(tok(self.ours)) - set(tok(self.sdk))
        carved = {"*" + r[0] + ".*" for r in self.rules if ":" in r[0] and r[1]}
        # ...and the file-qualified `rodata-first:` statements (rule kind 7), as written.
        carved |= {t for r in self.rules if r[0] == "rodata-first:" for t in tok(" ".join(r[1]))}
        self.assertLessEqual(added, carved, "the rewrite must only move listed sections")

    def test_ram_placement_lines_are_gone(self):
        for line in self.ours.splitlines():
            s = line.strip()
            for spec, secs in self.rules:
                if s.startswith("*" + spec.split(":")[0]) and "EXCLUDE_FILE" not in s:
                    if ":" in spec and not s.startswith("*" + spec + "."):
                        continue
                    if secs and not any(x in s for x in secs):
                        continue
                    # Allowed only outside the RAM sections; re-run the rewrite to
                    # confirm it would not drop it again (idempotence).
                    _, hits = iram_to_flash.rewrite(line + "\n", [(spec, secs)])
                    self.assertEqual(sum(hits.values()), 0, line)

    def test_idempotent(self):
        again, _ = iram_to_flash.rewrite(self.ours, self.rules)
        self.assertEqual(again, self.ours)

    def test_line_count_changes_only_by_deleted_placements(self):
        _, hits = iram_to_flash.rewrite(self.sdk, self.rules)
        self.assertLess(
            len(self.sdk.splitlines()) - len(self.ours.splitlines()), sum(hits.values()) + 1
        )

    def test_iram_pins_land_in_iram0_text(self):
        # Rule kind 4: each `iram:` rule is one `*(...)` statement inside
        # .iram0.text (right after `*(.iram1 .iram1.*)`), i.e. before the flash
        # catch-alls in script order, and nowhere else.
        pins = [r for r in self.rules if r[0] == "iram:"]
        self.assertTrue(pins)
        lines = self.ours.splitlines()
        iram = next(i for i, ln in enumerate(lines) if ln.strip().startswith(".iram0.text"))
        flash = next(i for i, ln in enumerate(lines) if ln.strip().startswith(".flash.text"))
        for _, secs in pins:
            stmt = "*(" + " ".join(secs) + ")"
            at = [i for i, ln in enumerate(lines) if ln.strip() == stmt]
            self.assertEqual(len(at), 1, stmt)
            self.assertTrue(iram < at[0] < flash, stmt)
            self.assertEqual(lines[at[0] - 1].strip(), "*(.iram1 .iram1.*)")

    def test_flash_first_pins_open_flash_text(self):
        # Rule kind 5: each `flash-first:` rule is one `*(...)` statement; together, in
        # rule order, they open .flash.text, so the per-frame render path's flash
        # address doesn't depend on how much app code precedes it in link order.
        pins = [r for r in self.rules if r[0] == "flash-first:"]
        self.assertTrue(pins)
        lines = self.ours.splitlines()
        flash = next(i for i, ln in enumerate(lines) if ln.strip().startswith(".flash.text"))
        # After `_text_start` (and `_instruction_reserved_start` before it): code ahead of
        # those is outside the text range the MMU driver keeps mapped.
        body = next(i for i in range(flash, len(lines)) if iram_to_flash.TEXT_START.match(lines[i]))
        self.assertTrue(
            any("_instruction_reserved_start" in lines[i] for i in range(flash, body)),
            "_instruction_reserved_start must precede the pins",
        )
        for k, (_, secs) in enumerate(pins):
            stmt = "*(" + " ".join(secs) + ")"
            at = [i for i, ln in enumerate(lines) if ln.strip() == stmt]
            self.assertEqual(len(at), 1, stmt)
            self.assertEqual(
                at[0], body + 1 + k, "the pins must open .flash.text's code, in rule order"
            )
        # render_task: render_once is inlined into it (#674), so both are named.
        for sec in ("render_once", "render_task", "lm_fx_update", "ledmapper_fx_vm2Vm"):
            self.assertTrue(any(sec in x for _, secs in pins for x in secs), sec)

    def test_rtc_first_pins_open_rtc_noinit(self):
        # Rule kind 6: each `rtc-first:` rule is one `*(...)` statement right after
        # `_rtc_noinit_start`, ahead of the SDK's `*(.rtc_noinit .rtc_noinit.*)` catch-all, so
        # the loader-kept records sit at the start of the block (tests/test_rtc_keep.py).
        pins = [r for r in self.rules if r[0] == "rtc-first:"]
        self.assertTrue(pins)
        lines = self.ours.splitlines()
        start = next(i for i, ln in enumerate(lines) if iram_to_flash.RTC_NOINIT_START.match(ln))
        catch_all = next(
            i for i, ln in enumerate(lines) if ln.strip() == "*(.rtc_noinit .rtc_noinit.*)"
        )
        for k, (_, secs) in enumerate(pins):
            stmt = "*(" + " ".join(secs) + ")"
            self.assertEqual(
                [i for i, ln in enumerate(lines) if ln.strip() == stmt], [start + 1 + k], stmt
            )
        self.assertEqual(catch_all, start + 1 + len(pins))

    def test_rodata_pins_open_flash_rodata(self):
        # Rule kind 7: the `rodata-first:` statements follow `_flash_rodata_start`, in rule
        # order, ahead of the catch-all that would otherwise take their sections.
        pins = [r for r in self.rules if r[0] == "rodata-first:"]
        self.assertTrue(pins)
        lines = [ln.strip() for ln in self.ours.splitlines()]
        start = lines.index("_flash_rodata_start = ABSOLUTE(.);")
        for k, (_, secs) in enumerate(pins):
            self.assertEqual(lines[start + 1 + k], iram_to_flash.rodata_statement(secs).strip())
        # ...then the pinned functions' own tables, and the marker frame_path_pinned_test reads
        # the pinned block's end from.
        derived = iram_to_flash.frame_rodata_statement(self.rules)
        self.assertIn(".rodata._ZL11render_taskPv", derived)
        self.assertEqual(lines[start + 1 + len(pins)], derived.strip())
        self.assertEqual(lines[start + 2 + len(pins)], iram_to_flash.RODATA_PINNED_END.strip())

    def test_frame_rodata_follows_the_text_pins(self):
        rules = [
            ("flash-first:", (".text.lm_fx_update", ".text.unlikely._ZN3foo*")),
            ("iram:", (".text.x",)),
        ]
        st = iram_to_flash.frame_rodata_statement(rules)
        for g in (
            ".rodata.lm_fx_update",
            ".rodata.unlikely.lm_fx_update",
            ".rodata..Lswitch.table.lm_fx_update",
            ".rodata..Lswitch.table.lm_fx_update.*",
            ".rodata._ZN3foo*",
            ".rodata..Lswitch.table._ZN3foo*",
        ):
            self.assertIn(g + " ", st.replace(")", " )"))
        self.assertNotIn(".rodata.x", st)
        self.assertIsNone(iram_to_flash.frame_rodata_statement([("iram:", (".text.x",))]))

    def test_rtc_last_closes_rtc_noinit(self):
        # Rule kind 8: each `rtc-last:` rule is one `*(...)` statement after the SDK's
        # catch-all, before `. = ALIGN(4); _rtc_noinit_end`, and its sections don't match the
        # catch-all (else the catch-all would place them first).
        pins = [r for r in self.rules if r[0] == "rtc-last:"]
        self.assertTrue(pins)
        lines = self.ours.splitlines()
        catch_all = next(
            i for i, ln in enumerate(lines) if ln.strip() == "*(.rtc_noinit .rtc_noinit.*)"
        )
        end = next(i for i, ln in enumerate(lines) if iram_to_flash.RTC_NOINIT_END.match(ln))
        self.assertEqual(lines[end - 1].strip(), ". = ALIGN(4);")
        for k, (_, secs) in enumerate(pins):
            for sec in secs:
                self.assertFalse(sec.startswith(".rtc_noinit."), sec)
            stmt = "*(" + " ".join(secs) + ")"
            at = [i for i, ln in enumerate(lines) if ln.strip() == stmt]
            self.assertEqual(len(at), 1, stmt)
            self.assertTrue(catch_all < at[0] < end - 1, stmt)


if __name__ == "__main__":
    unittest.main()
