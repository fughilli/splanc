"""opt_rust_test: a rust_test that is always built with -c opt (see also opt.bzl).

In a file of its own: everything that loads a .bzl counts as changed with it, and opt.bzl is
loaded for the solver and the firmware crates, so for most board tests.
"""

def _opt_checked_transition_impl(settings, _attr):
    return {
        "//command_line_option:compilation_mode": "opt",
        "@rules_rust//rust/settings:extra_rustc_flags": settings["@rules_rust//rust/settings:extra_rustc_flags"] + [
            "-Cdebug-assertions=on",
            "-Coverflow-checks=on",
        ],
    }

_opt_checked_transition = transition(
    implementation = _opt_checked_transition_impl,
    inputs = ["@rules_rust//rust/settings:extra_rustc_flags"],
    outputs = [
        "//command_line_option:compilation_mode",
        "@rules_rust//rust/settings:extra_rustc_flags",
    ],
)

def _opt_rust_test_impl(ctx):
    info = ctx.attr.test[0][DefaultInfo]
    out = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.symlink(
        output = out,
        target_file = info.files_to_run.executable,
        is_executable = True,
    )
    return [
        DefaultInfo(
            executable = out,
            files = depset([out]),
            runfiles = ctx.runfiles(files = [out]).merge(info.default_runfiles),
        ),
        # libtest takes --report-time (args below) from a stable compiler only with this set.
        RunEnvironmentInfo(environment = {"RUSTC_BOOTSTRAP": "1"}),
    ]

_opt_rust_test = rule(
    implementation = _opt_rust_test_impl,
    attrs = {
        "test": attr.label(
            cfg = _opt_checked_transition,
            executable = True,
            mandatory = True,
        ),
        "_allowlist_function_transition": attr.label(
            default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
        ),
    },
    test = True,
)

def opt_rust_test(name, test, **kwargs):
    """A rust_test, with all it links, rebuilt with -c opt regardless of the invocation's mode.

    For simulations that are many times slower unoptimized. Debug assertions and overflow checks
    stay on, so it finds what the unoptimized test would. The output gives each case's time.

    Args:
      name: the test's name.
      test: the rust_test; tag it "manual", or it also runs unoptimized.
      **kwargs: the usual test attributes (size, tags, ...).
    """
    _opt_rust_test(
        name = name,
        test = test,
        args = ["-Zunstable-options", "--report-time"],
        **kwargs
    )
