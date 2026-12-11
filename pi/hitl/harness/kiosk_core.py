"""Pure verdict for the kiosk-mode HITL gate (hitl_kiosk.py, docs/design/kiosk-mode.md).

The driver records one `Check` per assertion, grouped by phase. A phase cut short (a
reboot that never comes back, a BLE scan that never saw the board) FAILS, like a failed
check (D-648). No DUT, or a failed flash or provisioning, fails in the driver too: never
a SKIP.
"""

from __future__ import annotations

from dataclasses import dataclass, field

PASS, FAIL, SKIP = "PASS", "FAIL", "SKIP"

# Phases in run order. "setup" failing before kiosk is enabled is a bench/infra
# problem only when the DUT never answered; a setup assertion that ran is graded.
PHASES = (
    "setup",
    "enable",
    "refuse",
    "visitor",
    "reboot",
    "revert",
    "ble",
    "unlock",
    "console",
    "driver",
)

# What every refused op must come back as.
LOCKED = "kiosk_locked"


@dataclass
class Check:
    phase: str
    name: str
    ok: bool
    detail: str = ""


@dataclass
class Run:
    reached: bool = False  # a baseline hello -> welcome on the DUT
    checks: list[Check] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)  # phases cut short: each FAILS (D-648)

    def check(self, phase: str, name: str, ok: bool, detail: str = "") -> bool:
        self.checks.append(Check(phase, name, bool(ok), detail))
        return bool(ok)

    def skip(self, phase: str, why: str) -> None:
        self.skipped.append(f"{phase}:{why}")


def refused(reply: dict | None) -> bool:
    """A refusal is exactly an error reply with code kiosk_locked."""
    return bool(reply) and reply.get("type") == "error" and reply.get("code") == LOCKED


def uniform(reply: dict, slot: int) -> float | None:
    """One float of get_effect_uniforms' `current` (slot-keyed <= 4-float chunks)."""
    for c in reply.get("current", []) or []:
        base = int(c.get("slot", 0))
        vals = c.get("value", []) or []
        if base <= slot < base + len(vals):
            return float(vals[slot - base])
    return None


def near(a: float | None, b: float, tol: float = 0.02) -> bool:
    return a is not None and abs(a - b) <= tol


def verdict(run: Run) -> str:
    """PASS only when the DUT was reached, every check ran and held, and no phase was cut
    short. Anything else FAILS (D-648: a reboot that never reconnects, a BLE scan or
    transport that never reached the board, or a run with no checks is a DUT/firmware/rig
    fault, never a SKIP). `SKIP` stays exported for importers; this never returns it."""
    if not run.reached or run.skipped or not run.checks:
        return FAIL
    if any(not c.ok for c in run.checks):
        return FAIL
    return PASS


def failures(run: Run) -> list[str]:
    out = [] if run.reached else ["the DUT was never reached"]
    out += [f"{c.phase}/{c.name}: {c.detail}" for c in run.checks if not c.ok]
    out += [f"{s.split(':', 1)[0]}: did not run ({s.split(':', 1)[-1]})" for s in run.skipped]
    if run.reached and not run.checks and not run.skipped:
        out.append("no check ran")
    return out


def result_line(run: Run, fw: str | None = None) -> str:
    by_phase: dict[str, list[bool]] = {}
    for c in run.checks:
        by_phase.setdefault(c.phase, []).append(c.ok)
    parts = [f"{p}={sum(v)}/{len(v)}" for p in PHASES if (v := by_phase.get(p)) is not None]
    if run.skipped:
        parts.append("skipped=" + ",".join(run.skipped))
    return f"RESULT kiosk verdict={verdict(run)} fw={fw} " + " ".join(parts)
