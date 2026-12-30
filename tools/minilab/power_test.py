import asyncio
import contextlib
import io
import unittest

import power
import update
from update import pb


class FakeLamp:
    got = []

    def __init__(self, host):
        self.out = []

    async def open(self, deadline):
        return pb.Welcome(brightness=0.25)

    async def send(self, frame):
        m = pb.ClientMessage.FromString(frame)
        kind = m.WhichOneof("msg")
        type(self).got.append(m)
        if kind == "get_mesh":
            self.out.append(pb.ServerMessage(mesh=pb.MeshInfo(state=pb.MeshState(node=0xA388))))
        if kind == "get_board_power":
            p = pb.BoardPowerState(supported=True, led_supply_mv=12000, ports=[pb.BoardPowerPort(trips=6)])
            self.out.append(pb.ServerMessage(board_power_state=p))

    async def recv(self, timeout):
        return self.out.pop(0).SerializeToString()

    async def close(self):
        pass


class Power(unittest.TestCase):
    def setUp(self):
        self.addCleanup(setattr, update, "Lamp", update.Lamp)
        self.addCleanup(setattr, power.asyncio, "sleep", asyncio.sleep)
        update.Lamp, FakeLamp.got = FakeLamp, []

        async def now(_):
            return None

        power.asyncio.sleep = now

    def go(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = asyncio.run(power.run(power.parse(["x", *argv])))
        return code, out.getvalue(), [m for m in FakeLamp.got if m.WhichOneof("msg").startswith("set_")]

    def test_reading_sends_no_change(self):
        code, out, sets = self.go()
        self.assertEqual((code, sets), (0, []))
        self.assertIn("stored 12000 mV", out)
        self.assertIn("trips 6", out)

    def test_a_change_needs_go_and_the_right_lamp(self):
        self.assertEqual(self.go("--node", "a388", "--volts", "5")[2], [])
        code, _, sets = self.go("--node", "927c", "--volts", "5", "--go")
        self.assertEqual((code, sets), (1, []))

    def test_each_change_is_sent_alone(self):
        _, _, s = self.go("--node", "a388", "--ports", "0", "--go")
        self.assertTrue(s[-1].set_board_power.HasField("port_enable_mask"))
        self.assertFalse(s[-1].set_board_power.HasField("led_supply_mv"))
        _, _, s = self.go("--node", "a388", "--volts", "12", "--go")
        self.assertEqual(s[-1].set_board_power.led_supply_mv, 12000)
        self.assertFalse(s[-1].set_board_power.HasField("port_enable_mask"))
        _, _, s = self.go("--node", "a388", "--brightness", "0.25", "--go")
        self.assertEqual(s[-1].set_brightness.brightness, 0.25)


if __name__ == "__main__":
    unittest.main()
