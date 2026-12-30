"""Pure logic for the TLS bad-record-MAC HITL test (tls_badmac_netstack).

The bug it guards: a client record that fails its MAC makes mbedTLS send a fatal
BAD_RECORD_MAC alert from INSIDE mbedtls_ssl_read. That call never passes through
the dynamic-buffer port's --wrap shims, so the alert used to be encrypted into the
37-byte idle TX buffer and overran it by 2 bytes; the next close_notify freed the
buffer and the C6 panicked with "CORRUPT HEAP: Bad tail". Fixed by
@embedded nix/mbedtls_src.nix (fughilli/embedded#15).

The driver forces that path on purpose: a TLS handshake, then one application-data
record with a ciphertext byte flipped. Each attempt ends in one of the outcomes
below; this module holds the outcome taxonomy and the verdict so they are
unit-tested (//pi/hitl/tests:test_tls_badmac).
"""

from __future__ import annotations

from dataclasses import dataclass

ALERT = "alert"  # the DUT answered with a TLS alert (bad_record_mac): the expected path
CLOSED = "closed"  # the DUT closed without an alert we could read
TIMEOUT = "timeout"  # no answer within the deadline
CONNECT_FAIL = "connect_fail"  # TCP connect or the TLS handshake itself failed

OUTCOMES = (ALERT, CLOSED, TIMEOUT, CONNECT_FAIL)

PASS = "PASS"
FAIL = "FAIL"

# Serial markers of a crash/reboot. "CORRUPT HEAP" is the signature of this bug.
CRASH_MARKERS = (
    "CORRUPT HEAP",
    "assert failed",
    "Guru Meditation",
    "abort()",
    "Backtrace:",
    "rst:0xc (SW_CPU)",
    "Rebooting...",
)


def classify_alert(text: str) -> str:
    """Bucket the client's view of how the DUT answered the tampered record.

    `text` is the SSL error string the client raised (or "" for a clean EOF).
    OpenSSL names the alert it received, e.g. "SSLV3_ALERT_BAD_RECORD_MAC".
    """
    t = text.upper()
    if "ALERT" in t:
        return ALERT
    if "TIMEOUT" in t or "TIMED OUT" in t:
        return TIMEOUT
    return CLOSED


def crash_lines(serial: str) -> list[str]:
    """The serial lines that show a crash or reboot."""
    return [ln for ln in serial.splitlines() if any(m in ln for m in CRASH_MARKERS)]


@dataclass
class Tally:
    attempts: int = 0
    alert: int = 0
    closed: int = 0
    timeout: int = 0
    connect_fail: int = 0
    unrecovered: int = 0  # a clean handshake failed after the tampered attempt

    def add(self, outcome: str, recovered: bool) -> None:
        self.attempts += 1
        setattr(self, outcome, getattr(self, outcome) + 1)
        if not recovered:
            self.unrecovered += 1


def verdict(t: Tally, serial: str, min_attempts: int) -> tuple[str, list[str]]:
    """PASS iff the DUT survived every tampered record and kept serving.

    * no crash/reboot line on the serial console (the regression);
    * at least `min_attempts` attempts ran;
    * every attempt reached the DUT (completed a handshake) and the DUT answered
      it (an alert, or a close) rather than going dark; and
    * a clean TLS handshake worked after every attempt.
    """
    reasons = []
    crashes = crash_lines(serial)
    if crashes:
        reasons.append(f"crash on serial: {crashes[0].strip()}")
    if t.attempts < min_attempts:
        reasons.append(f"only {t.attempts}/{min_attempts} attempts ran")
    if t.connect_fail:
        reasons.append(f"{t.connect_fail} attempts could not connect/handshake")
    if t.timeout:
        reasons.append(f"{t.timeout} attempts got no answer")
    if t.unrecovered:
        reasons.append(f"{t.unrecovered} attempts left the server unable to handshake")
    if t.attempts and t.alert == 0:
        reasons.append("the DUT never sent a bad_record_mac alert (path not exercised)")
    return (FAIL if reasons else PASS), reasons


def result_line(t: Tally, status: str) -> str:
    return (
        f"RESULT tls_badmac verdict={status} attempts={t.attempts} alert={t.alert} "
        f"closed={t.closed} timeout={t.timeout} connect_fail={t.connect_fail} "
        f"unrecovered={t.unrecovered}"
    )
