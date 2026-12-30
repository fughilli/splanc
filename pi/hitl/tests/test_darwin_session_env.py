"""The Mac (nix-darwin) reservation session's tools: PATH + the harness python.

A Mac reservation is an ssh login as the `hitl` user, and macOS sshd hands it only
/usr/bin:/bin:/usr/sbin:/sbin. Without the nix toolbox on PATH `python3` is Apple's
CLT python (no pyserial) and `mac_dut.py flash` fails; without esptool in the
harness python the release-time DUT park fails "No module named esptool" (both seen
on mac-mini, 2026-12-21). nix-darwin can't be evaluated in the container, so this
pins the module's text, and runs its ~/.ssh/environment rewrite on a temp file.
"""

import re
import subprocess
from pathlib import Path


def _hitl_file(relpath):
    """Locate a //pi/hitl file under Bazel runfiles or in a source checkout."""
    try:
        from python.runfiles import runfiles as _rf  # Bazel-provided

        r = _rf.Create()
        if r:
            p = r.Rlocation("_main/pi/hitl/" + relpath)
            if p and Path(p).is_file():
                return Path(p)
    except Exception:  # noqa: BLE001 - offline (no runfiles): fall back to the source tree
        pass
    for base in Path(__file__).absolute().parents:
        cand = base / "pi" / "hitl" / relpath
        if cand.is_file():
            return cand
    raise FileNotFoundError(relpath)


def _module():
    return _hitl_file("nix/hitl-darwin.nix").read_text()


def _session_path(text):
    m = re.search(r'^\s*sessionPath = "([^"]+)";', text, re.M)
    assert m, "sessionPath missing from hitl-darwin.nix"
    return m.group(1)


def test_session_path_has_the_nix_toolbox():
    path = _session_path(_module()).split(":")
    # The system profile first, so its python3/esptool.py win over Apple's /usr/bin.
    assert path[0] == "/run/current-system/sw/bin"
    assert path.index("/run/current-system/sw/bin") < path.index("/usr/bin")


def test_harness_python_has_pyserial_and_esptool():
    text = _module()
    m = re.search(r"pyEnv = pkgs\.python3\.withPackages \(ps: with ps; \[(.*?)\]\);", text, re.S)
    assert m, "pyEnv definition not found"
    body = m.group(1)
    assert re.search(r"\bpyserial\b", body)
    assert re.search(r"\bwebsockets\b", body)
    assert re.search(r"\besptool\b", body)


def test_pyenv_is_the_only_esptool_in_system_packages():
    text = _module()
    m = re.search(r"environment\.systemPackages = with pkgs; \[(.*?)\];", text, re.S)
    assert m, "systemPackages not found"
    pkgs = [ln.split("#")[0].strip() for ln in m.group(1).splitlines()]
    assert "pyEnv" in pkgs
    # pkgs.esptool's bin/esptool.py would collide with pyEnv's in the system profile.
    assert "esptool" not in pkgs


def _env_rewrite(text, home):
    """The activation script's ~/.ssh/environment rewrite, runnable on Linux."""
    m = re.search(r"^ *hitl_env=.*?^ *(?:/bin/)?rm -f \"\$hitl_want\"\n", text, re.M | re.S)
    assert m, "session env rewrite missing from the activation script"
    sh = m.group(0)
    sh = sh.replace("/Users/${daemonUser}", str(home))
    sh = sh.replace("${sessionPath}", _session_path(text))
    sh = re.sub(r"/(?:usr/)?bin/(\w+)", r"\1", sh)
    assert "${" not in sh, sh
    return sh


def _run(sh):
    subprocess.run(["bash", "-euc", sh], check=True, capture_output=True)


def test_activation_pins_path_and_keeps_other_lines(tmp_path):
    text = _module()
    (tmp_path / ".ssh").mkdir()
    env = tmp_path / ".ssh" / "environment"
    env.write_text("HITL_WIFI_SSID=bench\nPATH=/usr/bin:/bin\nHITL_WIFI_PASS=secret\n")
    sh = _env_rewrite(text, tmp_path)
    _run(sh)
    want = "PATH=%s\nHITL_WIFI_SSID=bench\nHITL_WIFI_PASS=secret\n" % _session_path(text)
    assert env.read_text() == want
    assert env.stat().st_mode & 0o777 == 0o600
    _run(sh)  # idempotent
    assert env.read_text() == want


def test_activation_creates_a_missing_env_file(tmp_path):
    text = _module()
    (tmp_path / ".ssh").mkdir()
    _run(_env_rewrite(text, tmp_path))
    assert (tmp_path / ".ssh" / "environment").read_text() == "PATH=%s\n" % _session_path(text)
