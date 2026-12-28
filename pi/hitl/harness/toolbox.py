"""Ship the harness's hitl-flash and hitl-monitor into a reservation, first on PATH.

The rig image's copies only change with a rig deploy (a host change). The harness runs
the same sources (hitl_flash.py, hitl_monitor.py; pi/hitl/nix/container.nix builds the
image's copies from them), shipped into every reservation at acquire and used ALWAYS, so
a fix reaches every rig when it merges and the two copies can't drift: there is one file
each. The deferred-log decoder both import (serial_capture.decoder_sources) goes beside
them: a rig image older than the player's log records still shows its console as text. Wired into hitl_client.Reservation (acquire / gang members, and a PATH
prefix on every ssh command). Pure helpers here; they unit-test offline.

Each shipped command is a tiny sh shim: it runs the .py with a python3 that has pyserial
(the toolbox's), and falls back to the image's own command if there is none, so a broken
ship can never leave a reservation without a flasher.
"""

from __future__ import annotations

import base64
import json
import os
import shlex
import zlib

import serial_capture

REMOTE_DIR = "/tmp/hitl-toolbox"
_HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = os.path.join(_HERE, "hitl_flash.py")
MONITOR_SOURCE = os.path.join(_HERE, "hitl_monitor.py")
READY = "toolbox: hitl-flash "


def remote_dir(res_id: str) -> str:
    """This reservation's own toolbox dir (a Mac rig shares one /tmp)."""
    return f"{REMOTE_DIR}-{res_id}"


def shim(rdir: str, name: str = "hitl-flash") -> str:
    py = name.replace("-", "_") + ".py"
    return (
        "#!/bin/sh\n"
        f"# {name}, the harness's copy (pi/hitl/harness/{py}; harness/toolbox.py).\n"
        "for p in python3 /run/current-system/sw/bin/python3; do\n"
        '  if "$p" -c "import serial" >/dev/null 2>&1; then\n'
        f'    exec "$p" {rdir}/{py} "$@"\n'
        "  fi\n"
        "done\n"
        f"# No python3 with pyserial: the image's own {name} (the next one on PATH).\n"
        f'IFS=:; for d in $PATH; do [ "$d" = {rdir} ] && continue\n'
        f'  if [ -x "$d/{name}" ]; then unset IFS; exec "$d/{name}" "$@"; fi; done\n'
        f'echo "{name}: no python3 with pyserial and no toolbox {name}" >&2; exit 127\n'
    )


def install_cmd(rdir: str, source: str | None = None) -> str:
    """Shell command that writes the two tools, their shims and the record decoder into
    `rdir`. Prints `toolbox: hitl-flash <rdir>` on success. Only on a reservation whose
    toolbox has a hitl-flash (a rig container); elsewhere it prints `toolbox: none` and
    the caller adds no PATH prefix."""
    files = {
        **serial_capture.decoder_sources(),
        "hitl_flash.py": open(source or SOURCE, encoding="utf-8").read(),
        "hitl_monitor.py": open(MONITOR_SOURCE, encoding="utf-8").read(),
        "hitl-flash": shim(rdir),
        "hitl-monitor": shim(rdir, "hitl-monitor"),
    }
    # Compressed: one ssh argument may be at most 128 KB. Python, not base64(1): the
    # reservation shell is a minimal busybox.
    b64 = base64.b64encode(zlib.compress(json.dumps(files).encode(), 9)).decode()
    write = (
        "import base64,json,os,sys,zlib;d=sys.argv[1];os.makedirs(d,exist_ok=True)\n"
        "for n,s in json.loads(zlib.decompress(base64.b64decode(sys.argv[2]))).items():\n"
        "  f=os.path.join(d,n);open(f,'wb').write(s.encode())\n"
        "  if not n.endswith('.py'):os.chmod(f,0o755)\n"
        "print('" + READY + "'+d)"
    )
    return (
        'if ! command -v hitl-flash >/dev/null 2>&1; then echo "toolbox: none"; exit 0; fi; '
        f"python3 -c {shlex.quote(write)} {rdir} {b64}"
    )


def installed(output: str, rdir: str) -> bool:
    lines = (output or "").strip().splitlines()
    return bool(lines) and lines[-1].strip() == READY + rdir


def with_path(cmd: str, rdir: str | None) -> str:
    """`cmd` with the toolbox dir first on PATH (idempotent)."""
    if not rdir:
        return cmd
    prefix = f'export PATH={rdir}:"$PATH"; '
    return cmd if cmd.startswith(prefix) else prefix + cmd
