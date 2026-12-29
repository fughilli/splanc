"""The start check of the board tests (pi/hitl/harness/import_main.py)."""

import os
import subprocess
import sys
import textwrap
from pathlib import Path

import hitl_client
import pytest

HARNESS = Path(hitl_client.__file__).parent


def start(tmp_path, source: str, *args: str, **env: str) -> subprocess.CompletedProcess:
    """Run the check on a board test with this source."""
    (tmp_path / "some_test.py").write_text(source)
    path = os.pathsep.join([str(tmp_path), str(HARNESS), *filter(None, sys.path)])
    return subprocess.run(
        [sys.executable, str(HARNESS / "import_main.py"), "some_test", *args],
        capture_output=True,
        text=True,
        timeout=60,
        env={**os.environ, "PYTHONPATH": path, **env},
    )


RESERVE = textwrap.dedent(
    """
    import hitl_client
    try:
        with hitl_client.Reservation(sku="esp32c6"):
            pass
    except BaseException:
        raise SystemExit("swallowed")
"""
)


def test_passes_where_the_test_asks_for_a_board(tmp_path):
    r = start(tmp_path, RESERVE)
    assert (r.returncode, "asked for a board" in r.stdout) == (0, True), r.stderr


def test_a_server_only_a_developer_has_does_not_help(tmp_path):
    """Train #2290: the test wanted --server or HITL_SERVER, and CI gives neither."""
    source = textwrap.dedent(
        """
        import argparse, os
        p = argparse.ArgumentParser()
        p.add_argument("--server", default=os.environ.get("HITL_SERVER"))
        if not p.parse_args().server:
            raise SystemExit("--server (or HITL_SERVER) is required")
    """
    )
    r = start(tmp_path, source + RESERVE, HITL_SERVER="http://rig:8087")
    assert r.returncode == 1
    assert "--server (or HITL_SERVER) is required" in r.stdout


def test_an_argument_the_test_does_not_know_fails(tmp_path):
    source = textwrap.dedent(
        """
        import argparse
        argparse.ArgumentParser().parse_args()
    """
    )
    r = start(tmp_path, source + RESERVE, "--gate")
    assert r.returncode == 1
    assert "unrecognized arguments: --gate" in r.stderr


@pytest.mark.parametrize("source", ["import no_such_module", "undefined()", "pass"])
def test_an_error_or_an_end_before_the_board_fails(tmp_path, source):
    assert start(tmp_path, source).returncode == 1


def test_missing_data_is_not_a_failure_but_a_missing_name_after_it_is(tmp_path):
    read = "import json, sys\ntext = open(sys.argv[1]).read()\n"
    r = start(tmp_path, read + "json.loads(text)", "HITL_START_CHECK_FILE")
    assert (r.returncode, "data files" in r.stdout) == (0, True), r.stderr
    assert start(tmp_path, read + "undefined()", "HITL_START_CHECK_FILE").returncode == 1
