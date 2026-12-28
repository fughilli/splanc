"""minilab.py check must not restart a board whose fresh install isn't marked valid yet."""

import minilab


class Port:
    """A console with a clock: (second, bytes) pairs, read one second at a time."""

    def __init__(self, *said):
        self.t, self.said = 0.0, list(said)

    def read(self):
        self.t += 1.0
        if self.said and self.said[0][0] <= self.t:
            return self.said.pop(0)[1]
        return b""


def run(*said):
    p = Port(*said)
    try:
        return minilab.settle(p, clock=lambda: p.t), p.t
    except OSError as e:
        return str(e), p.t


def test_settle():
    valid = b"[ota] healthy after 20010 ms: marked valid\n"
    # Said in two pieces; not before it is said.
    assert run((5, b"[ota] layout=loader+app pending=1\n"), (20, valid[:30]), (21, valid[30:])) == (
        "valid",
        21.0,
    )
    # Nothing said: past the firmware's own deadline (120 s), never earlier.
    how, t = run()
    assert how == "old" and t >= 120
    # A restart starts the wait again.
    how, t = run((100, b"[boot] reset_reason=USB (11)\n"))
    assert how == "old" and t >= 220
    # The loader starts the app after a flash; without the app it is the recovery program.
    boot = b"[loader] booting the app\n"
    assert run((3, boot), (9, b"[boot] reset_reason=SW (3)\n"), (29, valid)) == ("valid", 29.0)
    assert run((3, boot))[0] == "recovery"
    assert "restarting" in run(*((60 * i, b"[boot] reset_reason=PANIC\n") for i in range(1, 20)))[0]


if __name__ == "__main__":
    test_settle()
    print("ok")
