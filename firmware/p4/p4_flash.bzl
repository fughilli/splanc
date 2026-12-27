"""`p4_flash`: the P4 player's USB flash launcher, with the images outside the partition
table that @embedded's esptool_flash has no attribute for: the C6 front-end bundle in the
first app slot's area (//firmware/p4/frontend_area). The same launcher shape
(`'0xADDR' "$(rlocation …)"` pairs) as esptool_flash, so //tools:flash_bundle packages it
unchanged.
"""

_RUNFILES_INIT = r'''#!/usr/bin/env bash
set -euo pipefail
set -uo pipefail; set +e; f=bazel_tools/tools/bash/runfiles/runfiles.bash
source "${RUNFILES_DIR:-/dev/null}/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "${RUNFILES_MANIFEST_FILE:-/dev/null}" | cut -f2- -d' ')" 2>/dev/null || \
  source "$0.runfiles/$f" 2>/dev/null || \
  { echo>&2 "ERROR: cannot find runfiles.bash"; exit 1; }; f=; set -e
'''

def _rloc(ctx, f):
    sp = f.short_path
    if sp.startswith("../"):
        return sp[len("../"):]
    return ctx.workspace_name + "/" + sp

def _p4_flash_impl(ctx):
    images = [
        (ctx.attr.bootloader_offset, ctx.file.bootloader),
        ("0x8000", ctx.file.partitions),
        ("0xe000", ctx.file.boot_app0),
        ("0x10000", ctx.file.app),
    ]
    for target, off in ctx.attr.extra_images.items():
        images.append((off, target.files.to_list()[0]))

    tool_rf = ctx.attr.tool_from[DefaultInfo].default_runfiles
    tools = [f for f in tool_rf.files.to_list() if f.short_path.endswith("/bin/esptool")]
    if not tools:
        fail("no bin/esptool in the runfiles of %s" % ctx.attr.tool_from.label)
    argv = ['"$(rlocation %s)"' % _rloc(ctx, tools[0])]
    if ctx.attr.baud:
        argv += ["'--baud'", "'%s'" % ctx.attr.baud]
    argv += [
        '"$@"',
        "'--chip'",
        "'esp32p4'",
        "'write-flash'",
        "'--flash-mode'",
        "'keep'",
        "'--flash-freq'",
        "'keep'",
        "'--flash-size'",
        "'keep'",
    ]
    files = []
    for off, f in images:
        argv.append("'%s'" % off)
        argv.append('"$(rlocation %s)"' % _rloc(ctx, f))
        files.append(f)
    out = ctx.actions.declare_file(ctx.label.name + ".sh")
    ctx.actions.write(out, _RUNFILES_INIT + "exec " + " ".join(argv) + "\n", is_executable = True)
    runfiles = ctx.runfiles(files = files).merge(tool_rf)
    runfiles = runfiles.merge(ctx.attr._bash_runfiles[DefaultInfo].default_runfiles)
    return [DefaultInfo(executable = out, runfiles = runfiles)]

p4_flash = rule(
    implementation = _p4_flash_impl,
    executable = True,
    doc = "Flash the P4 player: bootloader, table, otadata, app, and images outside the table.",
    attrs = {
        "app": attr.label(mandatory = True, allow_single_file = True),
        "baud": attr.string(default = ""),
        "boot_app0": attr.label(default = "@embedded//libs/vendor:boot_app0", allow_single_file = True),
        "bootloader": attr.label(default = "@embedded//libs/board:esp32p4_bootloader_bin", allow_single_file = True),
        "bootloader_offset": attr.string(default = "0x2000"),
        # label -> offset (a string such as "0x700000"): flashed after the app, in order.
        "extra_images": attr.label_keyed_string_dict(allow_files = True),
        "partitions": attr.label(mandatory = True, allow_single_file = True),
        # Any @embedded esptool_flash target: only its esptool is used.
        "tool_from": attr.label(mandatory = True),
        "_bash_runfiles": attr.label(default = "@bazel_tools//tools/bash/runfiles"),
    },
)
