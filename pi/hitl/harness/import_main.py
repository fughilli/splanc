"""Start a HITL test the way CI does, up to its first request for a board (import_check.bzl).

Runs the test's main file as `__main__` with the target's own args and env and none that
CI doesn't give (no --server, no HITL_SERVER). It passes at the first contact with the
rigs, or when the test fails for want of a data file (firmware, tools), which the check
doesn't build. So these fail here, on every PR, instead of minutes into a merge train on a
rig:

- a module the main file imports that the target doesn't ship (ModuleNotFoundError);
- an argument the test insists on and CI doesn't pass (train #2290: "--server (or
  HITL_SERVER) is required"), or one the target passes and the test doesn't know;
- any other error, or an end, before the test has asked for a board.
"""

import os
import runpy
import sys
import tempfile

# import_check.bzl puts this where the target names a data file: the check has no data.
DATA_FILE = "HITL_START_CHECK_FILE"


def reached(where: str) -> None:
    """The test got as far as it can here: the check is over, whatever the test would catch."""
    print(f"start check: ok, {where}", flush=True)
    sys.stderr.flush()
    os._exit(0)


def stop_at_the_rig() -> None:
    """Make every way to a rig in hitl_client end the check."""
    import hitl_client

    def ask(*_args, **_kwargs) -> None:
        reached("the test asked for a board")

    for name in ("_get", "_post", "_discover_tailnet_rigs", "_pool"):
        setattr(hitl_client, name, ask)
    hitl_client.Reservation.acquire = ask


def watch(path: str) -> list[str]:
    """What the test did with the stand-in data file: audit events, in order."""
    used: list[str] = []

    def hook(event: str, args: tuple) -> None:
        if event in ("open", "subprocess.Popen") and path in str(args[0]):
            used.append(event)

    sys.addaudithook(hook)
    return used


def stub_data(folder: str) -> str:
    """Runtime data isn't built for the check: every runfile is one empty file."""
    path = os.path.join(folder, "data")
    open(path, "w").close()
    try:
        from python.runfiles import runfiles
    except ImportError:
        return path
    real = runfiles.Create()
    if real is not None:
        type(real).Rlocation = lambda *_a, **_k: path
    return path


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: import_main.py <module> [the test's args]", file=sys.stderr)
        return 2
    module, args = argv[1], argv[2:]
    os.environ.pop("HITL_SERVER", None)  # pins a rig; CI's pool run never sets it (hitl.yaml)
    os.environ.setdefault("HITL_WIFI_SSID", "start-check")
    os.environ.setdefault("HITL_WIFI_PASS", "start-check")
    with tempfile.TemporaryDirectory(dir=os.environ.get("TEST_TMPDIR")) as folder:
        data = stub_data(folder)
        used = watch(data)
        stop_at_the_rig()
        sys.argv = [module + ".py", *(a.replace(DATA_FILE, data) for a in args)]
        try:
            runpy.run_module(module, run_name="__main__", alter_sys=True)
        except (Exception, SystemExit) as e:
            # Not for want of data: a missing module, a name that doesn't exist, bad arguments.
            real = isinstance(e, (ImportError, NameError)) or getattr(e, "code", None) == 2
            if (used or folder in str(e)) and not real:
                reached("the test needs its data files, which this check doesn't have")
            if not isinstance(e, SystemExit):
                raise
            print(f"start check: FAIL, {module} exited ({e.code!r}) before asking for a board")
            return 1
        print(f"start check: FAIL, {module} ended before asking for a board")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
