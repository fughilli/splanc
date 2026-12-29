import asyncio
import unittest

import load_mini
import update
from update import oc, pb


class FakeLamp:
    """A lamp that keeps what it is sent and answers get_mesh."""

    node, got = load_mini.N3, []

    def __init__(self, host, port):
        self.out = []

    async def open(self, deadline):
        return None

    async def send(self, frame):
        m = pb.ClientMessage.FromString(frame)
        type(self).got.append(m)
        if m.WhichOneof("msg") == "get_mesh":
            self.out.append(pb.ServerMessage(mesh=pb.MeshInfo(state=pb.MeshState(node=self.node, admin_key=True))).SerializeToString())

    async def recv(self, timeout):
        if not self.out:
            raise TimeoutError("no reply")
        return self.out.pop(0)

    async def close(self):
        pass


class Direct(unittest.TestCase):
    def setUp(self):
        real = update.Lamp
        self.addCleanup(setattr, update, "Lamp", real)
        update.Lamp = FakeLamp
        FakeLamp.node, FakeLamp.got = load_mini.N3, []

    def run_direct(self, change):
        return asyncio.run(load_mini.direct("x", 443, change))

    def kinds(self):
        return [m.WhichOneof("msg") for m in FakeLamp.got]

    def test_the_name_goes_to_board_3_without_the_mesh(self):
        self.assertEqual(self.run_direct(True), "")
        self.assertEqual(self.kinds(), ["get_mesh", "set_topic", "get_mesh"])
        p = FakeLamp.got[1].set_topic
        self.assertEqual((p.publish.set, p.publish.hz, p.publish.mesh_scope, p.publish.prefix), (True, 20, False, "rock/"))
        self.assertEqual((p.name, list(p.values)), ("", []))

    def test_another_lamp_is_left_alone(self):
        FakeLamp.node = load_mini.NA
        self.assertIn("not board 3", self.run_direct(True))
        self.assertEqual(self.kinds(), ["get_mesh"])

    def test_looking_changes_nothing(self):
        self.assertEqual(self.run_direct(False), "")
        self.assertEqual(self.kinds(), ["get_mesh"])


if __name__ == "__main__":
    unittest.main()
