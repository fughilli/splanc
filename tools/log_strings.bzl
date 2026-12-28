"""`log_strings`: the `.logstrings` string table of a `firmware_binary`.

A player keeps its log as deferred records (firmware/player_app/deflog.h): a printf
format's offset into the image's read-only data plus raw arguments. Hosts format them
with the strings of the exact image, keyed by its build id (rodata base:size:crc). This
target is that table, built from the image's ELF by the decoder's own CLI
(//shared/deflog:deflog_cli, Rust; a hermetic action):

    log_strings(name = "esp32c6_netstack.logstrings", binary = ":esp32c6_netstack")

    bazel build -c opt //firmware/player_app:esp32c6_netstack.logstrings
    python3 tools/logstrings.py decode -t bazel-bin/.../esp32c6_netstack.logstrings cap.raw
    SPLANC_LOG_STRINGS=bazel-bin/firmware/player_app splanc-agent ... read_device_log

Release CI publishes it as `logstrings-<base>-<size>-<crc>.bin` (agent/src/logStrings.ts).
"""

def log_strings(name, binary, **kwargs):
    """The `.logstrings` table of `binary`'s ELF (`<name>` is the output file name too).

    Args:
      name: conventionally `<firmware_binary>.logstrings`.
      binary: the `firmware_binary` label (its `elf` output group).
      **kwargs: forwarded to the genrule (e.g. `visibility`).
    """
    elf = name + "_elf"
    native.filegroup(
        name = elf,
        srcs = [binary],
        output_group = "elf",
        tags = ["manual"],
    )
    native.genrule(
        name = name + "_gen",
        srcs = [":" + elf],
        outs = [name],
        cmd = "$(execpath //shared/deflog:deflog_cli) table $(execpath :%s) -o $@ >/dev/null" % elf,
        tools = ["//shared/deflog:deflog_cli"],
        tags = ["manual"],
        **kwargs
    )
