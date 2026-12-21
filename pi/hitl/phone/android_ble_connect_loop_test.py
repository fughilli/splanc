"""Offline tests for android_ble_connect_loop's pure parts (no phone, no rig)."""

import os
import time
import unittest

import android_ble_connect_loop as loop

LOGCAT = [
    "12-20 07:21:19.713 17712 17712 I cr_Bluetooth: connectGatt",
    "12-20 07:21:22.105  2006  2436 W bt_stack: [WARNING:bta_gattc_act.cc(1073)] "
    "bta_gattc_conn_cback: cif=3 connected=0 conn_id=0x0003 reason=0x003e",
    "12-20 07:21:22.105  2006  2436 W bt_stack: [WARNING:bta_gattc_act.cc(1073)] "
    "bta_gattc_conn_cback: cif=4 connected=0 conn_id=0x0004 reason=0x003e",
    "12-20 07:21:23.125 17712 17712 I cr_Bluetooth: connectGatt",
    "12-20 07:21:24.025  5786  5869 D BluetoothGatt: onConnectionUpdated() - Device=CC:FD:49:11:32:1A "
    "interval=39 latency=0 timeout=600 status=0",
    "12-20 07:21:24.708  5786  5869 D BluetoothGatt: onConnectionUpdated() - Device=CC:FD:49:11:32:1A "
    "interval=6 latency=0 timeout=500 status=40",
    "12-20 07:21:24.709  2006  2436 W bt_stack: [WARNING:bta_gattc_act.cc(1073)] "
    "bta_gattc_conn_cback: cif=3 connected=0 conn_id=0x0003 reason=0x0028",
]


class LogcatSummaryTest(unittest.TestCase):
    def _result_ok(self):
        a = {"i": 1, "t0": 100000, "t1": 100500, "t2": 101000, "ok": True, "error": None}
        return {"ok": True, "loop": {"attempts": [a]}, "clock_offset_s": 0.0}

    def test_counts_one_reason_per_link_not_per_client(self):
        s = loop.logcat_summary(LOGCAT)
        self.assertEqual(s["connect_gatt"], 2)
        self.assertEqual(s["disc_reasons"], {"0x3e": 1, "0x28": 1})
        self.assertEqual(s["conn_updates"], {"interval=39 status=0": 1, "interval=6 status=40": 1})

    def test_failed_establishment_is_not_a_link_drop(self):
        g = loop.grade({**self._result_ok(), "logcat": LOGCAT[:3]}, "", 0)
        self.assertEqual(g["phone_drops"], {})
        self.assertEqual(g["verdict"], "PASS", g["problems"])

    def test_empty(self):
        self.assertEqual(
            loop.logcat_summary([]), {"connect_gatt": 0, "disc_reasons": {}, "conn_updates": {}}
        )


class GradeTest(unittest.TestCase):
    def _result(self, oks, logcat=()):
        attempts = [
            {
                "i": i + 1,
                "t0": 1000 * (100 + 10 * i),
                "t1": 0,
                "t2": 1000 * (101 + 10 * i),
                "ok": ok,
                "error": None if ok else "Connection attempt failed.",
            }
            for i, ok in enumerate(oks)
        ]
        return {
            "ok": True,
            "loop": {"attempts": attempts},
            "clock_offset_s": 0.0,
            "logcat": list(logcat),
        }

    def test_all_connected_passes(self):
        g = loop.grade(self._result([True, True]), "", 0)
        self.assertEqual(g["verdict"], "PASS", g["problems"])

    def test_failed_connect_fails(self):
        g = loop.grade(self._result([True, False]), "", 0)
        self.assertEqual(g["verdict"], "FAIL")
        self.assertEqual(loop.grade(self._result([True, False]), "", 0.5)["verdict"], "PASS")
        self.assertEqual(g["air"], 1)

    def test_phone_side_drop_or_failed_update_fails(self):
        g = loop.grade(self._result([True], LOGCAT[4:]), "", 0)
        self.assertEqual(g["verdict"], "FAIL")
        self.assertEqual(g["phone_drops"], {"0x28": 1})
        self.assertEqual(g["bad_updates"], {"interval=6 status=40": 1})

    def test_normal_close_is_not_a_drop(self):
        line = LOGCAT[1].replace("reason=0x003e", "reason=0x0016")
        g = loop.grade(self._result([True], [line]), "", 0)
        self.assertEqual(g["verdict"], "PASS", g["problems"])

    def test_setup_loss_is_phone_nosync_not_a_phone_drop(self):
        # The DUT logged the link; the phone lost it in discovery (0x28: it never saw the
        # DUT ack its 7.5 ms update): graded as phone_nosync, not as a phone-side drop.
        r = self._result([False] + [True] * 39)  # 1/40: under the 3% ceiling
        r["loop"]["attempts"][0].update(
            t1=1000 * 100 + 500, conn=True, lost=True, error="GATT Server is disconnected."
        )
        stamp = time.strftime("%H:%M:%S", time.gmtime(100.7)) + ".000Z"
        serial = f"{stamp} [t=1] [ble] link state=7 connected=1 leased=1 disc=0x13\n"
        g = loop.grade({**r, "logcat": LOGCAT[4:]}, serial, 0)
        self.assertEqual(g["phone_nosync"], 1)
        self.assertEqual(g["dropped"], 0)
        self.assertEqual(g["phone_drops"], {})
        self.assertEqual(g["bad_updates"], {})
        self.assertEqual(g["phone_setup_losses"], 1)
        self.assertEqual(g["verdict"], "PASS", g["problems"])
        # Lost once the link was set up: still a drop.
        r["loop"]["attempts"][0]["lost"] = False
        g = loop.grade({**r, "logcat": LOGCAT[4:]}, serial, 0)
        self.assertEqual(g["dropped"], 1)
        self.assertEqual(g["phone_drops"], {"0x28": 1})
        self.assertEqual(g["verdict"], "FAIL")


class TargetLogTest(unittest.TestCase):
    def test_reads_the_target_capture_and_tolerates_a_missing_one(self):
        import tempfile

        with tempfile.NamedTemporaryFile("w", suffix=".log", delete=False) as f:
            f.write("02:20:06.071Z [t=1] [ble] link state=7 connected=1 leased=1 disc=0x00\n")
        try:
            self.assertIn("link state=7", loop.target_serial_log(f.name))
        finally:
            os.unlink(f.name)
        self.assertEqual(loop.target_serial_log("/nonexistent/target.log"), "")

    def test_advertised_name_from_the_boot_log(self):
        boot = (
            '[ble] advertising "Led Widget CE0824" as cc:fd:49:11:32:1a (Improv service)\n'
            "[t=4277] [ble] link state=6 connected=0 leased=0 disc=0x00\n"
        )
        self.assertEqual(loop.advertised_name(boot), "Led Widget CE0824")
        self.assertEqual(loop.advertised_name("no ble here"), "")


class PageTest(unittest.TestCase):
    def test_page_filters_by_name_and_lists_services(self):
        html = loop.page_html()
        self.assertIn(loop.PLAYER_SERVICE, html)
        self.assertIn(loop.IMPROV_SERVICE, html)
        self.assertIn("name: P.get('name')", html)
        self.assertNotIn("%PLAYER%", html)


if __name__ == "__main__":
    unittest.main()
