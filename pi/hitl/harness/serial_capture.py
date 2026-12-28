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

The player firmware logs deferred records (binary frames, firmware/player_app/deflog.h)
by default. The logger decodes them before it splits lines (deflog_live + the one decoder,
tools/logstrings.py, shipped beside logger.py by install_cmd): it asks the board for the
build (`LOG ID`) and the strings it meets (`LOGSTR`) on the port it owns, and caches the
answers per build in its dir. Plain text (the ROM, direct Serial lines, a panic) passes
through unchanged; a record it can't decode is logged as its hex, never dropped.

The client-side helpers here are pure (no ssh) so they unit-test offline.
"""

from __future__ import annotations

import base64
import os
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
    return bool(PORT_USER.search(cmd))


def _logger(action: str, remote_dir: str, *extra: str) -> str:
    args = " ".join(shlex.quote(a) for a in extra)
    return (
        f'[ -n "$PY" ] && "$PY" {remote_dir}/logger.py {action} {remote_dir} {args} '
        ">/dev/null 2>&1"
    ).rstrip()


def _repo_tools_logstrings() -> str:
    """tools/logstrings.py in a source checkout (pi/hitl/harness -> repo root)."""
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.normpath(os.path.join(here, "..", "..", "..", "tools", "logstrings.py"))


def decoder_paths() -> dict[str, str]:
    """{module file name: local path} of the deferred-log decoder the rig-side readers
    import: tools/logstrings.py (the one decoder; //tools:logstrings_lib, a dep of
    :harness, else the checkout's file) and deflog_live.py (this directory)."""
    here = os.path.dirname(os.path.abspath(__file__))
    paths = {"deflog_live.py": os.path.join(here, "deflog_live.py")}
    try:
        import logstrings  # //tools:logstrings_lib

        paths["logstrings.py"] = os.path.abspath(logstrings.__file__)
    except ImportError:
        paths["logstrings.py"] = _repo_tools_logstrings()
    return paths


# Rig-side scripts that read the player's console and import deflog_live from their own
# directory: Reservation.scp_to / put ship the decoder beside them (console_companions).
CONSOLE_READERS = frozenset(
    {"led_freeze_probe.py", "mesh_serial_bridge.py", "rejoin_probe.py"}
)


def console_companions(locals_: list[str]) -> list[str]:
    """The decoder files to ship with `locals_` (none unless one is a console reader)."""
    names = {os.path.basename(p) for p in locals_}
    if not names & CONSOLE_READERS:
        return []
    return [p for n, p in sorted(decoder_paths().items()) if n not in names and os.path.exists(p)]


def decoder_sources() -> dict[str, str]:
    """{module file name: source} of decoder_paths(). Read at install time, never
    copied, so the rig always runs this tree's decoder. Empty when either is missing: the
    readers then pass the console through undecoded (and say so)."""
    out = {}
    for name, path in decoder_paths().items():
        try:
            with open(path, encoding="utf-8") as f:
                out[name] = f.read()
        except OSError:
            return {}
    return out


def install_cmd(remote_dir: str = REMOTE_DIR) -> str:
    """Shell command that writes the logger (and the record decoder it imports) into the
    reservation and starts it. Prints `serial-capture: <ports>` (or
    `serial-capture: none`) for the caller."""
    files = {"logger.py": REMOTE_LOGGER, **decoder_sources()}
    args = " ".join(
        f"{name} {base64.b64encode(src.encode()).decode()}" for name, src in files.items()
    )
    # Python, not mkdir/base64(1): the rig reservation shell is a minimal busybox.
    write = (
        "import base64,os,sys;d=sys.argv[1];os.makedirs(d,exist_ok=True);a=sys.argv[2:]\n"
        "for i in range(0,len(a),2):open(os.path.join(d,a[i]),'wb').write(base64.b64decode(a[i+1]))"
    )
    return (
        PY_SELECT
        + 'if [ -z "$PY" ]; then echo "serial-capture: no python3 with pyserial"; exit 0; fi; '
        + f'"$PY" -c {shlex.quote(write)} {remote_dir} {args} && '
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

# The deferred-log decoder (deflog_live.py + tools/logstrings.py), written beside this file
# by install_cmd. Without it the console is captured undecoded, as before.
try:
    _here = os.path.dirname(os.path.abspath(globals().get("__file__") or ""))
    if globals().get("__file__") and _here not in sys.path:
        sys.path.insert(0, _here)
    import deflog_live
    DECODER_ERR = ""
except Exception as _e:  # noqa: BLE001
    deflog_live = None
    DECODER_ERR = "%s: %s" % (type(_e).__name__, _e)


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


def stamp(t=None):
    t = time.time() if t is None else t
    return time.strftime("%H:%M:%S", time.gmtime(t)) + ".%03dZ " % int((t % 1) * 1000)


class Log:
    def __init__(self, path):
        self.f = open(path, "ab", buffering=0)
        self.size = os.path.getsize(path)

    def line(self, text, t=None):
        if self.size > MAX_BYTES:
            return
        b = (stamp(t) + text.rstrip("\r\n") + "\n").encode("utf-8", "replace")
        self.f.write(b)
        self.size += len(b)
        if self.size > MAX_BYTES:
            self.f.write(b"[capture] log size cap reached; capture truncated\n")


class Lines:
    """Decoded console text -> stamped log lines. A line is stamped when its newline
    ARRIVED (a record: when its frame did), even if a string lookup held it back."""

    def __init__(self, log):
        self.log, self.text, self.t = log, "", None

    def add(self, pieces):
        for t, s in pieces:
            self.text += s
            self.t = t
            while "\n" in self.text:
                line, self.text = self.text.split("\n", 1)
                self.log.line(line, t)

    def flush(self):
        if self.text:
            self.log.line(self.text)
            self.text = ""


def capture(port, log, stop):
    import serial

    ser, buf, last, waiting = None, b"", time.time(), False
    log.line("[capture] started on %s (non-resetting)" % port)
    # Deferred-log records (0x02 frames) are decoded before line splitting; the strings
    # come from the board (LOG ID / LOGSTR on this port) and are cached per build in the
    # capture dir. Plain text passes through unchanged.
    live, lines = None, Lines(log)
    port_box = [None]

    def write(b):
        if port_box[0] is not None:
            port_box[0].write(b)

    if deflog_live is not None:
        live = deflog_live.Live(write, cache_dir=os.path.dirname(log.f.name) or None)
    else:
        log.line("[capture] deferred-log records NOT decoded (%s)" % DECODER_ERR)

    def decode(fn, *a):
        """live.<fn>(...) into the log; on a decoder bug, fall back to raw for good."""
        nonlocal live
        try:
            lines.add(fn(*a))
            return True
        except Exception as e:  # noqa: BLE001 — never lose the console to a decoder bug
            held = []
            for item in getattr(live, "held", []):
                held.append((time.time(), item if isinstance(item, str) else "<?rec %s>\n" % item.hex()))
            rest = bytes(getattr(live, "buf", b"")) + bytes(getattr(live, "tail", b""))
            live = None
            lines.add(held)
            lines.flush()
            log.line("[capture] record decoder failed (%s: %s); raw from here" % (type(e).__name__, e))
            return rest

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
                port_box[0] = ser
                if waiting:
                    log.line("[capture] %s is back" % port)
                waiting = False
            except Exception:
                if not waiting:
                    log.line("[capture] waiting for %s" % port)
                waiting = True
                stop.wait(0.2)
                continue
        try:
            chunk = ser.read(4096)
        except Exception as e:
            log.line("[capture] %s disconnected (%s) - reset/re-enumeration?" % (port, type(e).__name__))
            try:
                ser.close()
            except Exception:
                pass
            ser, waiting = None, True
            port_box[0] = None
            if live is not None:
                decode(live.port_lost, time.time())
                lines.flush()
            continue
        if live is not None:
            if chunk:
                last = time.time()
                r = decode(live.feed, chunk, last)
                if r is not True:
                    buf += r  # the decoder's undecoded bytes, raw
                    chunk = b""
            else:
                r = decode(live.poll, time.time())
                if r is not True:
                    buf += r
                elif lines.text and time.time() - last > 0.5 and not live.held:
                    lines.flush()  # a partial line
            if live is not None:
                continue
        if chunk:
            buf += chunk
            last = time.time()
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            log.line(line.decode("utf-8", "replace"))
        if not chunk and buf and time.time() - last > 0.5:
            log.line(buf.decode("utf-8", "replace"))  # flush a partial line
            buf = b""
    if live is not None:
        decode(live.close, time.time())
    lines.flush()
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
    elif action == "dump":
        stop(d, "capture stopped at release")
        for name in sorted(os.listdir(d)):
            if name.endswith(".log"):
                sys.stdout.write("@@@HITL-SERIAL-FILE " + name + "\n")
                sys.stdout.write(open(os.path.join(d, name), encoding="utf-8", errors="replace").read())
        sys.stdout.flush()
'''
