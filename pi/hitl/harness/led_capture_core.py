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


def aborted_twice(text: str) -> bool:
    """Whether the analyzer broker itself acquired twice and got no samples both times.

    hitl-reserve #51 reports an empty acquisition as "acquisition aborted" (not "never
    fired"), acquires once more on its own, and fails only after a second abort, with both
    reports. That one is the analyzer's failure, and the harness must not retry it again:
    the broker already did, and logged and counted both.
    """
    return "acquisition aborted twice" in text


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
