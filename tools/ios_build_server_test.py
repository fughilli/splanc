"""ios_build_server: one workspace-touching run at a time.

A Mac bench serves several iPhone units from one build server and one checkout,
so two units' runs must not interleave their cap-sync/build/install steps."""

import threading
import time
import unittest

import ios_build_server as srv


class _FakeHandler(srv.Handler):
    """A Handler with no socket: records writes and fakes each task's run."""

    def __init__(self, log, gate=None):  # noqa: D107 — skip BaseHTTPRequestHandler
        self.log = log
        self.gate = gate or {}
        self.out = []

    def _begin_stream(self, content_type="text/plain"):
        pass

    def _write(self, data):
        self.out.append(data)
        return True

    def _run_one(self, name, task, params, env_over=None):
        self.log.append(("start", name, srv._WORKSPACE_LOCK.locked()))
        ev = self.gate.get(name)
        if ev is not None:
            ev.wait(5)
        self.log.append(("end", name))
        return 0


def _run(handler, chain):
    handler._run(chain, {"target": ["00008110-000000000000001E"], "bundle": ["dev.splanc.app"]})


class WorkspaceLockTest(unittest.TestCase):
    def setUp(self):
        srv.CFG.setdefault("workspace", "/nonexistent")

    def tearDown(self):
        self.assertFalse(srv._WORKSPACE_LOCK.locked(), "a run leaked the workspace lock")

    def test_lock_held_for_build_released_for_launch(self):
        log = []
        _run(_FakeHandler(log), "cap-sync,device-build,device-install,device-launch")
        starts = {e[1]: e[2] for e in log if e[0] == "start"}
        self.assertTrue(starts["cap-sync"])
        self.assertTrue(starts["device-install"])
        self.assertFalse(starts["device-launch"])

    def test_second_build_waits_for_first_install(self):
        log = []
        release_a = threading.Event()
        a = _FakeHandler(log, gate={"device-build": release_a})
        b = _FakeHandler(log)
        ta = threading.Thread(target=_run, args=(a, "cap-sync,device-build,device-install"))
        ta.start()
        for _ in range(100):
            if ("start", "device-build", True) in log:
                break
            time.sleep(0.01)
        tb = threading.Thread(target=_run, args=(b, "cap-sync,device-build"))
        tb.start()
        time.sleep(0.2)
        # B is parked on the lock: none of its tasks started while A builds.
        self.assertEqual([e for e in log if e[0] == "start"].count(("start", "cap-sync", True)), 1)
        self.assertTrue(any("waiting" in w for w in b.out))
        release_a.set()
        ta.join(5)
        tb.join(5)
        order = [e[1] for e in log if e[0] == "end"]
        self.assertEqual(
            order, ["cap-sync", "device-build", "device-install", "cap-sync", "device-build"]
        )

    def test_failure_releases_lock(self):
        log = []

        class Failing(_FakeHandler):
            def _run_one(self, name, task, params, env_over=None):
                return 1

        _run(Failing(log), "cap-sync,device-build")

    def test_device_only_runs_never_wait(self):
        srv._WORKSPACE_LOCK.acquire()
        try:
            log = []
            _run(_FakeHandler(log), "device-terminate")
            self.assertEqual(log[0][:2], ("start", "device-terminate"))
        finally:
            srv._WORKSPACE_LOCK.release()


if __name__ == "__main__":
    unittest.main()
