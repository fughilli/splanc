"""Deferred log records on a live DUT console, the rig side (tools/logstrings.py does the
decoding; this adds what a reader that owns the port needs).

The player firmware sends each `Log().printf` line as a binary frame (0x02, record,
CRC-8; firmware/player_app/deflog.h) with the printf format string's offset into the
image instead of its text. A rig has no string table for the image it runs, so the
reader asks the board: `LOG ID` (once after each (re)open, and only when a record
needs it, so a console that never sends records is never written to) and
`LOGSTR <off>...` for the strings it meets, batched. Records wait for the answer, in
order with the text around them.

On top of logstrings.Decoder, Live:
  * stamps every piece of output with the time its bytes ARRIVED (feed(data, now)), not
    when a string lookup let it go, so the serial log's host stamps stay right;
  * never waits forever: re-asks after RETRY_S, and after GIVE_UP_S shows the record as
    `<?fmt @0x... rec=<hex>>` (its bytes kept), as for a record that doesn't render;
  * never loses bytes: a partial frame cut off by a disconnect is shown as hex, a
    multi-byte UTF-8 character split across reads is put back together;
  * optionally caches the board's answers per build in `cache_dir`, so the next reader
    of the same image (the next console window, the logger after a pause) asks nothing.

Reader (below) is the whole thing for a tool that owns a port: bytes in, decoded and
stamped lines (or text pieces) out, falling back to the raw bytes, never losing them, if
the decoder is missing or fails.

Stdlib only (+ logstrings): shipped into the reservation by serial_capture (the
always-on logger) and dut_console (console exchanges), and baked into the rig image's
hitl-monitor (pi/hitl/nix/container.nix).
"""

from __future__ import annotations

import codecs
import json
import os
import time
from collections import deque

try:
    import logstrings
except ImportError:  # Reader then passes the console through undecoded (and says why)
    logstrings = None

# A frame start (0x02) whose frame never completes within this is a stray byte: text.
STALE_FRAME_S = 0.5
# Offsets per LOGSTR line: the firmware's console line buffer is 128 bytes and it reads at
# most 16 offsets per line (serial_log.h log_console).
LOGSTR_MAX = 12
RETRY_S = 1.0
GIVE_UP_S = 4.0


def _fmt_offset(rec: bytes) -> int | None:
    """The format string offset of a fmt record (None for a text or malformed one)."""
    try:
        if rec[1] != logstrings.KIND_FMT:
            return None
        i = logstrings._In(rec, 2)
        i.uv()  # t_ms
        return i.uv()
    except (IndexError, ValueError):
        return None


class Live(logstrings.Decoder if logstrings is not None else object):  # type: ignore[misc]
    """logstrings.Decoder for a port this process owns. `write(bytes)` sends a console
    line to the board. feed()/poll()/port_lost()/close() return [(arrival time, text)]."""

    def __init__(
        self,
        write,
        cache_dir: str | None = None,
        retry_s: float = RETRY_S,
        give_up_s: float = GIVE_UP_S,
        clock=time.time,
    ):
        super().__init__(())
        self.write = write
        self.cache_dir = cache_dir
        self.retry_s, self.give_up_s = retry_s, give_up_s
        self.clock = clock
        self.now = clock()
        self.times: deque = deque()  # arrival time of each item in self.held
        self.id_sent = False
        self.blocked_since: float | None = None
        self.retries = 0
        self.given_up: set[int] = set()  # offsets the board never answered: don't wait again
        self.gave_up = 0  # records shown undecoded
        self.tail = b""  # (kept for readers' fallbacks; the UTF-8 state is in self.utf8)
        self.utf8 = codecs.getincrementaldecoder("utf-8")("replace")
        self.in_record = False
        self.qline = bytearray()  # the current line, to tell `[logstr] <off> ?` from ""
        self.missing: set[int] = set()  # offsets the board says hold no string
        self.buf_t = 0.0  # when self.buf (a frame being received) last grew
        self.buf_n = 0
        self.loaded: set = set()
        self.saved_n: dict = {}

    # -- logstrings.Decoder hooks ----------------------------------------------------------

    def _use(self, b) -> None:
        super()._use(b)
        self._load_cache(b)

    def _lookup(self, off: int):
        s = super()._lookup(off)
        if s == b"" and off in self.missing and self.table is not None and self.table.data is None:
            # The board answered `[logstr] <off> ?` (no string there): show the record's
            # bytes rather than render it as an empty format (which would drop it).
            self.given_up.add(off)
            return None
        return s

    def _text(self, raw: bytes) -> str:
        # logstrings stores both `[logstr] <off> ?` and an empty string's answer as b"":
        # note which offsets were "?" (an empty string is a real argument, e.g. "%s%s").
        self.qline += raw
        while b"\n" in self.qline:
            line, _, rest = bytes(self.qline).partition(b"\n")
            self.qline = bytearray(rest)
            m = logstrings.LOGSTR_RE.search(line)
            if m and m.group(2) == b"?":
                self.missing.add(int(m.group(1)))
        if len(self.qline) > 4096:
            del self.qline[:-4096]
        super()._text(raw)  # the build / LOGSTR lines
        if self.in_record:  # a text record is whole
            return raw.decode("utf-8", "replace")
        # Plain console text: a character split across reads is put back together.
        return self.utf8.decode(raw)

    def _emit(self, text: str):
        self.times.append(self.now)
        yield from super()._emit(text)

    def _record(self, rec: bytes):
        if rec[1] != logstrings.KIND_TEXT:
            self.times.append(self.now)  # a text record goes through _emit
        self.in_record = True
        try:
            yield from super()._record(rec)
        finally:
            self.in_record = False

    def _flush(self):
        while self.held:
            item = self.held[0]
            if isinstance(item, str):
                text = item
            else:
                try:
                    _, text = logstrings.render(item, self._lookup)
                except logstrings.Unknown as u:
                    if u.off not in self.given_up:
                        self._ask(u.off)
                        return
                    self.gave_up += 1
                    text = self._undecoded(item, u.off)
                except ValueError:
                    self.gave_up += 1
                    text = self._undecoded(item, None)
            self.held.pop(0)
            self.blocked_since = None
            self.retries = 0
            yield (self.times.popleft(), text)

    # -- asking the board ------------------------------------------------------------------

    def _send(self, line: str) -> None:
        try:
            self.write((line + "\n").encode())
        except Exception:  # noqa: BLE001 — the port went away: the reopen path asks again
            pass

    def _ask(self, off: int) -> None:
        if self.blocked_since is None:
            self.blocked_since = self.now
        if off in self.asked:
            return
        offs = [off]
        for rec in self.held:
            o = None if isinstance(rec, str) else _fmt_offset(rec)
            if (
                o is not None
                and o not in offs
                and o not in self.asked
                and o not in self.given_up
                and self._lookup(o) is None
            ):
                offs.append(o)
        offs = offs[:LOGSTR_MAX]
        if self.table is None:
            # The build first: answers only count for a known image, and its strings may
            # be cached already. The build line's arrival flushes, which asks again.
            if not self.id_sent:
                self._send("LOG ID")
                self.id_sent = True
            return
        self.asked.update(offs)
        self._send("LOGSTR " + " ".join(str(o) for o in offs))

    @staticmethod
    def _undecoded(rec: bytes, off: int | None) -> str:
        at = f" @{off:#x}" if off is not None else ""
        return f"<?fmt{at} rec={rec.hex()}>\n"

    # -- the stream ------------------------------------------------------------------------

    def feed(self, data: bytes, now: float | None = None) -> list:  # type: ignore[override]
        self.now = self.clock() if now is None else now
        out = self._feed_raw(data)
        if len(self.buf) != self.buf_n:
            self.buf_n, self.buf_t = len(self.buf), self.now
        return out

    def poll(self, now: float | None = None) -> list:
        """Call while the port is quiet: a frame start that never became a frame is
        text after all; an unfinished UTF-8 character goes out; re-ask / give up."""
        self.now = self.clock() if now is None else now
        out = []
        if self.buf and self.now - self.buf_t > STALE_FRAME_S:
            stuck = bytes(self.buf)
            del self.buf[:]
            self.bad_frames += 1
            out += self._emit("\x02")
            out += self._feed_raw(stuck[1:])
            self.buf_n, self.buf_t = len(self.buf), self.now
        if not self.buf:
            rest = self.utf8.decode(b"", final=True)
            if rest:
                out += self._emit(rest)
        if self.held and self.blocked_since is not None:
            waited = self.now - self.blocked_since
            if waited >= self.give_up_s:
                out += self.give_up()
            elif waited >= self.retry_s * (self.retries + 1):
                self.retries += 1
                self.asked.clear()
                if self.table is None:
                    self.id_sent = False
                out += list(self._flush())
        self.save_cache()
        return out

    def _feed_raw(self, data: bytes) -> list:
        out = []
        for x in logstrings.Decoder.feed(self, data):
            # A str is a byte that wasn't a frame: in order, behind any held records.
            out.extend([x] if isinstance(x, tuple) else self._emit(x))
        return out

    def give_up(self) -> list:
        """Stop waiting for the board: show every held record as far as it decodes."""
        out = []
        while self.held:
            item = self.held.pop(0)
            t = self.times.popleft()
            if isinstance(item, str):
                out.append((t, item))
                continue
            try:
                _, text = logstrings.render(item, self._lookup)
            except logstrings.Unknown as u:
                self.given_up.add(u.off)
                self.gave_up += 1
                text = self._undecoded(item, u.off)
            except ValueError:
                self.gave_up += 1
                text = self._undecoded(item, None)
            out.append((t, text))
        self.blocked_since = None
        self.retries = 0
        return out

    def port_lost(self, now: float | None = None) -> list:
        """The port closed (a reset re-enumerates it): what was held goes out as far as it
        decodes, a cut-off frame as hex. The next records may come from another image (an
        OTA), so the build is asked again."""
        self.now = self.clock() if now is None else now
        out = self.give_up()
        if self.buf:
            out.append((self.now, f"<?partial frame {bytes(self.buf).hex()}>\n"))
            del self.buf[:]
        rest = self.utf8.decode(b"", final=True)
        if rest:
            out.append((self.now, rest))
        self.table = None
        self.id_sent = False
        self.asked.clear()
        self.given_up.clear()
        self.missing.clear()
        self.save_cache()
        return out

    def close(self, now: float | None = None) -> list:
        return self.port_lost(now)

    # -- the per-build string cache --------------------------------------------------------

    def _cache_path(self, b) -> str | None:
        if not self.cache_dir:
            return None
        return os.path.join(self.cache_dir, "logstrings-%08x-%d-%08x.json" % tuple(b))

    def _load_cache(self, b) -> None:
        p = self._cache_path(b)
        if not p or b in self.loaded or self.table is None:
            return
        self.loaded.add(b)
        try:
            with open(p) as f:
                for k, v in json.load(f).items():
                    self.table.extra.setdefault(int(k), bytes.fromhex(v))
        except (OSError, ValueError, AttributeError):
            pass
        self.saved_n[b] = len(self.table.extra)

    def save_cache(self) -> None:
        t = self.table
        p = self._cache_path(t.build) if t is not None and t.data is None else None
        if not p or self.saved_n.get(t.build) == len(t.extra):
            return
        self.saved_n[t.build] = len(t.extra)
        known = {str(k): v.hex() for k, v in t.extra.items() if v}
        try:
            tmp = "%s.%d.tmp" % (p, os.getpid())
            with open(tmp, "w") as f:
                json.dump(known, f)
            os.replace(tmp, p)
        except OSError:
            pass


class Reader:
    """A console reader's decoding, for any tool that owns the port: feed it what the
    port gives, get text back. `write(bytes)` sends console lines to the board (the
    LOG ID / LOGSTR questions); `decode=False` (or no logstrings module) passes the bytes
    through as UTF-8 text, as a reader did before records. A decoder failure falls back
    to that for good, keeping every byte (`error` says why).

      pieces(chunk, now) -> [(t, text)]   text as it decodes (chunk b"": a quiet port)
      pieces_lost(now)   -> [(t, text)]   the port went away, or the end: what was held
      feed(chunk, now)   -> [(t, line)]   whole lines, without the newline (nor a final
                                          \\r), stamped with their newline's arrival
      lost(now)          -> [(t, line)]   the port went away (a reset re-enumerates it)
      close(now)         -> [(t, line)]   the end: everything held, and a partial line
      partial()          -> str           the unterminated line so far (taken)
    """

    def __init__(self, write=None, decode: bool = True, cache_dir: str | None = None, clock=time.time):
        self.clock = clock
        self.live = None
        self.error = ""
        self.utf8 = codecs.getincrementaldecoder("utf-8")("replace")
        self.text = ""
        if not decode:
            self.error = "decoding off"
        elif logstrings is None:
            self.error = "no logstrings module"
        else:
            self.live = Live(write or (lambda b: None), cache_dir=cache_dir, clock=clock)

    @property
    def decoding(self) -> bool:
        return self.live is not None

    @property
    def waiting(self) -> bool:
        """Records are held for a string answer (worth reading a little longer)."""
        return self.live is not None and bool(self.live.held)

    def _call(self, fn, *a) -> list:
        try:
            return fn(*a)
        except Exception as e:  # noqa: BLE001 — never lose the console to a decoder bug
            return self._fall_back(e)

    def _fall_back(self, e: Exception) -> list:
        live, self.live = self.live, None
        self.error = "decoder failed (%s: %s); raw from here" % (type(e).__name__, e)
        now = self.clock()
        out = []
        for item in list(getattr(live, "held", [])):
            out.append((now, item if isinstance(item, str) else "<?rec %s>\n" % bytes(item).hex()))
        rest = bytes(getattr(live, "buf", b""))
        if rest:
            out.append((now, self.utf8.decode(rest)))
        return out

    def pieces(self, chunk: bytes, now: float | None = None) -> list:
        now = self.clock() if now is None else now
        if self.live is None:
            return [(now, self.utf8.decode(chunk))] if chunk else []
        if chunk:
            return self._call(self.live.feed, chunk, now)
        return self._call(self.live.poll, now)

    def pieces_lost(self, now: float | None = None) -> list:
        """pieces() for a port that went away, or the end: everything still held."""
        now = self.clock() if now is None else now
        if self.live is not None:
            return self._call(self.live.port_lost, now)
        rest = self.utf8.decode(b"", final=True)
        return [(now, rest)] if rest else []

    def _lines(self, pieces) -> list:
        out = []
        for t, s in pieces:
            self.text += s
            while "\n" in self.text:
                line, self.text = self.text.split("\n", 1)
                out.append((t, line[:-1] if line.endswith("\r") else line))
        return out

    def feed(self, chunk: bytes, now: float | None = None) -> list:
        return self._lines(self.pieces(chunk, now))

    def lost(self, now: float | None = None) -> list:
        now = self.clock() if now is None else now
        if self.live is None:
            return []
        return self._lines(self._call(self.live.port_lost, now))

    def close(self, now: float | None = None) -> list:
        now = self.clock() if now is None else now
        out = self.lost(now)
        rest = self.utf8.decode(b"", final=True)
        if rest:
            out += self._lines([(now, rest)])
        if self.text:
            out.append((now, self.text))
            self.text = ""
        return out

    def partial(self) -> str:
        """The unterminated last line so far (and forget it), "" if none."""
        text, self.text = self.text, ""
        return text[:-1] if text.endswith("\r") else text

    def drop(self) -> None:
        """Forget everything not yet returned (the caller flushed the port's input)."""
        if self.live is not None:
            self._call(self.live.port_lost, self.clock())
        self.text = ""
