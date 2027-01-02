"""mesh_group_expect: which selected targets the mesh group broker serves."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "ci"))
import mesh_group_expect as mge  # noqa: E402

RULE = """
  name = "mesh_scene",
  srcs = ["//pi/hitl/harness:hitl_led_capture.py", "//pi/hitl/harness:hitl_mesh_scene.py"],
"""


def test_src_files_are_the_harness_files():
    assert mge.src_files(RULE) == ["hitl_led_capture.py", "hitl_mesh_scene.py"]


def test_a_test_reaching_acquire_gang_through_any_source_counts():
    assert mge.uses_groups(["x = 1", "boards = acquire_gang(stack, units)"])


def test_no_acquire_gang_no_group():
    assert not mge.uses_groups(["Reservation(sku='esp32c6')"])


def test_another_chip_books_as_today():
    # The broker serves only esp32c6 (the C5 5 GHz test books its own boards).
    assert not mge.uses_groups(['acquire_gang(stack, units, sku="esp32c5")'])


def test_the_build_output_is_split_per_rule():
    out = (
        '# /x/BUILD.bazel:1:8\npy_test(\n  name = "a",\n  srcs = ["//pi/hitl/harness:a.py"],\n)\n'
        '# /x/BUILD.bazel:9:8\npy_test(\n  name = "b",\n  srcs = ["//pi/hitl/harness:b.py"],\n)\n'
    )
    names = [mge.NAME.search(b).group(1) for b in mge.RULE.findall(out)]
    assert names == ["a", "b"]
