"""Can a CI runner log in as root on a rig host? It should not be able to.

  rig_root_login.py hitl-rig-1 hitl-rig-2 ...

Run it on a machine whose tailnet access is in question (rig-root-login.yaml runs it on a
GitHub runner with the CI key). For each host it asks the daemon for /status, which proves
the host is up and reachable from here, then tries `ssh root@host`. Verdicts:

  refused  the login was turned down, by the host's answer                    (good)
  closed   port 22 is not open to us: nothing answers there, while the daemon
           answers just before and just after                                 (good)
  OPEN     the login worked
  unclear  no answer, a timeout, or an error we do not know: proves nothing

Exit 0 if every host is refused or closed, 1 if any is open, 2 if any is unclear (and none open).
"""

from __future__ import annotations

import socket
import subprocess
import sys
import urllib.request

MARK = "root-login-worked"
# What an SSH server says when it turns a login down: Tailscale SSH's own message, or
# OpenSSH's client reporting that every method was refused. The rigs' Tailscale 1.82
# words it as "failed to evaluate SSH policy"; its log on the rig says "rejecting
# connection; no matching policy".
REFUSALS = (
    "tailnet policy does not permit",
    "tailscale: failed to evaluate SSH policy",
    "Permission denied (",
)
SSH = [
    "ssh",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
]


def verdict(reachable: bool, rc: int | None, out: str, err: str, silent: bool = False) -> str:
    """rc None: ssh did not finish in time (for example, it waits for a browser check).
    silent: nothing answers on port 22, though the daemon still does (`port_silent`)."""
    if MARK in out:
        return "OPEN"
    if reachable and rc == 255 and any(r in err for r in REFUSALS):
        return "refused"
    if reachable and rc != 0 and silent:
        return "closed"
    return "unclear"


def reachable(host: str) -> bool:
    try:
        with urllib.request.urlopen(f"http://{host}:8087/status", timeout=15) as r:
            return r.status == 200
    except OSError:
        return False


def port_silent(host: str, port: int = 22, timeout: float = 10) -> bool:
    """No answer at all, as from a packet filter. A refused connection is an answer: the
    port is open to us, only no SSH server runs right now."""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return False
    except TimeoutError:
        return True
    except OSError:
        return False


def login(host: str) -> tuple[int | None, str, str]:
    try:
        p = subprocess.run(
            [*SSH, f"root@{host}", f"echo {MARK}"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=60,
        )
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired as e:
        out = e.stdout or b""
        return None, out.decode(errors="replace") if isinstance(out, bytes) else out, "timeout"


def main(hosts: list[str]) -> int:
    if not hosts:
        print(__doc__)
        return 2
    got = set()
    for h in hosts:
        up = reachable(h)
        rc, out, err = login(h)
        v = verdict(up, rc, out, err, silent=port_silent(h) and reachable(h))
        got.add(v)
        last = (err.strip().splitlines() or [""])[-1]
        print(f"{h}: {v} (daemon {'answers' if up else 'does NOT answer'}, ssh rc={rc}) {last}")
    return 1 if "OPEN" in got else 2 if "unclear" in got else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
