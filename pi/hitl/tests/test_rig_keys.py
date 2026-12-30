"""scripts/rig-keys.sh against a real sshd on loopback (PR-47, RISK-14)."""

import getpass
import os
import shutil
import socket
import subprocess
import time
from pathlib import Path

import pytest
from rules_requirements.hooks.pytest_runner import main

SCRIPT = Path(__file__).absolute().parents[1] / "scripts" / "rig-keys.sh"
SSHD = shutil.which("sshd") or shutil.which("sshd", path="/usr/sbin:/usr/local/sbin")

pytestmark = pytest.mark.skipif(not SSHD, reason="no sshd here")


def keygen(path, comment):
    subprocess.run(
        ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", path], check=True
    )
    return Path(f"{path}.pub").read_text()


class Host:
    """An sshd that accepts the keys in two lists, like a rig's."""

    def __init__(self, tmp):
        self.secrets = tmp / "secrets"
        self.secrets.mkdir()
        self.auth, self.system = tmp / "ssh" / "authorized_keys", tmp / "system_keys"
        self.auth.parent.mkdir()
        self.shared = keygen(self.secrets / "deploy_key", "shared")
        self.system.write_text(self.shared)
        keygen(tmp / "hostkey", "host")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        conf = tmp / "sshd_config"
        conf.write_text(
            f"Port {self.port}\nListenAddress 127.0.0.1\nHostKey {tmp}/hostkey\n"
            f"AuthorizedKeysFile {self.auth} {self.system}\nStrictModes no\nUsePAM no\n"
            f"PasswordAuthentication no\nPidFile none\n"
        )
        # Every connection here comes from one address; don't let sshd (9.8+) block it.
        base = conf.read_text()
        conf.write_text(base + "PerSourcePenalties no\n")
        if subprocess.run([SSHD, "-t", "-f", str(conf)], capture_output=True).returncode:
            conf.write_text(base)
        # Its log goes to this test's stderr: pytest shows it when something fails.
        self.proc = subprocess.Popen([SSHD, "-D", "-e", "-f", str(conf)])
        for _ in range(100):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", self.port)) == 0:
                    return
            time.sleep(0.1)
        raise AssertionError("sshd did not start")

    def run(self, cmd):
        env = dict(
            os.environ,
            BUILD_WORKSPACE_DIRECTORY="/nonexistent",
            RIG_KEYS_DIR=str(self.secrets),
            RIG_KEYS_LOGIN=getpass.getuser(),
            RIG_KEYS_PORT=str(self.port),
            RIG_KEYS_AUTH=str(self.auth),
            RIG_KEYS_SYSTEM_AUTH=str(self.system),
        )
        r = subprocess.run(
            ["bash", str(SCRIPT), cmd, "localhost"],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert "PRIVATE KEY" not in r.stdout + r.stderr
        return r.returncode, r.stdout + r.stderr

    @property
    def own(self):
        return (self.secrets / "deploy_key.localhost.pub").read_text()


@pytest.fixture
def host(tmp_path, monkeypatch):
    # The script's ssh, but this sshd's host key stays out of the real ~/.ssh/known_hosts
    # (the target runs unsandboxed, see BUILD.bazel).
    ssh = tmp_path / "wrap" / "ssh"
    ssh.parent.mkdir()
    ssh.write_text(
        f'#!/bin/sh\nexec {shutil.which("ssh")} -o UserKnownHostsFile={tmp_path}/known_hosts "$@"\n'
    )
    ssh.chmod(0o755)
    monkeypatch.setenv("PATH", f"{ssh.parent}:{os.environ['PATH']}")
    h = Host(tmp_path)
    yield h
    h.proc.terminate()
    h.proc.wait()


def test_the_whole_move(host):
    assert host.run("check")[0] != 0  # no key yet
    code, out = host.run("new")
    assert code == 0 and "deploy-localhost" in out
    assert (host.secrets / "deploy_key.localhost").stat().st_mode & 0o77 == 0
    assert host.run("new")[0] != 0  # never replaces a key

    code, out = host.run("check")
    assert code != 0 and "does NOT accept its own key" in out
    assert host.run("drop-shared")[0] != 0  # not before the new key works

    assert host.run("add")[0] == 0
    assert "already there" in host.run("add")[1]
    assert host.run("check")[0] == 0
    code, out = host.run("drop-shared")
    assert code == 0 and "still lists 1 other key" in out
    host.system.write_text(host.own)  # the deploy with the host's own key
    (host.secrets / "deploy_key").unlink()
    assert host.run("check")[0] == 0
    assert "still lists" not in host.run("drop-shared")[1]


def test_drop_shared_and_undo(host):
    old = host.shared.replace("shared", "older copy")
    host.auth.write_text(old)
    host.run("new")
    assert host.run("add")[0] == 0
    assert host.auth.read_text() == old + host.own
    assert host.run("drop-shared")[0] == 0
    assert host.auth.read_text() == host.own
    assert host.run("undo")[0] == 0
    assert host.auth.read_text() == old + host.own


def test_a_host_that_lets_anyone_in_proves_nothing(host, tmp_path):
    """Tailscale SSH asks for no key: a login that works says nothing about the key."""
    host.run("new")
    host.run("add")
    real = shutil.which("ssh")
    fake = tmp_path / "bin" / "ssh"
    fake.parent.mkdir()
    fake.write_text(
        '#!/bin/sh\ncase "$*" in *stranger*) echo \'using "none"\' >&2; exit 0;; esac\n'
        f'exec {real} "$@"\n'
    )
    fake.chmod(0o755)
    os.environ["PATH"], path = f"{fake.parent}:{os.environ['PATH']}", os.environ["PATH"]
    try:
        code, out = host.run("check")
    finally:
        os.environ["PATH"] = path
    assert code != 0 and "proves nothing" in out


# Not pytest_main.py: hitl_test compiles that one inside the sandbox, and Bazel refuses the
# same file with two different sets of tags.
if __name__ == "__main__":
    raise SystemExit(main(__file__))
