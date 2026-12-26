"""Pure logic for hitl_led_capture (no hardware): which capture failures are worth a retry."""

from __future__ import annotations


def acquisition_aborted(text: str) -> bool:
    """Whether a failed `hitl-capture` was an analyzer acquisition abort, not a wire fault.

    The analyzer daemon reports sigrok exiting 0 with an EMPTY .sr file (an fx2lafw USB
    acquisition abort on a busy rig bus) as "trigger ... never fired" with no "after Ns".
    A real missing trigger waits out its deadline and says "never fired after Ns": that
    one is a finding (the DUT sent nothing on the wire) and is never retried.
    """
    return "never fired" in text and " after " not in text
