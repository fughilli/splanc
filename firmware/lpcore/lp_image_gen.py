"""Flatten the LP-core ELF (lp_main) into a C array for the HP app to load at
the base of LP SRAM: every PT_LOAD segment's file bytes at (paddr - base). NOLOAD
.bss / stack / mailbox are not in it (the HP loader zeroes the whole reserve).

    lp_image_gen.py <lp_main.elf> <out.c> <base hex> <reserve bytes> <symbol>
"""

import struct
import sys


def flatten(elf: bytes, base: int) -> bytes:
    if elf[:4] != b"\x7fELF" or elf[4] != 1 or elf[5] != 1:
        raise SystemExit("not a little-endian ELF32")
    (phoff,) = struct.unpack_from("<I", elf, 0x1C)
    phentsize, phnum = struct.unpack_from("<HH", elf, 0x2A)
    img = bytearray()
    for i in range(phnum):
        p_type, off, _vaddr, paddr, filesz, _memsz, _flags, _align = struct.unpack_from(
            "<8I", elf, phoff + i * phentsize
        )
        if p_type != 1 or filesz == 0:
            continue
        at = paddr - base
        if at < 0:
            raise SystemExit(f"segment at {paddr:#x} below the LP base {base:#x}")
        if len(img) < at + filesz:
            img.extend(b"\0" * (at + filesz - len(img)))
        img[at : at + filesz] = elf[off : off + filesz]
    return bytes(img)


def main() -> None:
    elf_path, out_path, base, reserve, sym = (
        sys.argv[1],
        sys.argv[2],
        int(sys.argv[3], 16),
        int(sys.argv[4], 0),
        sys.argv[5],
    )
    with open(elf_path, "rb") as f:
        img = flatten(f.read(), base)
    if len(img) > reserve:
        raise SystemExit(f"LP image {len(img)} B > LP_RESERVE {reserve} B")
    with open(out_path, "w") as f:
        f.write(
            "#include <stdint.h>\n__attribute__((aligned(4))) const uint8_t " + sym + "[] = {\n"
        )
        for i in range(0, len(img), 16):
            f.write("  " + ",".join(f"0x{b:02x}" for b in img[i : i + 16]) + ",\n")
        f.write("};\n")
        f.write(f"const uint32_t {sym}_len = {len(img)};\n")


if __name__ == "__main__":
    main()
