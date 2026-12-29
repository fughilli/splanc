"""rig_root_login: only a host that is up AND says no counts as refused."""

import rig_root_login as rl

TS = "tailscale: tailnet policy does not permit you to SSH to this node\n"
# What a CI runner got from the rigs (run 52305240357).
TS_1_82 = "tailscale: failed to evaluate SSH policyConnection closed by 100.64.0.1 port 22\n"


def test_verdicts():
    assert rl.verdict(True, 255, "", TS) == "refused"
    assert rl.verdict(True, 255, "", TS_1_82) == "refused"
    assert rl.verdict(True, 255, "", "root@rig: Permission denied (publickey).") == "refused"
    assert rl.verdict(True, 0, rl.MARK + "\n", "") == "OPEN"
    # Logged in, then cut off: still a login.
    assert rl.verdict(False, None, rl.MARK + "\n", "timeout") == "OPEN"


def test_silence_proves_nothing():
    assert rl.verdict(True, 255, "", "ssh: connect to host rig port 22: timed out") == "unclear"
    assert rl.verdict(True, 255, "", "ssh: Could not resolve hostname rig") == "unclear"
    assert rl.verdict(True, None, "", "timeout") == "unclear"
    assert rl.verdict(False, 255, "", TS) == "unclear"
    assert rl.verdict(True, 1, "", "sh: cannot run") == "unclear"


def _run(monkeypatch, by_host):
    monkeypatch.setattr(rl, "reachable", lambda h: True)
    monkeypatch.setattr(rl, "login", lambda h: by_host[h])
    monkeypatch.setattr(rl, "port_silent", lambda h: False)
    return rl.main(list(by_host))


def test_exit_codes(monkeypatch):
    no, yes, hm = (255, "", TS), (0, rl.MARK, ""), (None, "", "timeout")
    assert _run(monkeypatch, {"a": no, "b": no}) == 0
    assert _run(monkeypatch, {"a": no, "b": yes, "c": hm}) == 1
    assert _run(monkeypatch, {"a": no, "b": hm}) == 2
    assert rl.main([]) == 2


def test_a_port_ci_cannot_reach_is_closed_only_while_the_host_is_up():
    err = "ssh: connect to host rig port 22: Connection timed out"
    assert rl.verdict(True, 255, "", err, silent=True) == "closed"
    assert rl.verdict(True, None, "", "timeout", silent=True) == "closed"
    assert rl.verdict(False, 255, "", err, silent=True) == "unclear"
    assert rl.verdict(True, 255, "", err, silent=False) == "unclear"
    # A login that worked counts, whatever the port check said a moment later.
    assert rl.verdict(True, 0, rl.MARK, "", silent=True) == "OPEN"


def test_no_ssh_server_is_not_a_closed_port(monkeypatch):
    def fails(exc):
        def connect(*a, **k):
            raise exc

        return connect

    monkeypatch.setattr(rl.socket, "create_connection", fails(TimeoutError()))
    assert rl.port_silent("rig")
    monkeypatch.setattr(rl.socket, "create_connection", fails(ConnectionRefusedError()))
    assert not rl.port_silent("rig")


def test_exit_code_with_closed_ports(monkeypatch):
    monkeypatch.setattr(rl, "login", lambda h: (255, "", "Connection timed out"))
    monkeypatch.setattr(rl, "port_silent", lambda h: True)
    monkeypatch.setattr(rl, "reachable", lambda h: True)
    assert rl.main(["a", "b"]) == 0
    # The daemon stopped answering in between: the silence proves nothing.
    answers = iter([True, False])
    monkeypatch.setattr(rl, "reachable", lambda h: next(answers))
    assert rl.main(["a"]) == 2
