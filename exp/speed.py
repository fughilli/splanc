# exp only (#1815): what makes several meshdev C6s run below real time. One variant per call:
#   speed.py <name> chips=3 mesh=1 prov=1 gw=1 con=1 quantum=<us|default> par=<threads|turns|auto>
#            vsec=60 hist=0
# The C6 model takes no scripted UART peer, so each console is a TCP bridge driven from here
# (a bridge paces the run to at most 1x wall clock; con=0 drops it, and with it PROV/MESH).
# Prints the speed (virtual s / wall s) of each 5 s virtual window of n0, the milestones,
# the end-of-run `cpu by machine` table and a JSON summary line.
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import tarfile
import threading
import time

sim = os.environ["PYRITE_SIM"]
esp = shlex.split(os.environ["HITL_PYRITE_ESPTOOL"])
out = os.environ["OUT"]
os.makedirs(out, exist_ok=True)
name = sys.argv[1]
a = dict(
    chips="3",
    mesh="1",
    prov="1",
    gw="1",
    con="1",
    quantum="default",
    par="auto",
    vsec="60",
    hist="0",
    bundle="mesh.tar",
)
a.update(x.split("=", 1) for x in sys.argv[2:])
n = int(a["chips"])
port = 25000 + 10 * (abs(hash(name)) % 500)
KEY = "MESH KEY 1a2b3c4d " + "6b" * 32


def mac(i):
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
y = "machines:\n"
for i in range(n):
    f = f"{wd}/n{i}.bin"
    subprocess.run(["cp", img, f], check=True)
    open(f"{f}.board", "w").write("flashdev:\n    jedecId: 0x464016\n")
    y += (
        f'  n{i}:\n    mcu: ESP32-C6\n    mac: "{mac(i)}"\n    flash: {f}\n    overlay: {f}.board\n'
    )
y += (
    "media:\n  - type: wifi\n    channel: 1\n    connect: ["
    + ", ".join(f"n{i}.wifi" for i in range(n))
    + "]\n"
)
y += "    ap: { ssid: simnet, password: simpassword }\n"
if a["gw"] == "1":
    y += "    gateway: {}\n"
if a["con"] == "1":
    for i in range(n):
        y += f"  - type: uart\n    connect: [n{i}.usj]\n    bridge: tcp:{port + i}\n"
if a["quantum"] != "default":
    y += f"quantum: {int(a['quantum']) / 1e6}\n"
open(f"{wd}/s.yaml", "w").write(y)
print(f"##### {name} {a}", flush=True)
env = dict(os.environ)
if a["par"] != "auto":
    env["PYRITE_PARALLEL"] = a["par"]
if a["hist"] == "1":
    env["PYRITE_PC_HIST"] = f"{wd}/pcs.txt"
cmd = [sim, "run", "--scenario", f"{wd}/s.yaml", "--timeout", a["vsec"]]
t0 = time.time()
p = subprocess.Popen(
    cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", env=env
)
virt = [0.0] * n
samples = []  # (virt n0, wall)
marks = []
table = []
lock = threading.Lock()


def mark(i, what):
    w = time.time() - t0
    with lock:
        marks.append((round(virt[i], 3), round(w, 1), f"n{i}", what))
    print(f"  wall {w:7.1f}  virt {virt[i]:7.3f}  n{i} {what}", flush=True)


def pump():
    log = open(f"{wd}/sim.log", "w")
    intab = False
    nxt = 5.0
    for ln in p.stdout:
        w = time.time() - t0
        m = re.match(r"(?:\[n(\d+)\] )?\[(\d+\.\d+)s\]", ln)
        if m:
            i, v = int(m.group(1) or 0), float(m.group(2))
            if i < n:
                virt[i] = v
            if i == 0 and v >= nxt:
                samples.append((v, w))
                nxt = (int(v / 5) + 1) * 5.0
            if "(usj)" in ln:
                continue  # the bridge's byte dump; the console text is in n<i>.log
        log.write(f"{w:8.2f} {ln}")
        if "cpu by machine" in ln:
            intab = True
        if intab:
            table.append(ln.rstrip())


def console(i):
    s = None
    for _ in range(120):
        if p.poll() is not None:
            return
        try:
            s = socket.create_connection(("127.0.0.1", port + i), timeout=3)
            break
        except OSError:
            time.sleep(0.5)
    if s is None:
        return
    s.settimeout(None)
    f = open(f"{wd}/n{i}.log", "w")
    buf = b""
    step = 0
    q = []
    last = 0.0

    def send(t):
        s.sendall((t + "\n").encode())
        mark(i, "> " + " ".join(t.split()[:2]))

    while True:
        try:
            c = s.recv(65536)
        except OSError:
            return
        if not c:
            return
        buf += c
        *lines, buf = buf.split(b"\n")
        for raw in lines:
            ln = raw.decode(errors="replace").rstrip("\r")
            f.write(f"{time.time() - t0:.2f} {virt[i]:.3f} {ln}\n")
            if step == 0 and re.search(r"\[stack\]|\[player-netstack\]", ln):
                step = 1
                mark(i, "booted")
                if a["prov"] == "1":
                    send("PROV simnet simpassword")
            elif step == 1 and re.search(r"DHCP LEASE|TCP LISTEN", ln):
                step = 2
                mark(i, "lease")
                q = ["MESH DISCOVER off"]
                if a["mesh"] == "1":
                    q += ["MESH ON", KEY, "KICK"]
            elif step == 2 and "[mesh] ok key" in ln:
                step = 3
                q = []
                mark(i, "mesh keyed")
            elif re.search(r"rst:|panic|abort\(\)", ln):
                mark(i, "!! " + ln[:120])
            if q and virt[i] - last > (3.0 if q[0] == "KICK" else 1.0):
                last = virt[i]
                t = q.pop(0)
                if t == "KICK":
                    # last night the KEY line (92 B) was only acted on when the next command came:
                    # a newline 3 s later says whether the rest of a long line sits in the console
                    s.sendall(b"\n")
                    mark(i, "> newline (no key reply after 3 s)")
                else:
                    send(t)
        f.flush()


th = threading.Thread(target=pump, daemon=True)
th.start()
if a["con"] == "1":
    for i in range(n):
        threading.Thread(target=console, args=(i,), daemon=True).start()
p.wait()
th.join(30)
wall = time.time() - t0
print("\n".join(table[:8]), flush=True)
win = []
prev = (0.0, 0.0)
for v, w in samples:
    if w > prev[1]:
        win.append((round(prev[0], 1), round(v, 1), round((v - prev[0]) / (w - prev[1]), 3)))
    prev = (v, w)
print("windows (virt from, to, speed):", win, flush=True)
rows = {}
for ln in table[2:]:
    f = ln.split()
    if len(f) >= 5 and re.match(r"n\d+$", f[0]):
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
    "virt_end": virt,
    "speed_total": round(max(virt) / wall, 3),
    "windows": win,
    "marks": marks,
    "rows": rows,
    "quantum_line": next((ln for ln in table if "quantum" in ln), ""),
}
print("SUMMARY " + json.dumps(s), flush=True)
open(f"{wd}/summary.json", "w").write(json.dumps(s))
if p.returncode:
    print(open(f"{wd}/sim.log").read()[-1500:], flush=True)
