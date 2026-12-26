"""Static worst-case stack bound for a RISC-V firmware ELF.

Reads `objdump -d` of the final ELF, so it sees our C++, our Rust and the
prebuilt vendor blobs alike (which -fstack-usage / cargo-call-stack cannot):

- frame: the constant stack decrements in each function (`addi sp,sp,-N`, or
  `lui/li` + `sub sp,sp,reg` with the register's value tracked until it is
  overwritten); a `sub sp,sp,reg` of an unknown value is a DYNAMIC allocation
  (VLA/alloca), which needs a declared allowance;
- edges: direct calls (`jal`/`auipc+jalr` targets objdump annotates) and tail
  jumps into another function (the callee reuses the caller's frame);
- holes it reports instead of guessing: indirect calls (`jalr reg`), dynamic
  allocations and recursion (cycles);
- mask-ROM callees (newlib printf, the PHY/WiFi ROM): their depth comes from the
  manifest's `rom_frames` table (rom_frames.py, generated once from the chip's ROM
  ELF), since the firmware ELF holds no ROM code.

The manifest (JSON) supplies what the binary can't: indirect edges (e.g. the
mbedtls bio callbacks), never-returning callees to prune (panic/unwind paths),
dynamic-allocation allowances, accepted (vendor) cycles, and the roots with
their reserved stacks. See firmware/player_app/stack_bound.json.
"""

import json
import re
import subprocess
import sys

FN = re.compile(r"^([0-9a-f]{8}) <(.+)>:$")
INS = re.compile(r"^\s*([0-9a-f]+):\s+(\S+)\s*(.*)$")
# The call target objdump annotates at the end of the line. Anchored there and
# lazy, so a demangled name holding `<..>` (a C++ template, a Rust `<impl ..>`)
# stays whole: `[^>]` stopped at its first `>` and dropped the edge.
TGT = re.compile(r"([0-9a-f]{8}) <(.+?)(\+0x[0-9a-f]+)?>\s*$")
CALLS = ("jal", "jalr", "c.jal", "c.jalr", "call")
JUMPS = CALLS + ("j", "jr", "c.j", "c.jr", "tail")


def _int(s):
    try:
        return int(s, 0)
    except ValueError:
        return None


def _names(lines):
    """Function start address -> a unique name. `objdump -C` drops Rust's symbol
    hashes, so the monomorphizations of one generic (57 `encode_len_delimited`s in
    the C6 player) demangle to one name: keyed by name they overwrote each other
    and every call to any of them looked like a call to the same node (a phantom
    cycle). The first keeps the plain name, the rest get ` @<addr>`."""
    by_addr, seen = {}, set()
    for line in lines:
        m = FN.match(line)
        if m:
            n = m.group(2)
            by_addr[m.group(1)] = n if n not in seen else f"{n} @{m.group(1)}"
            seen.add(n)
    return by_addr


def parse(disassembly):
    """name -> {frame, calls, tails, indirect, dyn}"""
    funcs, cur, regval = {}, None, {}
    lines = disassembly.splitlines()
    by_addr = _names(lines)
    for line in lines:
        m = FN.match(line)
        if m:
            cur = dict(frame=0, calls=set(), tails=set(), indirect=0, dyn=False)
            name, regval = by_addr[m.group(1)], {}
            funcs[name] = cur
            continue
        m = INS.match(line) if cur is not None else None
        if not m:
            continue
        op, args = m.group(2), m.group(3)
        a = [x.strip() for x in args.split("#")[0].split(",")]
        # A tracked constant dies when anything else writes the register.
        same_addi = op == "addi" and len(a) == 3 and a[0] == a[1]
        if a and a[0] in regval and op not in ("lui", "li") and not same_addi:
            if not (op == "sub" and a[0] == "sp"):
                del regval[a[0]]
        if op in ("addi", "c.addi16sp", "c.addi") and len(a) == 3 and a[:2] == ["sp", "sp"]:
            v = _int(a[2])
            if v is not None and v < 0:
                cur["frame"] += -v
        elif op == "lui" and len(a) == 2 and _int(a[1]) is not None:
            regval[a[0]] = _int(a[1]) << 12
        elif op == "li" and len(a) == 2 and _int(a[1]) is not None:
            regval[a[0]] = _int(a[1])
        elif same_addi and a[0] in regval and _int(a[2]) is not None:
            regval[a[0]] += _int(a[2])
        elif op == "sub" and len(a) == 3 and a[:2] == ["sp", "sp"]:
            v = regval.get(a[2])
            if v is not None and 0 < v < 0x10000:
                cur["frame"] += v
            else:
                cur["dyn"] = True
        elif op in JUMPS:
            is_call = op in CALLS and not (
                op == "jalr" and args.split("(")[0].strip() in ("zero", "x0")
            )
            t = TGT.search(args)
            if t:
                if t.group(3):
                    continue  # a branch inside a function
                # By address: same-named functions are distinct nodes (_names).
                tname = by_addr.get(t.group(1), t.group(2))
                if tname == name and not is_call:
                    continue
                (cur["calls"] if is_call else cur["tails"]).add(tname)
            elif op in ("jr", "c.jr") and a[0] == "ra":
                continue  # return
            elif op in ("jalr", "c.jalr", "jr", "c.jr"):
                cur["indirect"] += 1  # an indirect call, or a jump table
    return funcs


class Bound:
    def __init__(self, funcs, manifest):
        self.f = funcs
        self.prune = [re.compile(p) for p in manifest.get("noreturn", [])]
        # Mask-ROM callees (not in the ELF's code): name -> [ROM depth, syscall stubs
        # it reaches], generated by rom_frames.py. A ROM call costs its ROM depth plus
        # the deepest firmware implementation of those syscalls.
        self.rom = manifest.get("rom_frames", {})
        self.dyn_allow = manifest.get("dynamic_allocations", {})
        self.cycles_ok = set(manifest.get("accepted_cycles", []))

        # Functions whose indirect calls a manifest entry resolves (reach() trusts those).
        self.resolved = set()
        for e in manifest.get("indirect_edges", []):
            callers = re.compile(e["callers"])
            for n, fn in funcs.items():
                if fn["indirect"] and callers.search(n):
                    self.resolved.add(n)
                    fn["calls"] |= {c for c in funcs if any(c.startswith(x) for x in e["callees"])}
                    # ...or a ROM function (rom_frames), named exactly.
                    fn["calls"] |= {c for c in e["callees"] if c in self.rom}
        self.memo, self.onstack = {}, set()
        self.cycles, self.dyn_seen = set(), set()

    def pruned(self, name):
        return any(p.search(name) for p in self.prune)

    def depth(self, name):
        """(bytes, path) of the deepest stack from `name`'s entry."""
        if name in self.memo:
            return self.memo[name]
        fn = self.f.get(name)
        if fn is None:
            if name not in self.rom:
                return (0, [name + " (?)"])  # unknown: a leaf
            rom_depth, via = self.rom[name]
            best = (0, [])
            for v in via:
                if v in self.f and not self.pruned(v):
                    d = self.depth(v)
                    if d[0] > best[0]:
                        best = d
            res = (rom_depth + best[0], [f"{name} (ROM)"] + best[1])
            self.memo[name] = res
            return res
        if name in self.onstack:
            self.cycles.add(name)
            return (0, [name + " (cycle)"])
        self.onstack.add(name)
        own = fn["frame"]
        if fn["dyn"]:
            self.dyn_seen.add(name)
            own += self.dyn_allow.get(name, 0)
        best = (0, [])
        for c in sorted(fn["calls"]):
            if not self.pruned(c):
                d = self.depth(c)
                if d[0] > best[0]:
                    best = d
        res = (own + best[0], [name] + best[1])
        for t in sorted(fn["tails"]):
            if not self.pruned(t):
                d = self.depth(t)
                if d[0] > res[0]:
                    res = (d[0], [name + " ->tail"] + d[1])
        self.onstack.discard(name)
        self.memo[name] = res
        return res

    def reach(self, root):
        """Every function reachable from `root` (direct calls, tail jumps, the manifest's
        indirect edges, pruned callees left out), each with the caller it was first reached
        from: {name: caller}. ROM callees are followed into the firmware syscalls they
        reach (rom_frames)."""
        seen, todo = {root: None}, [root]
        while todo:
            n = todo.pop()
            fn = self.f.get(n)
            nxt = sorted(fn["calls"] | fn["tails"]) if fn else self.rom.get(n, [0, []])[1]
            for c in nxt:
                if c not in seen and not self.pruned(c):
                    seen[c] = n
                    todo.append(c)
        return seen

    @staticmethod
    def path_to(seen, name):
        """The call chain from the root to `name` in reach()'s result."""
        out = []
        while name is not None:
            out.append(name)
            name = seen[name]
        return out[::-1]

    def unresolved(self, names):
        """Of `names`, those with an indirect call no manifest edge resolves (a hole in
        reach(): what it calls isn't followed). By base name (Rust monomorphizations
        carry their address, which changes from build to build)."""
        return {
            n.split(" @")[0]
            for n in names
            if n in self.f and self.f[n]["indirect"] and n not in self.resolved
        }

    def frame(self, name):
        if name.endswith(" (ROM)"):
            return self.rom.get(name[: -len(" (ROM)")], [0])[0]
        return self.f.get(name.split(" ")[0], {}).get("frame", 0)


def objdump(tool, elf):
    p = subprocess.run(
        [tool, "-d", "--no-show-raw-insn", "-C", elf], capture_output=True, text=True
    )
    if p.returncode != 0:
        raise RuntimeError(f"{tool} exited {p.returncode}: {p.stderr.strip()[:2000]}")
    return p.stdout


def main():
    tool, elf, manifest = sys.argv[1:4]
    b = Bound(parse(objdump(tool, elf)), json.load(open(manifest)))
    for root in json.load(open(manifest))["roots"]:
        n, path = b.depth(root["symbol"])
        print(f"== {root['name']}: {n} B")
        acc = 0
        for p in path:
            acc += b.frame(p)
            print(f"   {b.frame(p):6d} {acc:7d}  {p[:110]}")


if __name__ == "__main__":
    main()
