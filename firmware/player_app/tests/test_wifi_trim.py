"""Gate: an image without the vendor's access point code (wifi_trim.cpp, #2021) has nobody
who asks for it, and really is without it.

- The driver's esp_wifi_set_mode is called only by the guard that refuses access point mode,
  and the guard only by the transport's radio_bringup, which asks for station mode.
- The access point's configuration and netif calls are absent (the :wifi_trim link options
  already make a call to one a link error, in every image that has the cut).
- The code the cut is for is gone.
- The stand-in crypto table is constant data in flash, not filled in by a constructor.
"""

import os
import re
import subprocess
import unittest

from python.runfiles import runfiles

GUARD = "__wrap_esp_wifi_set_mode"
CRYPTO_TABLE = " g_wifi_default_wpa_crypto_funcs"
MAY_ASK = re.compile(r"radio_bringup")
ABSENT = [
    # callers' side: what starting an access point needs
    "esp_wifi_set_config",
    "esp_netif_create_default_wifi_ap",
    # the vendor code the cut leaves out
    "hostap_input",
    "wifi_softap_start",
    "wifi_create_softap",
    "hostap_init",
    "wpa_sm_rx_eapol",
    "sae_prepare_commit",
    "ieee80211_register_ftm_timer",
]


def callers(disassembly: str) -> dict[str, set[str]]:
    """Callee -> the functions that call or jump to it."""
    out: dict[str, set[str]] = {}
    cur = ""
    for line in disassembly.splitlines():
        m = re.match(r"^[0-9a-f]+ <(.+)>:$", line)
        if m:
            cur = m[1]
            continue
        m = re.search(r"<([^>+]+)>$", line)
        if m and m[1] != cur:
            out.setdefault(m[1], set()).add(cur)
    return out


class CallersTest(unittest.TestCase):
    def test_near_and_far_calls(self):
        text = (
            "42000000 <a>:\n42000000:\tjal\t42000010 <b>\n"
            "42000010 <b>:\n42000012:\tjalr\t16(ra) # 42000030 <c>\n42000014:\tj\t42000010 <b>\n"
        )
        self.assertEqual(callers(text), {"b": {"a"}, "c": {"b"}})


class WifiTrimTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        r = runfiles.Create()
        objdump = r.Rlocation(os.environ["OBJDUMP"])
        cls.images = {}
        for path in os.environ["ELFS"].split():
            elf = r.Rlocation(path)
            dis = subprocess.run(
                [objdump, "-d", "--no-show-raw-insn", elf],
                capture_output=True,
                text=True,
                check=True,
            ).stdout
            syms = subprocess.run(
                [objdump, "-t", elf], capture_output=True, text=True, check=True
            ).stdout
            table = [x.split() for x in syms.splitlines() if x.endswith(CRYPTO_TABLE)]
            cls.tables = {**getattr(cls, "tables", {}), path: [t[-3] for t in table]}
            cls.images[path] = (callers(dis), {s.split()[-1] for s in syms.splitlines() if s})

    def test_nobody_asks_for_an_access_point(self):
        for path, (calls, _) in self.images.items():
            with self.subTest(path):
                self.assertEqual(calls.get("esp_wifi_set_mode"), {GUARD})
                asks = calls.get(GUARD, set())
                self.assertTrue(asks, "the guard has no caller: is the check still right?")
                self.assertEqual({a for a in asks if not MAY_ASK.search(a)}, set())

    def test_the_code_is_gone(self):
        for path, (_, syms) in self.images.items():
            with self.subTest(path):
                self.assertIn(GUARD, syms)
                self.assertEqual([s for s in ABSENT if s in syms], [])

    def test_the_crypto_table_is_constant(self):
        for path, sections in self.tables.items():
            with self.subTest(path):
                self.assertEqual(sections, [".flash.rodata"])


if __name__ == "__main__":
    unittest.main()
