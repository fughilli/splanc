"""Make RISC-V jump addresses compress better, and undo it exactly (rv_addr.h undoes it on
the lamp).

A call to the same function has different bytes at every call site, because RISC-V stores the
distance. encode() stores the target instead, so every call to it looks the same to the
compressor:

- JAL with rd = x0 or ra: the 20-bit distance becomes the target, high bits first. A
  one-to-one map of the 20 bits, whatever they are.
- AUIPC rd + JALR/ADDI/load that uses rd: becomes "AUIPC x0" holding the low 20 bits of the
  second instruction (its rs1 is rd), then the 32-bit target, high byte first.

Data is walked like code. Bytes that already look like the second form would be undone by
mistake, so encode() lists where they are (`keep`) and decode() leaves those alone. A built
image normally has none. The last 7 bytes never change.
"""

import struct

_PAIR_OPS = (0x67, 0x13, 0x03)  # JALR, ADDI and friends, loads


def _pairs(rd: int, second: int) -> bool:
    return rd != 0 and (second & 0x7F) in _PAIR_OPS and (second >> 15) & 31 == rd


def encode(data: bytes) -> tuple[bytes, list[int]]:
    """(the changed bytes, same length; the positions decode() must leave alone, ascending)."""
    b, end, i = bytearray(data), len(data) - 7, 0
    keep: list[int] = []
    while i < end:
        op = b[i]
        if op & 3 != 3:  # a 16-bit instruction
            i += 2
            continue
        if op in (0x6F, 0xEF) and b[i + 1] & 15 == 0:  # JAL x0 / JAL ra
            (w,) = struct.unpack_from("<I", b, i)
            v = (w >> 31) << 19 | (w >> 12 & 0xFF) << 11 | (w >> 20 & 1) << 10 | (w >> 21 & 0x3FF)
            v = (v + (i >> 1)) & 0xFFFFF
            b[i + 1 : i + 4] = bytes(((v >> 16) << 4, v >> 8 & 0xFF, v & 0xFF))
        elif op & 0x7F == 0x17:  # AUIPC
            w, second = struct.unpack_from("<II", b, i)
            rd = w >> 7 & 31
            if _pairs(rd, second):
                low = second >> 20
                target = ((w & 0xFFFFF000) + low - ((low & 0x800) << 1) + i) & 0xFFFFFFFF
                struct.pack_into("<I", b, i, 0x17 | (second & 0xFFFFF) << 12)
                struct.pack_into(">I", b, i + 4, target)
                i += 8
                continue
            if rd == 0 and _pairs(w >> 27, w >> 12):
                keep.append(i)
        i += 4
    return bytes(b), keep


def decode(data: bytes, keep: list[int]) -> bytes:
    """What encode() was given. The same steps as rv_addr.h."""
    b, end, i, k = bytearray(data), len(data) - 7, 0, 0
    while i < end:
        op = b[i]
        if op & 3 != 3:
            i += 2
            continue
        if op in (0x6F, 0xEF) and b[i + 1] & 15 == 0:
            v = (b[i + 1] >> 4) << 16 | b[i + 2] << 8 | b[i + 3]
            v = (v - (i >> 1)) & 0xFFFFF
            w = op | (v >> 19) << 31 | (v >> 11 & 0xFF) << 12 | (v >> 10 & 1) << 20
            struct.pack_into("<I", b, i, w | (v & 0x3FF) << 21)
        elif op & 0x7F == 0x17:
            (w,) = struct.unpack_from("<I", b, i)
            second = w >> 12
            rd = second >> 15 & 31
            if w >> 7 & 31 == 0 and _pairs(rd, second):
                if k < len(keep) and keep[k] == i:
                    k += 1
                else:
                    (target,) = struct.unpack_from(">I", b, i + 4)
                    dist = (target - i) & 0xFFFFFFFF
                    struct.pack_into("<I", b, i, 0x17 | rd << 7 | (dist + 0x800) & 0xFFFFF000)
                    struct.pack_into("<I", b, i + 4, second | (dist & 0xFFF) << 20)
                    i += 8
                    continue
        i += 4
    if k != len(keep):
        raise ValueError("a position in `keep` was never reached")
    return bytes(b)
