"""Ship the harness's hitl-flash into a reservation and put it first on PATH.

The rig image's /bin/hitl-flash only changes with a rig deploy (a host change). The
harness runs the same source (hitl_flash.py; pi/hitl/nix/container.nix builds the
image's copy from it), shipped into every reservation at acquire and used ALWAYS, so a
flash fix reaches every rig when it merges and the two copies can't drift: there is
one file. Wired into hitl_client.Reservation (acquire / gang members, and a PATH
prefix on every ssh command). Pure helpers here; they unit-test offline.

The shipped `hitl-flash` is a tiny sh shim: it runs hitl_flash.py with a python3 that
has pyserial (the toolbox's), and falls back to the image's own hitl-flash if there is
none, so a broken ship can never leave a reservation without a flasher.
"""

from __future__ import annotations

import base64
import os
import shlex

REMOTE_DIR = "/tmp/hitl-toolbox"
SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hitl_flash.py")
READY = "toolbox: hitl-flash "


def remote_dir(res_id: str) -> str:
    """This reservation's own toolbox dir (a Mac rig shares one /tmp)."""
    return f"{REMOTE_DIR}-{res_id}"


def shim(rdir: str) -> str:
    return (
        "#!/bin/sh\n"
        "# hitl-flash, the harness's copy (pi/hitl/harness/hitl_flash.py; harness/toolbox.py).\n"
        "for p in python3 /run/current-system/sw/bin/python3; do\n"
        '  if "$p" -c "import serial" >/dev/null 2>&1; then\n'
        f'    exec "$p" {rdir}/hitl_flash.py "$@"\n'
        "  fi\n"
        "done\n"
        "# No python3 with pyserial: the image's own hitl-flash (the next one on PATH).\n"
        f'IFS=:; for d in $PATH; do [ "$d" = {rdir} ] && continue\n'
        '  if [ -x "$d/hitl-flash" ]; then unset IFS; exec "$d/hitl-flash" "$@"; fi; done\n'
        'echo "hitl-flash: no python3 with pyserial and no toolbox hitl-flash" >&2; exit 127\n'
    )


def install_cmd(rdir: str, source: str | None = None) -> str:
    """Shell command that writes hitl_flash.py + the shim into `rdir`. Prints
    `toolbox: hitl-flash <rdir>` on success. Only on a reservation whose toolbox has
    a hitl-flash (a rig container); elsewhere it prints `toolbox: none` and the caller
    adds no PATH prefix."""
    src = open(source or SOURCE, "rb").read()
    b64_src = base64.b64encode(src).decode()
    b64_shim = base64.b64encode(shim(rdir).encode()).decode()
    # Python, not base64(1): the reservation shell is a minimal busybox.
    write = (
        "import base64,os,sys;d=sys.argv[1];os.makedirs(d,exist_ok=True);"
        "open(d+'/hitl_flash.py','wb').write(base64.b64decode(sys.argv[2]));"
        "f=d+'/hitl-flash';open(f,'wb').write(base64.b64decode(sys.argv[3]));"
        "os.chmod(f,0o755);print('" + READY + "'+d)"
    )
    return (
        'if ! command -v hitl-flash >/dev/null 2>&1; then echo "toolbox: none"; exit 0; fi; '
        f"python3 -c {shlex.quote(write)} {rdir} {b64_src} {b64_shim}"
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
