"""Before `ota_flash` or `p4_flash` writes: clear a storage area that holds something other than
a lamp's data (#2041). The rule is the rig's (pi/hitl/harness/hitl_flash.py).

    storage_check.py HITL_FLASH_PY PARTITIONS_BIN ESPTOOL CHIP [esptool options...]
"""

import importlib.util
import sys


def main(argv):
    rule, table, tool, chip, *options = argv
    spec = importlib.util.spec_from_file_location("hitl_flash", rule)
    hf = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hf)
    with open(table, "rb") as f:
        area = hf.storage_area(f.read())
    if area is None or "--erase-all" in options:
        return 0
    base = [tool, *options, "--chip", chip]
    return 0 if hf.clear_foreign_storage(base, hf.syntax(tool)[0] == "write-flash", area) else 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
