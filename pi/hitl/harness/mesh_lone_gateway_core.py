"""Pure logic for the `mesh_lone_gateway` HITL (#708, desk D-634): what the logic analyzer
read off a lamp's LED wire, and the gate. No hardware here; unit-tested in
//pi/hitl/tests:test_mesh_lone_gateway_core.

The probe effects are solid colours (every LED the same), so the wire says exactly which
effect is on and how bright: `lit` is the set of wire byte positions that carry light, and
`level` how much. Byte positions, not colours: the check doesn't depend on the strip's
colour order, only on three probe effects lighting three different positions.
"""

from __future__ import annotations

from statistics import median

Pixel = tuple[int, int, int]

# A wire byte above this (of 255) carries light; below it is off. The probe effects drive
# full-scale or a gain-scaled primary, so lit bytes are far above it even dimmed.
LIT = 6


def whole_frame(pixels: list[Pixel], n: int) -> list[Pixel] | None:
    """One whole, untorn n-LED frame out of an analyzer capture, or None.

    The analyzer arms on the first rising edge of the line, and every WS2812 bit starts
    with one: a capture armed while a frame is on the wire starts mid-frame, and the
    decoder reads that frame's tail bit-shifted (blue 0,0,255 read as 0,248,7: the same
    bits, 5 late) until the reset gap, then whole frames. `pixels[:n]` then mixes the
    shifted tail with the next frame (CI: 8 shifted + 8 true LEDs, median level halved).
    The shifted head is shorter than a frame, so some offset below n starts whole frames:
    take the first window that the next n pixels repeat (a static probe effect repeats
    every frame). For a solid strip any such window is the frame; its rotation does not
    matter to `lit`/`level`, which take medians over the strip.
    """
    if n <= 0:
        return None
    for off in range(n):
        win = pixels[off : off + n]
        if len(win) == n and pixels[off + n : off + 2 * n] == win:
            return list(win)
    return None


def lit(pixels: list[Pixel], threshold: int = LIT) -> tuple[int, ...]:
    """The byte positions (0, 1, 2) whose median over the strip carries light."""
    if not pixels:
        return ()
    return tuple(i for i in range(3) if median(p[i] for p in pixels) > threshold)


def level(pixels: list[Pixel], pos: int) -> float:
    """The median wire value of byte position `pos` over the strip (0 with no pixels)."""
    if not pixels:
        return 0.0
    return float(median(p[pos] for p in pixels))


def uniform_strip(pixels: list[Pixel], tol: int = 12) -> bool:
    """Every LED shows the same colour (within `tol` per byte): a solid probe effect, not a
    leftover animation or a torn frame."""
    if not pixels:
        return False
    for i in range(3):
        vals = [p[i] for p in pixels]
        if max(vals) - min(vals) > tol:
            return False
    return True


def reply_error(replies: list[dict]) -> str | None:
    """The first refusal among a change's direct replies: an `error`, or a `mesh` reply whose
    result carries a send error (the NO_MEMBERS / NO_MESH the lone gateway answered before
    #708). None when the change went through."""
    for m in replies:
        t = m.get("type")
        if t == "error":
            return f"error {m.get('code') or m.get('message') or m}"
        if t == "mesh":
            r = m.get("result") or {}
            e = r.get("error")
            if e and e != "MESH_SEND_OK":
                return str(e)
    return None


def admin_refusal(reply: dict | None) -> str | None:
    """Why a `mesh.admin` request (provision / unlock) was not accepted, or None if it was.
    The reply's admin status is an enum name whose success value is MESH_ADMIN_OK (that is
    not a refusal); no reply, or a reply that is not a mesh admin answer, is one."""
    if not reply:
        return "no reply"
    if reply.get("type") == "error":
        return f"error {reply.get('code') or reply.get('message') or reply}"
    a = reply.get("admin") if reply.get("type") == "mesh" else None
    if a is None:
        return f"not an admin reply: {str(reply)[:120]}"
    e = a.get("error", "MESH_ADMIN_OK")
    return None if e == "MESH_ADMIN_OK" else str(e)


def check_effect(pixels: list[Pixel], want: tuple[int, ...]) -> str | None:
    """A solid probe effect shows on the wire as exactly the `want` positions lit."""
    if len(pixels) == 0:
        return "no pixels captured"
    got = lit(pixels)
    if got != want:
        return f"lit {got}, want {want}"
    if not uniform_strip(pixels):
        return "the strip is not one solid colour"
    return None


def check_scaled(before: list[Pixel], after: list[Pixel], pos: int, ratio: float) -> str | None:
    """`after` is `before` scaled by about `ratio` on byte position `pos`. The colour LUT
    (gamma) and 8-bit rounding bend the exact factor, so the gate is: the level moved in
    the right direction by at least half of what `ratio` asks, and a dimmed strip is still
    lit (a change that blanked it is a failure too)."""
    b, a = level(before, pos), level(after, pos)
    if b <= LIT:
        return f"nothing lit before ({b:.0f})"
    got = a / b
    if ratio < 1:
        ok = a > LIT and got <= 1 - (1 - ratio) / 2
    else:
        ok = got >= 1 + (ratio - 1) / 2
    if not ok:
        return f"level {b:.0f} -> {a:.0f} (x{got:.2f}), want about x{ratio:.2f}"
    return None


def verdict(steps: list[dict]) -> tuple[bool, list[str]]:
    """PASS iff every step ran and passed. A step is {name, fail (None when it passed)}; a
    step that never ran is a failure too (the run stopped before it)."""
    why = [f"{s['name']}: {s['fail']}" for s in steps if s.get("fail")]
    if not steps:
        why.append("no steps ran")
    return (not why, why)
