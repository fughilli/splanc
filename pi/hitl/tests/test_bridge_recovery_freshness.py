"""The bridge recovery netboot's freshness check, and the seed script's ssh handling."""

import hashlib
import json
import os
import stat
import subprocess
from pathlib import Path

import pytest
from bridge_recovery_freshness import DAY, SERVICES, RigState, judge, parse_rig_probe

UP = {u: "active" for u in SERVICES}
T0 = 1_797_800_000.0


def seeded(rev="b042763", **over):
    kw = dict(payload=True, image=True, services=dict(UP), meta={"rev": rev} if rev else None)
    kw.update(over)
    return RigState(**kw)


def times(**revs):
    return lambda rev: revs.get(rev)


def test_current_image_is_ok():
    v = judge(seeded(), "5b7dc58", times(b042763=T0, **{"5b7dc58": T0 + 2 * DAY}))
    assert v.ok and v.line.startswith("OK golden b042763 vs bridge 5b7dc58, 2.0 d")


def test_golden_older_than_the_limit_is_stale():
    v = judge(seeded(), "5b7dc58", times(b042763=T0, **{"5b7dc58": T0 + 9 * DAY}), max_days=7)
    assert not v.ok and v.line.startswith("RECOVERY-STALE ") and "9.0 d older" in v.line


def test_bridge_behind_the_golden_is_fine():
    # e.g. the bridge was rolled back to an older system: recovery is not stale.
    v = judge(seeded(), "aaaaaaa", times(b042763=T0, aaaaaaa=T0 - 30 * DAY))
    assert v.ok


@pytest.mark.parametrize(
    "rig, tag",
    [
        (RigState(False, False, dict(UP), None), "RECOVERY-UNSEEDED"),
        (seeded(image=False), "RECOVERY-UNSEEDED"),
        (seeded(services={SERVICES[0]: "active", SERVICES[1]: "inactive"}), "RECOVERY-DOWN"),
        (seeded(rev=None), "RECOVERY-STALE"),  # seeded before golden.meta.json existed
    ],
)
def test_unseeded_down_or_unrecorded_is_flagged(rig, tag):
    v = judge(rig, "5b7dc58", times(b042763=T0, **{"5b7dc58": T0}))
    assert not v.ok and v.line.startswith(tag + " ")


def test_unknown_revs_are_flagged_not_passed():
    assert judge(seeded(), None, times(b042763=T0)).line.startswith("RECOVERY-UNKNOWN")
    v = judge(seeded(), "5b7dc58", times(b042763=T0))
    assert not v.ok and "bridge 5b7dc58" in v.line


def test_parse_rig_probe():
    out = (
        "payload=1\nimage=1\nhitl-bridge-netboot=active\nhitl-bridge-recovery-http=inactive\n"
        'meta={"rev": "b042763", "image": "x.img.zst"}\n'
    )
    s = parse_rig_probe(out)
    assert s.payload and s.image and s.meta == {"rev": "b042763", "image": "x.img.zst"}
    assert s.services == {"hitl-bridge-netboot": "active", "hitl-bridge-recovery-http": "inactive"}
    assert parse_rig_probe("payload=0\nimage=0\nmeta=\n") == RigState(
        False, False, {u: "missing" for u in SERVICES}, None
    )


# --- seed-bridge-recovery.sh: ssh/scp arguments ---------------------------------------

_SCRIPT_REL = "pi/hitl/scripts/seed-bridge-recovery.sh"


def _script():
    try:
        from python.runfiles import runfiles as _rf

        r = _rf.Create()
        p = r and r.Rlocation("_main/" + _SCRIPT_REL)
        if p and Path(p).is_file():
            return Path(p)
    except Exception:  # noqa: BLE001 - no runfiles: the source tree
        pass
    for base in Path(__file__).absolute().parents:
        if (base / _SCRIPT_REL).is_file():
            return base / _SCRIPT_REL
    pytest.fail(f"{_SCRIPT_REL} not found (BUILD data)")


@pytest.fixture
def seed_env(tmp_path):
    """Fake ssh/scp on PATH that log their argv (one arg per line, NUL-separated
    calls), and a golden image + sum named like the CI artifact."""
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    log = tmp_path / "calls.log"
    for tool in ("ssh", "scp"):
        f = bin_ / tool
        f.write_text(
            "#!/usr/bin/env bash\n"
            f'{{ echo "{tool}"; for a in "$@"; do printf "[%s]\\n" "$a"; done; echo; }} >> "{log}"\n'
            'case "$*" in *nix-store*) echo /var/lib/hitl-bridge-recovery/payload/bootcode.bin;; '
            "*is-active*) echo active; echo active;; esac\n"
        )
        f.chmod(f.stat().st_mode | stat.S_IEXEC)
    img = tmp_path / "splanc-bridge-pi3-hitl-0.0.0-dev.gb0427636.img.zst"
    img.write_bytes(b"golden")
    h = hashlib.sha256(b"golden").hexdigest()
    (tmp_path / (img.name + ".sha256")).write_text(f"{h}  {img.name}\n")
    key = tmp_path / "deploy_key"
    key.write_text("k")
    env = {
        "PATH": f"{bin_}:{os.environ.get('PATH', '/usr/bin:/bin')}",
        "HOME": str(tmp_path),
        # Not this checkout: no pi/secrets/deploy_key to pick up by default.
        "BUILD_WORKSPACE_DIRECTORY": str(tmp_path),
    }
    return env, img, key, log, h


def _run(env, img, **extra):
    return subprocess.run(
        ["bash", str(_script()), "rig-1", "/nix/store/x-recovery", str(img)],
        env={**env, **extra}, capture_output=True, text=True, timeout=60,
    )  # fmt: skip


def _calls(log):
    return [c.splitlines() for c in log.read_text().strip().split("\n\n") if c]


def test_seed_without_a_key_passes_no_empty_argument(seed_env):
    env, img, _key, log, _h = seed_env
    r = _run(env, img)
    assert r.returncode == 0, r.stderr
    calls = _calls(log)
    assert [c[0] for c in calls] == ["ssh", "scp", "ssh"]
    for c in calls:
        assert "[]" not in c, c  # the old "${SSH_OPTS[@]:-}" passed one empty argument
        assert "[-i]" not in c
    assert "[root@rig-1]" in calls[0]


def test_seed_uses_ssh_key_for_ssh_and_scp_and_records_the_commit(seed_env):
    env, img, key, log, h = seed_env
    r = _run(env, img, SSH_KEY=str(key))
    assert r.returncode == 0, r.stderr
    for c in _calls(log):
        i = c.index("[-i]")
        assert c[i + 1] == f"[{key}]" and "[IdentitiesOnly=yes]" in c
    last = "\n".join(_calls(log)[-1])
    meta = json.loads(last.split("echo '", 2)[2].split("' >.golden.meta.json.part")[0])
    assert (
        meta["rev"] == "b0427636"
        and meta["sha256"] == h
        and meta["payload"] == "/nix/store/x-recovery"
    )
    assert "rev b0427636" in r.stdout


def test_seed_refuses_a_missing_key_or_an_undatable_image(seed_env, tmp_path):
    env, img, _key, _log, _h = seed_env
    r = _run(env, img, SSH_KEY=str(tmp_path / "nope"))
    assert r.returncode != 0 and "no such file" in r.stderr
    plain = tmp_path / "golden.img.zst"
    plain.write_bytes(b"golden")
    (tmp_path / "golden.img.zst.sha256").write_text(hashlib.sha256(b"golden").hexdigest() + "  x\n")
    r = _run(env, plain)
    assert r.returncode != 0 and "GOLDEN_REV" in r.stderr
    r = _run(env, plain, GOLDEN_REV="abcdef1")
    assert r.returncode == 0, r.stderr


def test_every_deploy_key_is_offered_env_first(tmp_path):
    # rig-1 takes either deploy key but the bridge only the provisioning one, and both
    # hops share these options, so both keys go in (and $SSH_KEY first).
    from bridge_recovery_freshness import KEY_PATHS, _ssh_opts, default_keys

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for rel in KEY_PATHS:
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text("k")
    want = [str(tmp_path / rel) for rel in KEY_PATHS]
    assert default_keys(str(tmp_path), env={}) == want
    assert default_keys(str(tmp_path), env={"SSH_KEY": "/k"}) == ["/k", *want]
    assert default_keys(str(tmp_path), env={"SSH_KEY": want[1]}) == [want[1], want[0]]
    opts = _ssh_opts(["/a", "/b"])
    assert [opts[i + 1] for i, o in enumerate(opts) if o == "-i"] == ["/a", "/b"]
    assert "IdentitiesOnly=yes" in opts and "-i" not in _ssh_opts([])
