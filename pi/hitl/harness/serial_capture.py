"""Always-on DUT serial capture for every HITL reservation.

Every on-hardware failure should come with the firmware's own account of what
happened. `hitl_client.Reservation` uses this module to:

  1. ship REMOTE_LOGGER into the reservation and start it at acquire() — a
     background capture of every DUT tty in the reservation, written line-by-line
     with UTC timestamps (so it lines up with the CI log);
  2. PAUSE it around any ssh command that needs the port itself (hitl-flash,
     hitl-monitor, esptool, a shipped probe that opens the tty, ...) — two readers
     on one tty split the byte stream and esptool can't sync — and resume after;
  3. stop + fetch it at release(), save the full log (HITL_SERIAL_LOG_DIR, else the
     test's undeclared outputs), and print the tail into the test output when the
     test is failing (see hitl_client's failure hooks).

The capture does NOT reset the board on attach. The native-USB ESP32-C6 resets when
RTS is asserted with DTR deasserted; the kernel raises both together on open (harmless),
and the logger then drops RTS before DTR so it never passes through that state. (The
DTR-first order — pyserial's `dtr=False; rts=False`, which `hitl-monitor` uses — does,
which is why that tool resets on attach and throws away a DUT's lease.) So a reset in
the log is real. It also reopens after a disconnect: a chip reset re-enumerates the
native USB port.

The client-side helpers here are pure (no ssh) so they unit-test offline.
"""

from __future__ import annotations

import base64
import re
import shlex

# Where the logger lives + writes inside the reservation. A container rig's /tmp is
# private to the reservation, but a Mac (darwin) rig runs every reservation as one
# user on the host's one /tmp, so hitl_client uses remote_dir(<reservation id>).
REMOTE_DIR = "/tmp/hitl-serial"


def remote_dir(res_id: str) -> str:
    """This reservation's own logger dir (the caller validates `res_id`)."""
    return f"{REMOTE_DIR}-{res_id}"


# Commands that open the DUT's serial port themselves. Matched against the command
# string a test hands to Reservation.ssh(); a match pauses the capture around it.
PORT_USER = re.compile(
    r"\b(hitl-flash|hitl-monitor|hitl-jtag|hitl-gdb|esptool(\.py)?|openocd"
    r"|ios_serial_diag\.py|mac_dut\.py|led_freeze_probe\.py)\b"
    r"|/dev/tty(ACM|USB)\d|/dev/cu\.|\$\{?HITL_(TTY|ESP_PORT)"
)

# A Python script that takes the port from its environment and READS it. (One that only
# writes leaves the recorder running: it reads the answer, e.g. hitl_p4_reserve_faults.)
_ENV_PORT = re.compile(r"\b(environ|getenv)\b[^\n]{0,8}[\[(]\s*[\"']HITL_(TTY|ESP_PORT)")
_READS = re.compile(r"\.(read|readline|readlines|read_until|read_all|readinto)\(")

# A command that leaves a port user running in the background after it returns (e.g.
# `( nohup hitl-monitor ... & )`): resuming right away would put two readers on the
# tty, so the capture stays paused (and says so in the log).
BACKGROUNDS = re.compile(r"\bnohup\b|&\s*(\)|;|$)")

# Pick a python3 that can import pyserial: the rig toolbox's python3 on PATH has it;
# the Mac bench's is the nix one (its /usr/bin/python3 doesn't).
PY_SELECT = (
    "PY=; for p in python3 /run/current-system/sw/bin/python3; do "
    'if "$p" -c "import serial" >/dev/null 2>&1; then PY=$p; break; fi; done; '
)

TAIL_LINES = 80


def needs_port(cmd: str) -> bool:
    return bool(PORT_USER.search(cmd) or (_ENV_PORT.search(cmd) and _READS.search(cmd)))


# A lamp in no mesh listens for an open mesh and joins it (docs/design/mesh.md, 7.3a), and a
# test's lamp is freshly erased. With KEEP_OUT_FILE in the logger's dir, the logger sends
# `MESH DISCOVER off`, so that the lamp stays out of a mesh that isn't the test's. That lasts
# until the lamp's next start, so the logger sends it each time it opens the port (the lamp may
# have started while another tool held it, e.g. hitl-flash --monitor) and each time the lamp
# says that it listens, and repeats it until the lamp confirms.
KEEP_OUT_FILE = "keep-out-of-open-meshes"


def keep_out_cmd(remote_dir: str = REMOTE_DIR) -> str:
    """Shell command: from now on this reservation's lamps join no open mesh."""
    return f"mkdir -p {remote_dir} && : > {remote_dir}/{KEEP_OUT_FILE}"


KEPT_OUT = "off"  # kept_out_cmd's answer when the lamp confirmed


def kept_out_cmd(remote_dir: str = REMOTE_DIR, wait_s: int = 40) -> str:
    """Shell command: print what the reservation's first lamp said to `MESH DISCOVER off`
    since the port was last opened, waiting up to `wait_s` for it: KEPT_OUT, `in a mesh` (it
    joined one already), or `no answer`."""
    return PY_SELECT + f'"$PY" {remote_dir}/logger.py kept-out {remote_dir} {int(wait_s)}'


def _logger(action: str, remote_dir: str, *extra: str) -> str:
    args = " ".join(shlex.quote(a) for a in extra)
    return (
        f'[ -n "$PY" ] && "$PY" {remote_dir}/logger.py {action} {remote_dir} {args} '
        ">/dev/null 2>&1"
    ).rstrip()


def install_cmd(remote_dir: str = REMOTE_DIR) -> str:
    """Shell command that writes the logger into the reservation and starts it.
    Prints `serial-capture: <ports>` (or `serial-capture: none`) for the caller."""
    b64 = base64.b64encode(REMOTE_LOGGER.encode()).decode()
    # Python, not mkdir/base64(1): the rig reservation shell is a minimal busybox.
    write = (
        "import base64,os,sys;os.makedirs(sys.argv[1],exist_ok=True);"
        "open(sys.argv[1]+'/logger.py','wb').write(base64.b64decode(sys.argv[2]))"
    )
    return (
        PY_SELECT
        + 'if [ -z "$PY" ]; then echo "serial-capture: no python3 with pyserial"; exit 0; fi; '
        + f'"$PY" -c {shlex.quote(write)} {remote_dir} {b64} && '
        + f'"$PY" {remote_dir}/logger.py start {remote_dir}'
    )


def wrap_port_cmd(cmd: str, remote_dir: str = REMOTE_DIR) -> str:
    """Pause the capture around `cmd` (which needs the port), preserving its exit
    status. The command runs in a subshell so its own `exit`/`set -e` can't skip the
    resume."""
    reason = "paused for: " + " ".join(cmd.split())[:120]
    pre = PY_SELECT + _logger("stop", remote_dir, reason) + "; "
    if BACKGROUNDS.search(cmd):
        return pre + f"( {cmd}\n)"
    return pre + f"( {cmd}\n); rc=$?; " + _logger("start", remote_dir) + "; exit $rc"


FILE_MARK = "@@@HITL-SERIAL-FILE "


def fetch_cmd(remote_dir: str = REMOTE_DIR) -> str:
    """Stop the capture and print every log, each preceded by FILE_MARK <name>."""
    return PY_SELECT + f'[ -n "$PY" ] && "$PY" {remote_dir}/logger.py dump {remote_dir}'


def parse_fetch(out: str) -> dict[str, str]:
    """Split fetch_cmd() output into {log name: text}."""
    logs: dict[str, str] = {}
    name = None
    buf: list[str] = []
    for line in out.splitlines(keepends=True):
        if line.startswith(FILE_MARK):
            if name is not None:
                logs[name] = "".join(buf)
            name, buf = line[len(FILE_MARK) :].strip(), []
        elif name is not None:
            buf.append(line)
    if name is not None:
        logs[name] = "".join(buf)
    return logs


def log_filename(target: str, unit: str, res_id: str, log_name: str) -> str:
    """A stable, unique file name: <test target>--<unit>--<reservation>--<dut log>."""
    tgt = re.sub(r"[^A-Za-z0-9_.-]+", "_", target.lstrip("/")).strip("_") or "hitl"
    return f"{tgt}--{unit or 'unit'}--{res_id or 'res'}--{log_name}"


def format_tail(label: str, text: str, n: int = TAIL_LINES) -> str:
    lines = text.splitlines()
    shown = lines[-n:]
    head = f"===== DUT serial log: {label} (last {len(shown)} of {len(lines)} lines) ====="
    return "\n".join([head, *shown, "=" * len(head)])


# The in-reservation logger. Stdlib + pyserial only; runs under the toolbox python3.
#   logger.py start DIR          daemonize and capture every DUT tty to DIR/dut<N>.log
#   logger.py stop DIR [REASON]  stop it (writing REASON into each log)
REMOTE_LOGGER = r'''
import os, signal, sys, threading, time

MAX_BYTES = 32 * 1024 * 1024


def norm_serial(s):
    return "".join(ch for ch in (s or "") if ch.isalnum()).upper()


def port_by_adapter_serial(want, comports=None):
    """The serial port whose USB serial number is `want` (a C6's USB-JTAG serial is
    its MAC, e.g. 98:88:E0:71:1B:88; compared without separators). A Mac bench gives
    each unit only HITL_ADAPTER_SERIAL: macOS numbers /dev/cu.usbmodem* by USB
    location, so a fixed path can't be baked into its catalog."""
    want = norm_serial(want)
    if not want:
        return ""
    if comports is None:
        try:
            from serial.tools import list_ports
        except Exception:
            return ""
        comports = list_ports.comports()
    for c in comports:
        if norm_serial(getattr(c, "serial_number", "")) == want:
            return c.device
    return ""


def ports():
    """DUT ttys in this reservation: HITL_TTY[_N] (rig units), else HITL_ESP_PORT (the
    phone benches), else the port of HITL_ADAPTER_SERIAL (a Mac bench unit names its
    C6 only by serial), else /dev/ttyACM0 when present."""
    found = []
    for n in range(8):
        p = os.environ.get("HITL_TTY" + ("" if n == 0 else "_%d" % n))
        if p:
            found.append((n, p))
    if not found:
        p = (
            os.environ.get("HITL_ESP_PORT")
            or port_by_adapter_serial(os.environ.get("HITL_ADAPTER_SERIAL"))
            or ("/dev/ttyACM0" if os.path.exists("/dev/ttyACM0") else "")
        )
        if p:
            found.append((0, p))
    return found


def stamp():
    t = time.time()
    return time.strftime("%H:%M:%S", time.gmtime(t)) + ".%03dZ " % int((t % 1) * 1000)


class Log:
    def __init__(self, path):
        self.f = open(path, "ab", buffering=0)
        self.size = os.path.getsize(path)

    def line(self, text):
        if self.size > MAX_BYTES:
            return
        b = (stamp() + text.rstrip("\r\n") + "\n").encode("utf-8", "replace")
        self.f.write(b)
        self.size += len(b)
        if self.size > MAX_BYTES:
            self.f.write(b"[capture] log size cap reached; capture truncated\n")


class KeepOut:
    """Tells the lamp to join no open mesh until it answers, and notes the answer in
    <log>.kept-out (kept_out_cmd). Does nothing without the keep-out file."""

    EVERY_S, TRIES = 1.0, 30  # per opening of the port: a start takes a few seconds
    SETTLE_S = 0.5  # the two lines of an answer come together

    def __init__(self, log):
        self.log, self.note = log, log.f.name + ".kept-out"
        self.wanted = os.path.join(os.path.dirname(log.f.name), "keep-out-of-open-meshes")
        self.again()

    def again(self):
        """The port was opened or the lamp listens: an earlier answer no longer counts."""
        self.tries, self.next, self.half = self.TRIES, 0.0, 0.0
        try:
            os.unlink(self.note)
        except OSError:
            pass

    def done(self, answer, text):
        self.tries, self.half = 0, 0.0
        with open(self.note + ".new", "w") as f:
            f.write(answer)
        os.replace(self.note + ".new", self.note)
        self.log.line("[capture] " + text)

    def tick(self, ser):
        now = time.monotonic()
        if self.half and now > self.half:
            self.done("in a mesh", "the lamp is in a mesh already")
        if not self.tries or self.half or now < self.next or not os.path.exists(self.wanted):
            return
        self.tries, self.next = self.tries - 1, now + self.EVERY_S
        try:
            ser.write(b"MESH DISCOVER off\n")
        except Exception as e:  # the log stays the witness; the read below sees a lost port
            self.log.line("[capture] could not tell the lamp to join no open mesh: %s" % e)

    def line(self, line):
        if b"[mesh] discovery: in no mesh" in line and b"listening" in line:
            self.again()
        elif not os.path.exists(self.wanted):
            return
        elif b"[mesh] discovery: off (MESH DISCOVER off)" in line:
            if self.tries or self.half:
                self.done("off", "the lamp joins no open mesh")
        elif b"[mesh] discovery off" in line and self.tries:
            # Only a lamp in no mesh adds the line above.
            self.half = time.monotonic() + self.SETTLE_S


def capture(port, log, stop):
    import serial

    ser, buf, last, waiting = None, b"", time.time(), False
    keep_out = KeepOut(log)
    log.line("[capture] started on %s (non-resetting)" % port)
    while not stop.is_set():
        if ser is None:
            try:
                # Linux cdc-acm raises DTR+RTS together on open: (DTR,RTS)=(1,1) leaves
                # the C6 running. Then drop RTS FIRST, then DTR, ending at (0,0). The
                # other order passes through (0,1) = EN low = a chip reset, which is
                # what made pyserial's dtr=False/rts=False (and hitl-monitor) reset
                # the board on attach. (1,0) only straps GPIO9 if a reset lands in
                # that instant.
                s = serial.Serial(port, 115200, timeout=0.2)
                try:
                    s.rts = False
                    s.dtr = False
                except Exception:  # no modem lines (e.g. a pty): nothing to reset
                    pass
                ser = s
                keep_out.again()
                if waiting:
                    log.line("[capture] %s is back" % port)
                waiting = False
            except Exception:
                if not waiting:
                    log.line("[capture] waiting for %s" % port)
                waiting = True
                stop.wait(0.2)
                continue
        keep_out.tick(ser)
        try:
            chunk = ser.read(4096)
        except Exception as e:
            log.line("[capture] %s disconnected (%s) - reset/re-enumeration?" % (port, type(e).__name__))
            try:
                ser.close()
            except Exception:
                pass
            ser, waiting = None, True
            continue
        if chunk:
            buf += chunk
            last = time.time()
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                log.line(line.decode("utf-8", "replace"))
                keep_out.line(line)
        elif buf and time.time() - last > 0.5:
            log.line(buf.decode("utf-8", "replace"))  # flush a partial line
            buf = b""
    if buf:
        log.line(buf.decode("utf-8", "replace"))
    if ser is not None:
        try:
            ser.close()
        except Exception:
            pass


def guarded(port, log, stop):
    try:
        capture(port, log, stop)
    except Exception as e:  # never die silently: the log is the only witness
        log.line("[capture] FAILED on %s: %s: %s" % (port, type(e).__name__, e))


def run(d, stop):
    threads = []
    ps = ports()
    if not ps:
        Log(os.path.join(d, "dut0.log")).line("[capture] no DUT serial port in this reservation")
        return
    for n, p in ps:
        t = threading.Thread(target=guarded, args=(p, Log(os.path.join(d, "dut%d.log" % n)), stop), daemon=True)
        t.start()
        threads.append(t)
    for t in threads:
        t.join()


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def read_pid(d):
    try:
        return int(open(os.path.join(d, "pid")).read().strip())
    except Exception:
        return 0


def held_ports(d):
    try:
        return set(l.strip() for l in open(os.path.join(d, "ports")) if l.strip())
    except Exception:
        return set()


def reap_orphans(d, mine):
    """Stop another reservation's logger still holding one of our ports. A Mac rig runs
    every reservation on the host's one /tmp with no container to tear down, so a client
    that never fetched (a cancelled CI run, a killed test) leaves its logger reading the
    C6 forever: every later esptool on that port then fails with "multiple access on
    port" (main red 2026-12-20, both mac-2 android units). Units are exclusive, so a
    logger on our port belongs to a reservation that is over."""
    parent = os.path.dirname(d.rstrip("/")) or "/"
    base = os.path.basename(d.rstrip("/"))
    prefix = "hitl-serial"  # REMOTE_DIR's name: remote_dir() appends -<reservation id>
    reaped = []
    try:
        names = os.listdir(parent)
    except OSError:
        return reaped
    for name in names:
        other = os.path.join(parent, name)
        if name == base or not name.startswith(prefix) or not os.path.isdir(other):
            continue
        pid = read_pid(other)
        if pid and alive(pid) and held_ports(other) & mine:
            stop(other, "reaped: its port was taken by reservation dir %s" % d)
            reaped.append(other)
    return reaped


def start(d):
    pid = read_pid(d)
    if pid and alive(pid):
        return
    mine = set(p for _, p in ports())
    if mine:
        reap_orphans(d, mine)
        for n, _ in ports():  # before the caller can ask: an answer from before doesn't count
            try:
                os.unlink(os.path.join(d, "dut%d.log.kept-out" % n))
            except OSError:
                pass
        with open(os.path.join(d, "ports"), "w") as f:
            f.write("\n".join(sorted(mine)) + "\n")
    if os.fork():
        for _ in range(50):  # parent: wait for the daemon to write its pid
            if read_pid(d) and alive(read_pid(d)):
                break
            time.sleep(0.05)
        return
    os.setsid()
    if os.fork():
        os._exit(0)
    devnull = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(devnull, fd)
    open(os.path.join(d, "pid"), "w").write(str(os.getpid()))
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    try:
        run(d, stop)
    finally:
        os._exit(0)


def stop(d, reason):
    pid = read_pid(d)
    if pid and alive(pid):
        os.kill(pid, signal.SIGTERM)
        for _ in range(60):
            if not alive(pid):
                break
            time.sleep(0.05)
        else:
            os.kill(pid, signal.SIGKILL)
    try:
        os.unlink(os.path.join(d, "pid"))
    except OSError:
        pass
    if reason:
        for name in os.listdir(d):
            if name.endswith(".log"):
                Log(os.path.join(d, name)).line("[capture] " + reason)


if __name__ == "__main__":
    action, d = sys.argv[1], sys.argv[2]
    if action == "start":
        start(d)
        print("serial-capture: " + (", ".join(p for _, p in ports()) or "none"))
    elif action == "stop":
        stop(d, " ".join(sys.argv[3:]))
    elif action == "kept-out":
        end, answer = time.monotonic() + float(sys.argv[3]), ""
        while not answer and time.monotonic() < end:
            try:
                answer = open(os.path.join(d, "dut0.log.kept-out")).read()
            except OSError:
                time.sleep(0.2)
        print(answer or "no answer")
    elif action == "dump":
        stop(d, "capture stopped at release")
        for name in sorted(os.listdir(d)):
            if name.endswith(".log"):
                sys.stdout.write("@@@HITL-SERIAL-FILE " + name + "\n")
                sys.stdout.write(open(os.path.join(d, name), encoding="utf-8", errors="replace").read())
        sys.stdout.flush()
'''
