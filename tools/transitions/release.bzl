"""Firmware built as release.yaml builds it, whatever the invocation's flags.

release.yaml builds every shipped image with -c opt, the P4 player with
--//firmware/p4:tracker, and both with the release's agent bundle URL and SHA-256
(strings compiled into the discovery manifest). The release image size gate
(//firmware:release_image_size_test) reads its images through this rule, so it
measures what ships: release-shaped values for the two strings (the length of a
real release's), the tracker in, optimised.
"""

# As long as a real release's (release.yaml: the GitHub download URL of the agent
# bundle for a firmware-vX.Y.Z tag, and its SHA-256 in hex), and exactly the values
# test.yaml's firmware job passes on its command line: there this transition changes
# nothing, so the gate shares that job's P4 build.
RELEASE_AGENT_URL = "https://github.com/fughilli/splanc/releases/download/firmware-v99.99.99/splanc-agent-99.99.99.tgz"
RELEASE_AGENT_SHA256 = "0" * 64

def _release_transition_impl(_settings, _attr):
    return {
        "//command_line_option:compilation_mode": "opt",
        "//firmware/p4:tracker": True,
        "//firmware/player_app:agent_bundle_url": RELEASE_AGENT_URL,
        "//firmware/player_app:agent_bundle_sha256": RELEASE_AGENT_SHA256,
    }

_release_transition = transition(
    implementation = _release_transition_impl,
    inputs = [],
    outputs = [
        "//command_line_option:compilation_mode",
        "//firmware/p4:tracker",
        "//firmware/player_app:agent_bundle_url",
        "//firmware/player_app:agent_bundle_sha256",
    ],
)

def _release_files_impl(ctx):
    return [DefaultInfo(
        files = depset(transitive = [t[DefaultInfo].files for t in ctx.attr.srcs]),
        runfiles = ctx.runfiles().merge_all(
            [t[DefaultInfo].default_runfiles for t in ctx.attr.srcs],
        ),
    )]

release_files = rule(
    implementation = _release_files_impl,
    doc = "Forward deps' default outputs, built as release.yaml builds them (-c opt, the " +
          "P4 tracker, release-length agent bundle strings) regardless of the invocation's flags.",
    attrs = {
        "srcs": attr.label_list(
            cfg = _release_transition,
            mandatory = True,
        ),
        "_allowlist_function_transition": attr.label(
            default = "@bazel_tools//tools/allowlists/function_transition_allowlist",
        ),
    },
)
