"""Deferred log records on a live DUT console, the rig side.

The player firmware sends each `Log().printf` line as a binary frame (0x02, record,
CRC-8; firmware/player_app/deflog.h) with the printf format string's offset into the
image instead of its text. A rig has no string table for the image it runs, so the
reader asks the board: `LOG ID` (once after each (re)open, and only when a record
needs it, so a console that never sends records is never written to) and
`LOGSTR <off>...` for the strings it meets, batched. Records wait for the answer, in
order with the text around them.

All of that is the one decoder, shared/deflog (Rust), through tools/logstrings.py (its
ctypes binding). Live binds it to a port this process owns:
  * every piece of output carries the time its bytes ARRIVED (feed(data, now)), not
    when a string lookup let it go, so the serial log's host stamps stay right;
  * it never waits forever: re-asks after RETRY_S, and after GIVE_UP_S shows the record
    as `<?fmt @0x... rec=<hex>>` (its bytes kept), as for a record that doesn't render;
  * it never loses bytes: a partial frame cut off by a disconnect is shown as hex, a
    multi-byte UTF-8 character split across reads is put back together;
  * optionally it caches the board's answers per build in `cache_dir`, so the next
    reader of the same image (the next console window, the logger after a pause) asks
    nothing.

Reader (below) is the whole thing for a tool that owns a port: bytes in, decoded and
stamped lines (or text pieces) out, falling back to the raw bytes, never losing them, if
the decoder is missing or fails.

Stdlib only (+ logstrings, whose decoder library the rig image carries:
$SPLANC_DEFLOG_LIB): shipped into the reservation by serial_capture (the always-on
logger) and dut_console (console exchanges), and baked into the rig image's hitl-monitor
(pi/hitl/nix/container.nix).
"""

from __future__ import annotations

import codecs
import time

try:
    import logstrings
except ImportError:  # Reader then passes the console through undecoded (and says why)
    logstrings = None

RETRY_S = 1.0
GIVE_UP_S = 4.0


class Live(logstrings.Decoder if logstrings is not None else object):  # type: ignore[misc]
    """logstrings.Decoder for a port this process owns. `write(bytes)` sends a console
    line to the board. feed()/poll()/give_up()/port_lost()/close() return
    [(arrival time, text)]; held / buf / records / bad_frames / gave_up as the Decoder's."""

    def __init__(self, write, cache_dir: str | None = None, retry_s: float = RETRY_S, give_up_s: float = GIVE_UP_S, clock=time.time):
        self.write = write
        self.clock = clock
        self.tail = b""  # (kept for readers' fallbacks; the UTF-8 state is in the decoder)
        super().__init__(
            (),
            ask=lambda offs: self._send("LOGSTR " + " ".join(str(o) for o in offs)),
            ask_build=lambda: self._send("LOG ID"),
            cache_dir=cache_dir,
            retry_s=retry_s,
            give_up_s=give_up_s,
        )

    def _send(self, line: str) -> None:
        try:
            self.write((line + "\n").encode())
        except Exception:  # noqa: BLE001 — the port went away: the reopen path asks again
            pass

    def _now(self, now):
        return self.clock() if now is None else now

    def feed(self, data: bytes, now: float | None = None) -> list:  # type: ignore[override]
        return self.feed_timed(data, self._now(now))

    def poll(self, now: float | None = None) -> list:  # type: ignore[override]
        """Call while the port is quiet: a frame start that never became a frame is text
        after all; an unfinished UTF-8 character goes out; re-ask / give up."""
        return super().poll(self._now(now))

    def port_lost(self, now: float | None = None) -> list:  # type: ignore[override]
        """The port closed (a reset re-enumerates it): what was held goes out as far as it
        decodes, a cut-off frame as hex. The next records may come from another image (an
        OTA), so the build is asked again."""
        return super().port_lost(self._now(now))

    def close(self, now: float | None = None) -> list:  # type: ignore[override]
        return self.port_lost(now)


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
