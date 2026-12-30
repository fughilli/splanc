"""Build-profile round trip for `bazel run //pi/hitl:update` (and :hitl_sdr.update).

sbc-deploy's update restores the build-affecting SBC_* flags from what the RUNNING
rig was built with: the closure's /etc/sbc/build-profile (nix/build-profile.nix),
or, for a rig deployed before that record existed, the running_caps_cmd probes in
//pi/hitl:running_caps.bzl. This pins both halves:

* every SBC_* knob a nix module reads is recorded in hitl.buildProfile (else a
  plain :update silently drops it -- the hitl-rig-3 SBC_AP_DONGLE regression),
  and the probes only emit recorded keys;
* the probes infer the right flags from fixture trees shaped like the real rigs
  (rig-3: dongle AP on ap0 + serialized flash; rig-1/2: onboard wlan0; amd-rig).
"""

import re
import subprocess
from pathlib import Path

import pytest

# Read by sbc-deploy itself (board / identity), not app capability knobs.
_FRAMEWORK_KEYS = {"SBC_BOARD", "SBC_BOARD_FAMILY", "SBC_HOSTNAME_OVERRIDE"}
_NIX_FILES = (
    "flake.nix",
    "nix/hitl-app.nix",
    "nix/hitl-amd-ap.nix",
    "nix/hitl-sdr.nix",
    "nix/hitl-phone-daemon.nix",
)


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


def _probes():
    ns = {}
    exec(_hitl_file("running_caps.bzl").read_text(), ns)  # plain string constants only
    return ns["HITL_PI_RUNNING_CAPS"], ns["HITL_SDR_RUNNING_CAPS"]


def _env_keys(text):
    return set(re.findall(r'builtins\.getEnv\s+"(SBC_[A-Z0-9_]+)"', text))


def _recorded_keys(text):
    keys = set()
    for block in re.findall(r"hitl\.buildProfile\s*=\s*\{(.*?)\};", text, re.S):
        keys |= set(re.findall(r"^\s*(SBC_[A-Z0-9_]+)\s*=", block, re.M))
    return keys


def _run(probe, root):
    out = subprocess.run(
        ["sh", "-c", probe],
        env={"SBC_PROBE_ROOT": str(root), "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    return dict(line.split("=", 1) for line in out.splitlines() if line)


def _write(root, rel, text):
    p = Path(root) / rel.lstrip("/")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


# --- every env knob is recorded -------------------------------------------------


@pytest.mark.parametrize(
    "module,family",
    [("nix/hitl-app.nix", "pi"), ("nix/hitl-amd-ap.nix", "sdr")],
)
def test_module_records_every_env_knob_it_reads(module, family):
    text = _hitl_file(module).read_text()
    read = _env_keys(text) - _FRAMEWORK_KEYS
    assert read, f"{module} reads no SBC_* knobs? (regex drift)"
    assert read == _recorded_keys(text), (
        f"{module}: every SBC_* flag read via builtins.getEnv must be in hitl.buildProfile "
        "(and vice versa), or :update will not carry it"
    )


def test_no_other_module_reads_an_unrecorded_knob():
    recorded = set()
    read = set()
    for rel in _NIX_FILES:
        text = _hitl_file(rel).read_text()
        recorded |= _recorded_keys(text)
        read |= _env_keys(text)
    assert read - _FRAMEWORK_KEYS - recorded == set()


def test_probes_only_emit_recorded_keys():
    pi, sdr = _probes()
    pi_keys = set(re.findall(r"echo \"?(SBC_[A-Z0-9_]+)=", pi))
    sdr_keys = set(re.findall(r"echo \"?(SBC_[A-Z0-9_]+)=", sdr))
    assert pi_keys == _recorded_keys(_hitl_file("nix/hitl-app.nix").read_text())
    assert sdr_keys == _recorded_keys(_hitl_file("nix/hitl-amd-ap.nix").read_text())


def test_build_profile_module_renders_etc_file():
    text = _hitl_file("nix/build-profile.nix").read_text()
    assert 'environment.etc."sbc/build-profile"' in text


# --- the Pi probe against rig-shaped fixtures -----------------------------------

_UNIT = "/etc/systemd/system/hitl-manager.service"
_NM = "/run/NetworkManager/system-connections/hitl-ap.nmconnection"
_BCAST = "/etc/NetworkManager/dnsmasq-shared.d/hitl-broadcast-dhcp.conf"


def _pi_rig(root, iface, flash_lock, pmf=False, broadcast=True):
    exec_start = (
        "ExecStart=/nix/store/x-hitl-reserve/bin/hitl-reserved --discover "
        f"--wifi-iface {iface} --wifi-leases /var/lib/NetworkManager/dnsmasq-{iface}.leases "
        "--mount /run/hitl-provision:/run/hitl/provision-lock --mount /run/hitl-ap-lock:/run/hitl/ap-lock"
        + (" --mount /run/hitl-flash:/run/hitl/flash-lock" if flash_lock else "")
    )
    _write(root, _UNIT, "[Service]\n" + exec_start + "\n")
    _write(
        root,
        _NM,
        "[wifi-security]\ngroup=ccmp\n"
        + ("pmf=2\n" if pmf else "")
        + f"[connection]\ninterface-name={iface}\n",
    )
    if broadcast:
        _write(root, _BCAST, "dhcp-broadcast\n")


def test_pi_probe_rig3_dongle_ap_and_serialized_flash(tmp_path):
    """hitl-rig-3 (Pi 3B+) as deployed for #777: AP on the ap0 dongle, flash lock."""
    _pi_rig(tmp_path, "ap0", flash_lock=True)
    assert _run(_probes()[0], tmp_path) == {
        "SBC_AP_DONGLE": "1",
        "SBC_SERIALIZE_FLASH": "1",
        "SBC_AP_LENIENT": "0",
        "SBC_AP_PMF": "0",
    }


def test_pi_probe_rig1_onboard_ap(tmp_path):
    _pi_rig(tmp_path, "wlan0", flash_lock=False)
    assert _run(_probes()[0], tmp_path) == {
        "SBC_AP_DONGLE": "0",
        "SBC_SERIALIZE_FLASH": "0",
        "SBC_AP_LENIENT": "0",
        "SBC_AP_PMF": "0",
    }


def test_pi_probe_pmf_and_no_broadcast_dropin(tmp_path):
    # A missing broadcast drop-in is ambiguous (pre-knob image), so LENIENT is not reported.
    _pi_rig(tmp_path, "wlan0", flash_lock=False, pmf=True, broadcast=False)
    got = _run(_probes()[0], tmp_path)
    assert got["SBC_AP_PMF"] == "1"
    assert "SBC_AP_LENIENT" not in got


def test_pi_probe_silent_on_non_hitl_system(tmp_path):
    assert _run(_probes()[0], tmp_path) == {}


# --- the amd-rig probe ----------------------------------------------------------


def _amd_rig(root, rekey=None, broadcast=True):
    h = "/nix/store/0rvb-amd-ap-hostapd.conf"
    d = "/nix/store/w06q-amd-ap-dnsmasq.conf"
    _write(
        root,
        "/etc/systemd/system/amd-ap.service",
        f"ExecStart=/nix/store/y-hostapd/bin/hostapd {h}\n",
    )
    _write(
        root,
        "/etc/systemd/system/amd-ap-dnsmasq.service",
        f"ExecStart=/nix/store/z-dnsmasq/bin/dnsmasq -k -C {d}\n",
    )
    _write(root, h, "interface=wlp1s0\nwpa=2\n" + (f"wpa_group_rekey={rekey}\n" if rekey else ""))
    _write(root, d, "interface=wlp1s0\n" + ("dhcp-broadcast\n" if broadcast else ""))


def test_sdr_probe_defaults(tmp_path):
    _amd_rig(tmp_path)
    assert _run(_probes()[1], tmp_path) == {"SBC_AP_REKEY": "0", "SBC_AP_LENIENT": "0"}


def test_sdr_probe_rekey_and_lenient(tmp_path):
    _amd_rig(tmp_path, rekey=600, broadcast=False)
    assert _run(_probes()[1], tmp_path) == {"SBC_AP_REKEY": "600", "SBC_AP_LENIENT": "1"}


def test_sdr_probe_silent_on_pi(tmp_path):
    _pi_rig(tmp_path, "ap0", flash_lock=True)
    assert _run(_probes()[1], tmp_path) == {}
