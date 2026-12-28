"""Send one line to a DUT's USB console and read the answer: the one place that knows how.

The firmware's console collects characters until a line end and then acts on the whole line
(netstack_transport.cpp). Characters already waiting there glue themselves to the next
command: `abckiosk off` matches nothing, the lamp says nothing, and the test sees a lamp that
ignored it. The likely source is the port itself: a fresh tty has echo on, and `stty` can only
turn it off by opening the port first, so the lamp's own log can be sent straight back to it,
cut off mid-line. Measured on a C6: 20 of 20 commands lost after an echoing reader, 5 of 5
after three characters without a line end.

So: echo off first, and every write starts with a line end. It finishes whatever is waiting;
an empty line does nothing.

Pure string building, so the simulator backend (pyrite_backend._tty) reads the same commands.

exchange_cmd() is the same exchange, decoded: attach a reader, write a command line,
capture the console for a while, print it as text. window_cmd's `cat` can't read the player's deferred-log records (binary frames, deflog.h): a `cat`
has no strings to turn them back into text. This reader owns the port for the window,
so it asks the board for the strings (deflog_live: `LOG ID`, `LOGSTR`) and prints the
console as the firmware meant it. Same timing: the reader attaches first, writes the
line `lead` s later, and reads until `seconds` after the attach (plus up to DRAIN_S
for string answers still in flight). Stdout is written as it decodes, so
provision.stop_on_match can still end it early.

exchange_cmd() is the shell command (for Reservation.ssh / ssh_serialized). It ships
its sources (this module's REMOTE_CONSOLE, deflog_live.py, tools/logstrings.py) on the
command line, so it needs no rig image change. The port stays in plain text in the
command, so serial_capture still pauses the always-on capture around it. With no
python3+pyserial on the rig it runs the old cat recipe (undecoded).
"""

from __future__ import annotations

import base64
import json
import shlex

import serial_capture

TTY = "/dev/ttyACM0"


def raw_cmd(tty: str = TTY) -> str:
    """Raw mode, echo off."""
    return f"stty -F {tty} raw -echo 115200 2>/dev/null"


def write_cmd(line: str | None, tty: str = TTY) -> str:
    """Write `line` on a line of its own; None writes only a line end (wakes the CDC TX)."""
    if line is None:
        return f"printf '\\n' > {tty}"
    return f"printf '\\n%s\\n' {shlex.quote(line)} > {tty}"


def window_cmd(
    seconds: float,
    line: str | None = None,
    lead: float = 0.5,
    pidfile: str | None = None,
    write_timeout: float | None = None,
) -> str:
    """Read the console for `seconds`, writing `line` `lead` s after the reader attached.
    `pidfile` gets the reader's pid; `write_timeout` bounds a write that may block."""
    write = write_cmd(line)
    if write_timeout is not None:
        write = f"timeout {write_timeout:g} sh -c {shlex.quote(write)}"
    mark = f"echo $! > {pidfile}; " if pidfile else ""
    return f"{raw_cmd()}; timeout {seconds:g} cat {TTY} & {mark}sleep {lead:g}; {write}; wait"


# -- decoded exchanges (deferred-log records) ----------------------------------------


DRAIN_S = 1.5

# Runs in the reservation: argv = port seconds lead line wait_tty raw cache_dir
REMOTE_CONSOLE = r'''
import os, signal, sys, time
import serial

stop = []  # SIGTERM (a caller ending the window early): drain and exit
signal.signal(signal.SIGTERM, lambda *_: stop.append(1))

port, seconds, lead = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
line = None if sys.argv[4] == "-" else sys.argv[4][1:]  # "-": write nothing; "=<line>"
wait_tty, raw, cache_dir = float(sys.argv[5]), sys.argv[6] == "1", sys.argv[7] or None
out = sys.stdout.buffer  # bytes: the rig's locale may not be UTF-8


def say(pieces):
    out.write("".join(s for _, s in pieces).encode("utf-8", "replace"))
    out.flush()


ser = None
t_end = time.time() + wait_tty
while True:
    try:
        # A bounded write: a tty write can block (rig-2 once hung a whole ssh on one).
        ser = serial.Serial(port, 115200, timeout=0.05, write_timeout=5)
        try:  # non-resetting: RTS first, then DTR (serial_capture.capture)
            ser.rts = False
            ser.dtr = False
        except Exception:
            pass
        break
    except Exception as e:
        if time.time() >= t_end:
            sys.stderr.write("dut_console: %s: %s\n" % (port, e))
            sys.exit(2)
        time.sleep(0.5)

live = None
if not raw:
    try:
        os.makedirs(cache_dir, exist_ok=True) if cache_dir else None
    except OSError:
        cache_dir = None
    try:
        import deflog_live
        live = deflog_live.Live(ser.write, cache_dir=cache_dir)
    except Exception as e:  # noqa: BLE001
        sys.stderr.write("dut_console: records not decoded (%s)\n" % e)


def feed(chunk):
    global live
    if live is None:
        if chunk:
            out.write(chunk)
            out.flush()
        return
    try:
        say(live.feed(chunk) if chunk else live.poll())
    except Exception as e:  # noqa: BLE001 — never lose the console to a decoder bug
        rest = bytes(live.buf) + bytes(live.tail)
        live = None
        sys.stderr.write("dut_console: decoder failed (%s); raw from here\n" % e)
        feed(rest)


t0 = time.time()
sent = line is None
while True:
    now = time.time()
    if not sent and now - t0 >= lead:
        try:
            ser.write(("\n" + line + "\n").encode())  # a line end first (window_cmd)
        except Exception as e:  # noqa: BLE001 — the answer just won't come; keep reading
            sys.stderr.write("dut_console: write: %s\n" % e)
        sent = True
    if stop or (now - t0 >= seconds and (live is None or not live.held or now - t0 >= seconds + DRAIN_S)):
        break
    try:
        chunk = ser.read(4096)
    except Exception as e:  # the board reset (re-enumeration): the window ends here
        sys.stderr.write("dut_console: %s: %s\n" % (port, type(e).__name__))
        break
    feed(chunk)
if live is not None:
    try:
        say(live.close())
    except Exception:
        pass
    sys.stderr.write("[dut_console] records=%d bad_frames=%d undecoded=%d\n" % (live.records, live.bad_frames, live.gave_up))
else:
    sys.stderr.write("[dut_console] records not decoded (raw)\n")
try:
    ser.close()
except Exception:
    pass
'''.replace("DRAIN_S", repr(DRAIN_S))

# Loads the shipped modules from argv[1] (base64 JSON {name: source}) and runs the console.
_RUNNER = (
    "import base64,json,sys,types\n"
    "src=json.loads(base64.b64decode(sys.argv.pop(1)))\n"
    "for n in ('logstrings','deflog_live'):\n"
    "  if n+'.py' in src:\n"
    "    m=types.ModuleType(n);m.__file__=n+'.py';sys.modules[n]=m\n"
    "    exec(compile(src[n+'.py'],n+'.py','exec'),m.__dict__)\n"
    "exec(compile(src['console'],'dut_console','exec'),{'__name__':'__main__'})\n"
)


def _cat_recipe(
    port: str, line: str | None, seconds: float, lead: float, wait_tty: float, mark: str
) -> str:
    """The old undecoded recipe: the fallback on a rig without python3+pyserial."""
    q = shlex.quote(port)
    wait = (
        f"for _ in $(seq {max(1, int(wait_tty / 0.5))}); do stty -F {q} raw -echo 115200 2>/dev/null && break; "
        "sleep 0.5; done; "
        if wait_tty > 0
        else f"stty -F {q} raw -echo 115200 2>/dev/null; "
    )
    write = (
        "timeout 5 sh -c {}".format(shlex.quote(f"printf '\\n%s\\n' {shlex.quote(line)} > {q}"))
        if line
        else "true"
    )
    return wait + f"timeout {seconds:g} cat {q} & {mark}sleep {lead:g}; " + write + "; wait"


def python_cmd(script: str, args: list[str], python: str = "python3") -> str:
    """Shell command: run `script` (Python source) with `args` as sys.argv[1:], the
    deferred-log decoder installed as importable modules (`from deflog_live import
    Reader`; absent if the tree has none, so a script must guard that import). For a
    rig-side one-off that owns the console itself."""
    src = {"console": script, **serial_capture.decoder_sources()}
    b64 = base64.b64encode(json.dumps(src).encode()).decode()
    return " ".join([python, "-c", shlex.quote(_RUNNER), b64, *(shlex.quote(x) for x in args)])


def exchange_cmd(
    line: str | None,
    seconds: float,
    lead: float = 0.5,
    port: str = "/dev/ttyACM0",
    wait_tty: float = 0.0,
    raw: bool = False,
    cache_dir: str = "/tmp/hitl-deflog",
    pidfile: str | None = None,
) -> str:
    """Shell command: read `port` for `seconds`, writing `line` (+ newline) `lead` s in
    (None: write nothing; "": just the newline, which wakes the C6's CDC TX);
    print the console decoded (raw=True: the bytes as they came). `wait_tty`: keep trying
    to open the port this long (right after a flash it answers ENXIO for a few seconds).
    `cache_dir`: the per-build string cache, shared by every exchange in the reservation
    (keyed by the image's build id, so a shared /tmp on a Mac rig is safe). `pidfile`:
    the reader's pid lands there once it runs; a SIGTERM to it ends the window early
    (what was read, decoded, still comes out)."""
    src = {"console": REMOTE_CONSOLE, **serial_capture.decoder_sources()}
    b64 = base64.b64encode(json.dumps(src).encode()).decode()
    run = (
        f'"$PY" -c {shlex.quote(_RUNNER)} {b64} {shlex.quote(port)} {seconds:g} {lead:g} '
        f"{shlex.quote('-' if line is None else '=' + line)} {wait_tty:g} {1 if raw else 0} {shlex.quote(cache_dir)}"
    )
    mark = f"echo $! > {shlex.quote(pidfile)}; " if pidfile else ""
    if pidfile:
        run += f" & {mark}wait"
    return (
        serial_capture.PY_SELECT
        + 'if [ -n "$PY" ]; then '
        + run
        + "; else "
        + _cat_recipe(port, line, seconds, lead, wait_tty, mark)
        + "; fi"
    )
