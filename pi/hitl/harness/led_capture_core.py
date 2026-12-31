"""Pure logic for hitl_led_capture (no hardware): which capture failures are worth a retry."""

from __future__ import annotations

import re
import time
from typing import Callable


def acquisition_aborted(text: str) -> bool:
    """Whether a failed `hitl-capture` was an analyzer acquisition abort, not a wire fault.

    The analyzer daemon reports sigrok exiting 0 with an EMPTY .sr file (an fx2lafw USB
    acquisition abort on a busy rig bus) as "trigger ... never fired" with no "after Ns".
    A real missing trigger waits out its deadline and says "never fired after Ns": that
    one is a finding (the DUT sent nothing on the wire) and is never retried.
    """
    return "never fired" in text and " after " not in text


def aborted_twice(text: str) -> bool:
    """Whether the analyzer broker itself acquired twice and got no samples both times.

    hitl-reserve #51 reports an empty acquisition as "acquisition aborted" (not "never
    fired"), acquires once more on its own, and fails only after a second abort, with both
    reports. That one is the analyzer's failure. AbortWait below waits it out.
    """
    return "acquisition aborted twice" in text


_NO_DATA = r"sigrok exit 0, (?:no \.sr written|\.sr \d+ B with 0 B of samples)"
_BOTH_EMPTY = re.compile(rf"\. first: {_NO_DATA}\b.*\. second: {_NO_DATA}\b", re.S)


def both_empty(text: str) -> bool:
    """Whether BOTH reports of a double abort say sigrok ended normally without any data.

    Only this is worth another try. A trigger that never fired, a wrong exit code or a
    report in another form is not, whatever else the text says."""
    return aborted_twice(text) and _BOTH_EMPTY.search(text) is not None


class AbortWait:
    """Waits out a double abort (#840, #851): the analyzer's state can outlast the broker's
    immediate second acquisition. After one, wait WAIT_S and acquire again, at most TRIES
    more times, none started later than WINDOW_S after the first, and with at most RUN_S of
    waiting in one test run. Every double abort is counted and printed.

    Only for a lamp showing a picture that stays: a later acquisition then answers the same
    question. A test for which the moment matters must not use this."""

    WAIT_S = 10.0
    TRIES = 3
    WINDOW_S = 60.0
    RUN_S = 180.0

    def __init__(
        self,
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], float] = time.monotonic,
        log: Callable[[str], None] = lambda m: print(m, flush=True),
    ) -> None:
        self._sleep, self._now, self._log = sleep, now, log
        self.aborts = 0  # double aborts in this test run
        self.waited = 0.0
        self.retries = 0  # those of the last acquire()

    def acquire(self, once: Callable[[], tuple[int, str]]) -> tuple[int, str]:
        """once() -> (exit code, output), again after a double abort. Returns the last
        result: a success, a failure of another kind (at once), or the last double abort."""
        t0 = self._now()
        self.retries = 0
        while True:
            rc, out = once()
            if rc == 0:
                if self.retries:
                    self._log(
                        f"[capture] the analyzer works again, {self._now() - t0:.0f} s after its"
                        f" first double abort (try {self.retries} of {self.TRIES})"
                    )
                return rc, out
            if not both_empty(out):
                return rc, out
            self.aborts += 1
            again = (
                self.retries < self.TRIES
                and self._now() - t0 + self.WAIT_S <= self.WINDOW_S
                and self.waited + self.WAIT_S <= self.RUN_S
            )
            self._log(
                f"[capture] double abort {self.aborts} of the analyzer in this test: "
                + (
                    f"waiting {self.WAIT_S:.0f} s, then try {self.retries + 1} of {self.TRIES}"
                    if again
                    else "no further try"
                )
                + f". {out.strip()[-1500:]}"
            )
            if not again:
                return rc, out
            self._sleep(self.WAIT_S)
            self.waited += self.WAIT_S
            self.retries += 1


def capture_request(device: str, samples: int, pin: str | None = None) -> dict:
    """The analyzer broker's capture request. `pin` is listened to for this request only;
    None takes the unit's tap from the rig's channel map."""
    body: dict = {"op": "capture", "unit": device, "samples": samples}
    if pin:
        body["channels"] = [pin]
    return body


def tap_of(channel_map: dict, device: str) -> str | None:
    """The first analyzer channel the rig's map gives `device`: its own entry, else the
    default one ("" in the broker's map, "default" in older ones)."""
    entry = channel_map.get(device) or channel_map.get("") or channel_map.get("default") or {}
    chans = entry.get("channels") or []
    return chans[0] if chans else None


def reacquired_note(res: dict) -> str | None:
    """The log line for a capture the broker got only on its second acquisition.

    hitl-reserve #51 returns the first, aborted acquisition's report as `reacquired`
    beside the pixels: sigrok's exit code and stderr, what came back, and what the other
    devices on the analyzer's USB bus did meanwhile. None when the first acquisition worked.
    """
    r = res.get("reacquired")
    if not r:
        return None
    peers = ", ".join(
        f"{p.get('unit') or p.get('dev')} {p.get('urbs', 0)} urbs"
        + (" (re-enumerated)" if p.get("reenumerated") else "")
        for p in r.get("bus_peers") or []
    )
    # hitl-reserve #61 runs sigrok with its debug log: the reason is at the end.
    err = " ".join((r.get("stderr") or "").split())[-600:]
    return (
        f"[capture] the analyzer's first acquisition was empty (sigrok exit {r.get('exit_code')},"
        f" {r.get('sample_bytes', 0)} B of samples, ran {r.get('run_ms')} ms of a"
        f" {r.get('window_ms')} ms window); the broker's second one gave these pixels."
        f" Bus {r.get('bus', '?')} meanwhile: {peers or r.get('bus_unseen') or 'no other device'}."
        + (f" Before the second: {r['reset']}." if r.get("reset") else "")
        + (f" sigrok: {err}" if err else "")
    )
