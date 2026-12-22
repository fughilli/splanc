"""Static check of the HITL rig deploy keys (D-938 T3): PR-47, RISK-14.

PR-47 requires per-host rig keys instead of one key for every rig: a leaked
deploy key should open one rig, not the fleet. This reads the rig deploy
configuration as committed and works out which key deploys each rig host:

  * the rig hosts are the ones the fleet catalog keys by USB port
    (pi/hitl/reserve/catalog.json `discovery.port_names`), plus every
    sbc_application in pi/hitl/BUILD.bazel whose baked hostname is a real host
    rather than the shared `hitl-rig` config name;
  * the key a deploy uses is sbc-deploy's rule (its pinned
    deploy/scripts/sbc_deploy.sh): `$SECRETS/deploy_key`, where `$SECRETS` is
    `<flake>/../secrets` unless overridden per invocation. Nothing in that rule
    or in the BUILD names the host, so every rig deployed from one flake shares
    one key.

The assertions: every rig host has a deploy key, and no key deploys two rig
hosts. The second fails today: every rig is deployed from the pi/hitl flake
with pi/secrets/deploy_key. It is marked a strict expected failure until
per-host keys exist (MIT-14). Creating keys is the owner's call (constitution
section 5), so this test only measures. When per-host keys land, the marker
turns into a failure and must be removed.
"""

from __future__ import annotations

import json
import os
import posixpath
import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.requirements("PR-47", level="inspection")

GENERIC_CONFIG_NAMES = {"hitl-rig"}  # the baked nixosConfigurations name, not a host


def _path(env_key: str) -> Path:
    rel = os.environ[env_key]
    try:
        from python.runfiles import runfiles

        p = runfiles.Create().Rlocation(rel)
        if p and os.path.exists(p):
            return Path(p)
    except ImportError:
        pass
    return Path(rel)


_APP = re.compile(r"(?ms)^sbc_application\(\n(.*?)^\)")
_ATTR = re.compile(r'(?m)^\s+(name|flake|hostname)\s*=\s*"([^"]*)"')


def sbc_applications(build: str) -> list[dict[str, str]]:
    """name/flake/hostname of each sbc_application target in a BUILD file."""
    return [dict(_ATTR.findall(m.group(1))) for m in _APP.finditer(build)]


def key_rule(script: str) -> tuple[str, bool]:
    """(the secrets dir relative to the flake, whether the key path names the host)
    from sbc_deploy.sh's key_paths/secrets_dir."""
    m = re.search(r'echo "\$\(repo_root\)/\$\{FLAKE_SUBDIR%/\}/([^"]*)"', script)
    assert m, "sbc_deploy.sh secrets_dir() no longer resolves <flake>/<dir>: re-read the rule"
    priv = re.search(r'(?m)^\s*PRIV="\$SECRETS/([^"]*)"', script)
    assert priv, "sbc_deploy.sh key_paths() no longer sets PRIV=$SECRETS/...: re-read the rule"
    per_host = bool(re.search(r"HOST|TARGET", priv.group(1), re.I))
    return posixpath.join(m.group(1), priv.group(1)), per_host


def deploy_keys(build: str, catalog: dict, script: str) -> dict[str, set[str]]:
    """{rig host -> the deploy key(s) that can deploy it}."""
    rel, per_host = key_rule(script)
    apps = sbc_applications(build)
    rigs = sorted(((catalog.get("discovery") or {}).get("port_names") or {}).keys())
    hosts: dict[str, list[dict]] = {h: [] for h in rigs}
    for app in apps:
        hn = app.get("hostname", "")
        if hn and hn not in GENERIC_CONFIG_NAMES:
            hosts.setdefault(hn, []).append(app)  # a host with its own config
    shared = [a for a in apps if a.get("hostname") in GENERIC_CONFIG_NAMES]
    for h in rigs:
        hosts[h].extend(shared)  # any of the shared-config targets deploys these
    out = {}
    for h, by in sorted(hosts.items()):
        keys = set()
        for app in by:
            key = posixpath.normpath(posixpath.join(app["flake"], rel))
            keys.add(f"{key}[{h}]" if per_host else key)
        out[h] = keys
    return out


@pytest.fixture(scope="module")
def keys() -> dict[str, set[str]]:
    return deploy_keys(
        _path("HITL_BUILD").read_text(),
        json.loads(_path("HITL_CATALOG").read_text()),
        _path("SBC_DEPLOY_SH").read_text(),
    )


def test_the_rig_inventory_is_found(keys):
    # The catalog keys the Pi rigs by port; amd-rig has its own config. A parse
    # that finds fewer would make the checks below vacuous.
    assert len(keys) >= 3, keys
    assert "amd-rig" in keys


def test_every_rig_host_has_a_deploy_key(keys):
    missing = sorted(h for h, k in keys.items() if not k)
    assert not missing, f"rig hosts no deploy target covers: {missing}"


@pytest.mark.xfail(
    strict=True,
    reason=(
        "PR-47 acceptance criterion (MIT-14, RISK-14): per-host rig keys instead of "
        "one key for every rig. Today every rig is deployed from the pi/hitl flake "
        "with pi/secrets/deploy_key. Keys are the owner's call (constitution section "
        "5); remove this marker when per-host keys land."
    ),
)
def test_no_deploy_key_deploys_two_rig_hosts(keys):
    hosts_of: dict[str, list[str]] = {}
    for h, ks in keys.items():
        for k in ks:
            hosts_of.setdefault(k, []).append(h)
    shared = {k: sorted(hs) for k, hs in hosts_of.items() if len(hs) > 1}
    assert not shared, f"deploy keys shared across rig hosts: {shared}"


# --- the reader itself, on fixed inputs --------------------------------------

_BUILD = """
sbc_application(
    name = "rig",
    flake = "pi/hitl",
    hostname = "hitl-rig",
)

sbc_application(
    name = "sdr",
    flake = "pi/hitl",
    hostname = "amd-rig",
)
"""
_CATALOG = {"discovery": {"port_names": {"rig-a": {}, "rig-b": {}}}}
_SCRIPT = """
secrets_dir() {
    echo "$(repo_root)/${FLAKE_SUBDIR%/}/../secrets"
}
key_paths() {
  PRIV="$SECRETS/deploy_key"
}
"""


def test_reader_finds_one_shared_key_for_a_shared_flake():
    assert deploy_keys(_BUILD, _CATALOG, _SCRIPT) == {
        "amd-rig": {"pi/secrets/deploy_key"},
        "rig-a": {"pi/secrets/deploy_key"},
        "rig-b": {"pi/secrets/deploy_key"},
    }


def test_reader_sees_a_per_host_key_rule():
    per_host = _SCRIPT.replace('"$SECRETS/deploy_key"', '"$SECRETS/deploy_key.$TARGET_HOST"')
    got = deploy_keys(_BUILD, _CATALOG, per_host)
    assert got["rig-a"] == {"pi/secrets/deploy_key.$TARGET_HOST[rig-a]"}
    assert len({k for ks in got.values() for k in ks}) == 3
