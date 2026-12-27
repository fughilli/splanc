# exp only (#1815): what makes several meshdev C6s run below real time. One variant per call:
#   speed.py <name> chips=3 mesh=1 prov=1 gw=0 quantum=<us|default> par=<threads|turns|auto>
#            vsec=60 hist=0 record=0
# Each chip's console is a scripted peer (con.py), so nothing paces the run to the wall clock
# unless gw=1 (gateway:) or rt=1 (--real-time). Prints wall time at each 5 s virtual tick of
# n0, the end-of-run `cpu by machine` table and a JSON summary line.
import json
import os
import re
import shlex
import subprocess
import sys
import tarfile
import time

sim = os.environ["PYRITE_SIM"]
esp = shlex.split(os.environ["HITL_PYRITE_ESPTOOL"])
out = os.environ["OUT"]
here = os.path.dirname(os.path.abspath(__file__))
os.makedirs(out, exist_ok=True)
name = sys.argv[1]
a = dict(
    chips="3",
    mesh="1",
    prov="1",
    gw="0",
    quantum="default",
    par="auto",
    vsec="60",
    hist="0",
    record="0",
    rt="0",
    bundle="mesh.tar",
)
a.update(x.split("=", 1) for x in sys.argv[2:])
n = int(a["chips"])


def MAC(i):
    return f"24:0a:c4:00:00:{0x10 + 0x10 * i:02x}"


def merge(bundle):
    o = os.path.abspath(bundle + ".bin")
    if os.path.exists(o):
        return o
    d = bundle + ".d"
    os.makedirs(d, exist_ok=True)
    tarfile.open(bundle).extractall(d)
    s = json.load(open(d + "/flash.json"))
    c = esp + ["--chip", "esp32c6", "merge-bin", "--pad-to-size", "4MB", "-o", o]
    for im in s["images"]:
        c += [im["offset"], os.path.join(d, im["file"])]
    subprocess.run(c, check=True, capture_output=True)
    return o


img = merge(a["bundle"])
wd = f"{out}/{name}"
os.makedirs(wd, exist_ok=True)
con = open(f"{here}/con.py").read()
y = "machines:\n"
for i in range(n):
    f = f"{wd}/n{i}.bin"
    subprocess.run(["cp", img, f], check=True)
    open(f"{f}.board", "w").write("flashdev:\n    jedecId: 0x464016\n")
    cfg = {"prov": int(a["prov"]), "mesh": int(a["mesh"]), "name": f"n{i}"}
    open(f"{wd}/con{i}.py", "w").write(con.replace("CONFIG = {}", f"CONFIG = {json.dumps(cfg)}"))
    y += (
        f'  n{i}:\n    mcu: ESP32-C6\n    mac: "{MAC(i)}"\n    flash: {f}\n    overlay: {f}.board\n'
    )
    y += f"    parts:\n      - {{ name: con, type: uart-device, script: con{i}.py }}\n"
y += (
    "media:\n  - type: wifi\n    channel: 1\n    connect: ["
    + ", ".join(f"n{i}.wifi" for i in range(n))
    + "]\n"
)
y += "    ap: { ssid: simnet, password: simpassword }\n"
if a["gw"] == "1":
    y += "    gateway: {}\n"
for i in range(n):
    y += f"  - type: uart\n    connect: [n{i}.usj, n{i}.con]\n"
if a["quantum"] != "default":
    y += f"quantum: {int(a['quantum']) / 1e6}\n"
open(f"{wd}/s.yaml", "w").write(y)
print(f"##### {name} {a}\n{y}", flush=True)
env = dict(os.environ)
if a["par"] != "auto":
    env["PYRITE_PARALLEL"] = a["par"]
if a["hist"] == "1":
    env["PYRITE_PC_HIST"] = f"{wd}/pcs.txt"
cmd = [sim, "run", "--scenario", f"{wd}/s.yaml", "--timeout", a["vsec"]]
if a["rt"] == "1":
    cmd.append("--real-time")
if a["record"] == "1":
    cmd += ["--record", f"{wd}/rec"]
t0 = time.time()
p = subprocess.Popen(
    cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", env=env
)
log = open(f"{wd}/sim.log", "w")
ticks, marks, table = [], [], []
intab = False
for ln in p.stdout:
    w = time.time() - t0
    log.write(f"{w:8.2f} {ln}")
    m = re.search(r"@(\d+\.\d+) (n\d+) (.*)", ln)
    if m:
        v, who, what = float(m.group(1)), m.group(2), m.group(3).strip()
        if what == "tick" and who == "n0":
            ticks.append((v, w))
        elif what != "tick":
            marks.append((v, w, who, what))
            print(f"  wall {w:7.1f}  virt {v:7.3f}  {who} {what}", flush=True)
    if "cpu by machine" in ln:
        intab = True
    if intab:
        table.append(ln.rstrip())
    if re.search(r"PYRITE_PARALLEL|parallel|ignored", ln, re.I):
        print("  ", ln.rstrip(), flush=True)
p.wait()
wall = time.time() - t0
print("\n".join(table[:8]), flush=True)
win = []
for (v0, w0), (v1, w1) in zip(ticks, ticks[1:]):
    win.append((v0, v1, round((v1 - v0) / (w1 - w0), 3) if w1 > w0 else None))
print("windows (virt from, to, speed):", win, flush=True)
rows = {}
for ln in table[2:]:
    f = ln.split()
    if len(f) >= 5 and f[0].startswith("n"):
        rows[f[0]] = {
            "cpu_s": float(f[1]),
            "instr": int(f[2]),
            "skipped": int(f[3]),
            "mips": float(f[4]),
        }
s = {
    "name": name,
    "args": a,
    "rc": p.returncode,
    "wall": round(wall, 1),
    "vsec": float(a["vsec"]),
    "speed_total": round(float(a["vsec"]) / wall, 3),
    "windows": win,
    "marks": marks,
    "rows": rows,
    "quantum_line": next((ln for ln in table if "quantum" in ln), ""),
}
print("SUMMARY " + json.dumps(s), flush=True)
open(f"{wd}/summary.json", "w").write(json.dumps(s))
