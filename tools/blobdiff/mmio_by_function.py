#!/usr/bin/env python3
"""Diff the MMIO addresses each function of a vendor blob touches, chip A vs chip B.

Evidence tool for chip ports of the heapless netstack (docs/design/netstack-c5-port.md).
It disassembles two builds of the same static library (e.g. the ESP32-C6 and ESP32-C5
`libpp.a` from one ESP-IDF version) and recovers, per function, the peripheral addresses
built with `lui rX,hi` + `addi rY,rX,lo` or used as `lw/sw off(rX)`. Functions whose
address sets differ are where a register moved.

    mmio_by_function.py --objdump riscv32-esp-elf-objdump A/libpp.a B/libpp.a \
        [--match '^(hal_|mac_|tsf_)'] [--addr 0x600a4084,0x600a54bc]

`--addr` instead reports, for each address, which A functions use it and what the same
function uses on B. Stdlib only; a heuristic (no data-flow), so confirm a hit in the
disassembly before relying on it.
"""

from __future__ import annotations

import argparse
import re
import subprocess

_MMIO_LO, _MMIO_HI = 0x6000_0000, 0x6010_0000
_LOADSTORE = {"lw", "sw", "lbu", "lb", "sb", "lh", "lhu", "sh"}


def scan(objdump: str, lib: str) -> dict[str, set[int]]:
    """Function name -> set of MMIO addresses it builds or accesses."""
    out = subprocess.run(
        [objdump, "-d", "--no-show-raw-insn", lib], capture_output=True, text=True, check=True
    ).stdout
    funcs: dict[str, set[int]] = {}
    cur: str | None = None
    hi: dict[str, int] = {}
    for line in out.splitlines():
        m = re.match(r"^[0-9a-f]+ <([^>]+)>:", line)
        if m and not m.group(1).startswith(".L"):  # a local label stays in its function
            cur = m.group(1)
            funcs.setdefault(cur, set())
            hi = {}
            continue
        if m:
            continue
        m = re.match(r"^\s+[0-9a-f]+:\s+(\S+)\s+(.*)$", line)
        if cur is None or not m:
            continue
        op = m.group(1)
        args = [a.strip() for a in m.group(2).split("#")[0].split(",")]
        if op == "lui" and len(args) == 2:
            v = int(args[1], 0) << 12
            if _MMIO_LO <= v < _MMIO_HI:
                hi[args[0]] = v
            else:
                hi.pop(args[0], None)
        elif op == "addi" and len(args) == 3 and args[1] in hi:
            v = (hi[args[1]] + int(args[2], 0)) & 0xFFFF_FFFF
            funcs[cur].add(v)
            hi[args[0]] = v
        elif op in _LOADSTORE and args:
            mm = re.match(r"(-?\d+)\((\w+)\)", args[-1])
            if mm and mm.group(2) in hi:
                funcs[cur].add((hi[mm.group(2)] + int(mm.group(1))) & 0xFFFF_FFFF)
            if op not in ("sw", "sb", "sh") and args[0] in hi:
                hi.pop(args[0], None)  # a load overwrote the base register
        elif args and args[0] in hi:
            hi.pop(args[0], None)  # any other write to the register
    return {k: {a for a in v if a >= _MMIO_LO} for k, v in funcs.items()}


def diff(a: dict[str, set[int]], b: dict[str, set[int]], match: str) -> None:
    rx = re.compile(match)
    same = moved = 0
    for name in sorted(set(a) | set(b)):
        if not rx.search(name):
            continue
        sa, sb = a.get(name), b.get(name)
        if sa is None or sb is None:
            print(f"{name}: only in {'A' if sb is None else 'B'}")
            continue
        if not sa and not sb:
            continue
        if sa == sb:
            same += 1
            continue
        moved += 1
        print(
            f"{name}: A-only {sorted(map(hex, sa - sb))}  B-only {sorted(map(hex, sb - sa))}"
            f"  common={len(sa & sb)}"
        )
    print(f"# identical MMIO sets: {same}; differing: {moved}")


def by_addr(a: dict[str, set[int]], b: dict[str, set[int]], addrs: list[int]) -> None:
    for x in addrs:
        users = sorted(n for n, s in a.items() if x in s)
        notes = []
        for n in users[:6]:
            sb = b.get(n)
            if sb is None:
                notes.append(f"{n}: not in B")
            elif x in sb:
                notes.append(f"{n}: same")
            else:
                notes.append(f"{n}: B uses {sorted(map(hex, sb - a[n]))}")
        nb = sum(1 for s in b.values() if x in s)
        print(f"{hex(x)} A-users={len(users)} B-users={nb} :: " + "; ".join(notes))


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--objdump", default="riscv32-esp-elf-objdump")
    ap.add_argument("lib_a")
    ap.add_argument("lib_b")
    ap.add_argument("--match", default="", help="regex on function names (diff mode)")
    ap.add_argument("--addr", default="", help="comma-separated addresses (by-address mode)")
    args = ap.parse_args()
    a, b = scan(args.objdump, args.lib_a), scan(args.objdump, args.lib_b)
    if args.addr:
        by_addr(a, b, [int(x, 16) for x in args.addr.split(",")])
    else:
        diff(a, b, args.match)


if __name__ == "__main__":
    main()
