"""The P4 player as released: the wired Vive tracker module linked in, -c opt.

release.yaml builds the P4 image with --//firmware/p4:tracker, and the tracker module's
statics come out of the internal DMA heap that the C6 link, Ethernet and the LED buffers
share. A RAM gate that reads the default image (no tracker) reports 5.6 KB more than any
board running a release has (#1791 did exactly that). So the gates read their image
through this rule, whatever the invocation's flags. The tracker bench
(--//firmware/p4:tracker_bench) is never in it; p4_bench_files is the same image with the
bench in, for //pi/hitl/harness:p4_tracker_bench.
"""

def _p4_release_transition_impl(_settings, attr):
    return {
        "//command_line_option:compilation_mode": "opt",
        "//firmware/p4:tracker": True,
        "//firmware/p4:tracker_bench": attr.bench,
    }

_p4_release_transition = transition(
    implementation = _p4_release_transition_impl,
    inputs = [],
    outputs = [
        "//command_line_option:compilation_mode",
        "//firmware/p4:tracker",
        "//firmware/p4:tracker_bench",
    ],
)

def _p4_release_files_impl(ctx):
    return [DefaultInfo(
        files = depset(transitive = [t[DefaultInfo].files for t in ctx.attr.srcs]),
        runfiles = ctx.runfiles().merge_all(
            [t[DefaultInfo].default_runfiles for t in ctx.attr.srcs],
        ),
    )]

def _rule(bench, doc):
    return rule(
        implementation = _p4_release_files_impl,
        doc = doc,
        attrs = {
            "bench": attr.bool(default = bench),
            "srcs": attr.label_list(
                cfg = _p4_release_transition,
                mandatory = True,
            ),
            "_allowlist_function_transition": attr.label(
                default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
            ),
        },
    )

p4_release_files = _rule(
    False,
    "Forward deps' default outputs, built as the P4 release is (tracker module in, no " +
    "tracker bench, -c opt) regardless of the invocation's flags.",
)

p4_bench_files = _rule(
    True,
    "The same as p4_release_files with the tracker bench in (--//firmware/p4:tracker_bench).",
)
