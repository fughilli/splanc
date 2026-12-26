"""The P4 player as released: the wired Vive tracker module linked in, -c opt.

release.yaml builds the P4 image with --//firmware/p4:tracker, and the tracker module's
statics come out of the internal DMA heap that the C6 link, Ethernet and the LED buffers
share. A RAM gate that reads the default image (no tracker) reports 5.6 KB more than any
board running a release has (#1791 did exactly that). So the gates read their image
through this rule, whatever the invocation's flags.
"""

def _p4_release_transition_impl(_settings, _attr):
    return {
        "//command_line_option:compilation_mode": "opt",
        "//firmware/p4:tracker": True,
    }

_p4_release_transition = transition(
    implementation = _p4_release_transition_impl,
    inputs = [],
    outputs = [
        "//command_line_option:compilation_mode",
        "//firmware/p4:tracker",
    ],
)

def _p4_release_files_impl(ctx):
    return [DefaultInfo(
        files = depset(transitive = [t[DefaultInfo].files for t in ctx.attr.srcs]),
        runfiles = ctx.runfiles().merge_all(
            [t[DefaultInfo].default_runfiles for t in ctx.attr.srcs],
        ),
    )]

p4_release_files = rule(
    implementation = _p4_release_files_impl,
    doc = "Forward deps' default outputs, built as the P4 release is (tracker module " +
          "in, -c opt) regardless of the invocation's flags.",
    attrs = {
        "srcs": attr.label_list(
            cfg = _p4_release_transition,
            mandatory = True,
        ),
        "_allowlist_function_transition": attr.label(
            default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
        ),
    },
)
