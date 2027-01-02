"""py_test for the HITL harness: each `hitl` test also gets a `<name>_imports` check.

The check runs on every PR (no rig, no data): it starts the test's main file from the
test's own srcs and deps, with the target's args and env, and stops where the test asks for
a board (import_main.py). So a test CI can't start (train #2290: "--server is required")
or a module the main file imports but the target doesn't ship
fails in seconds here instead of minutes into a merge train (train 1225-414: two targets
ran hitl_mesh_invite.py without rig_relay.py, ModuleNotFoundError after the rig wait).
Runtime data (firmware bundles, files shipped to the rig) is left out: building it would
make the check as costly as the test, and a missing data file is not an import.
"""

load("@rules_python//python:defs.bzl", _py_test = "py_test")

def _module(name, srcs, main):
    m = main if main else name + ".py"
    if m not in srcs and (":" + m) not in srcs:
        # rules_python's own rule reports a main outside srcs; mirror that.
        return None
    return m.lstrip(":").rsplit("/", 1)[-1].removesuffix(".py")

def _without_data(value):
    """`value` with each $(rootpath ...) etc. replaced: the check has no data files."""
    parts = value.split("$(")
    return parts[0] + "".join(["HITL_START_CHECK_FILE" + p.split(")", 1)[1] for p in parts[1:]])

def hitl_import_check(name, srcs, main, deps, imports, args = [], env = {}):
    """The `<name>_imports` check for one hitl test (see the module doc).

    Args:
      name: the hitl test's name; the check is `<name>_imports`.
      srcs: the test's sources (the check imports from these).
      main: the test's main file (default `<name>.py`), the module imported.
      deps: the test's library deps.
      imports: the test's import paths.
      args: the test's arguments, passed on as they are.
      env: the test's environment.
    """
    module = _module(name, srcs, main)
    if module == None:
        return
    _py_test(
        name = name + "_imports",
        size = "small",
        srcs = [s for s in srcs if s != "import_main.py"] + ["//pi/hitl/harness:import_main.py"],
        main = "//pi/hitl/harness:import_main.py",
        args = [module] + [_without_data(a) for a in args],
        env = {k: _without_data(v) for k, v in env.items()},
        deps = deps,
        imports = imports,
        tags = ["hitl_imports"],
    )

def py_test(name, srcs = [], main = None, deps = [], imports = [], tags = [], args = None, env = None, **kwargs):
    """rules_python's py_test, plus `<name>_imports` when it is tagged `hitl`.

    Args:
      name: the test's name.
      srcs: its sources.
      main: its main file.
      deps: its library deps.
      imports: its import paths.
      tags: its tags; `hitl` adds the import check.
      args: its arguments.
      env: its environment.
      **kwargs: other py_test attributes (forwarded to the test only).
    """
    _py_test(name = name, srcs = srcs, main = main, deps = deps, imports = imports, tags = tags, args = args, env = env, **kwargs)
    if "hitl" in tags:
        hitl_import_check(name, srcs, main, deps, imports, args or [], env or {})
