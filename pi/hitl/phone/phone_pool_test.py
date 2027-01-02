"""Phone-lane rig selection on fake daemons (no network, no hardware).

The fleet below mirrors the real /status of each daemon on 2026-12-14: mac-mini's
one `ios-phone`, hitl-rig-mac-2's two iPhones + two Motorolas (+ their pin_only
+coil combinations and bare C6s), amd-rig's SDR daemon (:8087) and phone daemon
(:8088, which tailnet discovery doesn't probe), and a C6 rig with a provisioning AP.
"""

from __future__ import annotations

import collections
import json
import os
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import hitl_client
import phone_pool
from hitl_client import Reservation

_REAL_DISCOVER = hitl_client._discover_tailnet_rigs

_ENV = (
    "HITL_SERVER",
    "HITL_DEVICE",
    "HITL_SKU",
    "HITL_HOSTS",
    "HITL_SERVERS",
    "HITL_EXTRA_SERVERS",
    "HITL_EXCLUDE_HOSTS",
    "HITL_TAG",
    "HITL_NEEDS_AP",
    "HITL_WIFI_SSID",
    "HITL_IOS_SERVER",
    "HITL_IOS_UNIT",
    "HITL_ANDROID_SERVER",
    "HITL_ANDROID_UNIT",
    "HITL_PRIORITY",
)


def _unit(name, typ, caps, pin_only=False, active=False):
    u = {"name": name, "type": typ, "capabilities": caps, "active": {"id": "x"} if active else None}
    if pin_only:
        u["pin_only"] = True
    return u


IOS_CAPS = ["camera", "flash", "improv", "ios-device", "real-ble", "web-bluetooth", "wss-app"]
AND_CAPS = ["adb", "camera", "flash", "improv", "real-ble", "web-bluetooth", "wss-app"]
C6_CAPS = ["flash", "improv", "led-strip", "monitor", "wss-app"]


def fleet(mac_mini_busy=False, mac2_busy=(), amd_busy=False):
    def st(units, **kw):
        return {"units": units, "queue_length": 0, **kw}

    mac2 = [
        _unit("ios-16e", "ios-phone", IOS_CAPS, active="ios-16e" in mac2_busy),
        _unit("ios-15", "ios-phone", IOS_CAPS, active="ios-15" in mac2_busy),
        _unit("android-qr", "android-phone", AND_CAPS, active="android-qr" in mac2_busy),
        _unit("android-2m", "android-phone", AND_CAPS, active="android-2m" in mac2_busy),
        _unit("ios-16e+coil", "ios-phone-coil", IOS_CAPS + ["coil"], pin_only=True),
        _unit("android-qr+coil", "android-phone-coil", AND_CAPS + ["coil"], pin_only=True),
        _unit("iphone-16e", "ios-dev", ["ios-device", "real-ble"], pin_only=True),
    ] + [_unit(f"c6-{c}", "esp32c6", C6_CAPS) for c in ("red", "green", "blue", "yellow")]
    return {
        "http://mac-mini:8087": st(
            [_unit("ios-phone", "ios-phone", IOS_CAPS, active=mac_mini_busy)]
        ),
        "http://hitl-rig-mac-2:8087": st(mac2),
        "http://amd-rig:8087": st([_unit("c6-sdr", "esp32c6+hackrf", C6_CAPS, pin_only=True)]),
        "http://amd-rig:8088": st(
            [
                _unit("android-phone", "android-phone", AND_CAPS + ["jtag"], active=amd_busy),
                _unit("android-emu", "android-emu", ["android-emu", "flash"], pin_only=True),
            ]
        ),
        "http://hitl-rig-1:8087": st(
            [_unit("c6-1", "esp32c6", C6_CAPS)], provisioning={"ssid": "hitl-rig-1"}
        ),
    }


# `tailscale status --json` as the tailnet reports it: mac-mini's OS hostname has a
# space; its MagicDNS label is what resolves.
TAILSCALE = {
    "Self": {"HostName": "claude", "DNSName": "claude.tail.ts.net.", "Tags": []},
    "Peer": {
        "a": {
            "HostName": "Mac mini",
            "DNSName": "mac-mini.tail.ts.net.",
            "Online": True,
            "Tags": ["tag:splanc-hitl"],
        },
        "b": {
            "HostName": "hitl-rig-mac-2",
            "DNSName": "hitl-rig-mac-2.tail.ts.net.",
            "Online": True,
            "Tags": ["tag:splanc-hitl"],
        },
        "c": {
            "HostName": "amd-rig",
            "DNSName": "amd-rig.tail.ts.net.",
            "Online": True,
            "Tags": ["tag:splanc-hitl"],
        },
        "d": {
            "HostName": "hitl-rig-1",
            "DNSName": "hitl-rig-1.tail.ts.net.",
            "Online": True,
            "Tags": ["tag:splanc-hitl"],
        },
        "e": {
            "HostName": "hitl-rig-3",
            "DNSName": "hitl-rig-3.tail.ts.net.",
            "Online": False,
            "Tags": ["tag:splanc-hitl"],
        },
        "f": {"HostName": "laptop", "DNSName": "laptop.tail.ts.net.", "Online": True},
    },
}


class _FleetTest(unittest.TestCase):
    def setUp(self) -> None:
        env = {k: v for k, v in os.environ.items() if k not in _ENV}
        p = mock.patch.dict(os.environ, env, clear=True)
        p.start()
        self.addCleanup(p.stop)
        p = mock.patch.object(
            hitl_client, "_discover_tailnet_rigs", lambda: _REAL_DISCOVER(json.dumps(TAILSCALE))
        )
        p.start()
        self.addCleanup(p.stop)
        self.use_fleet(fleet())

    def use_fleet(self, statuses) -> None:
        def fake_get(url, timeout=10.0):
            base, _, path = url.rpartition("/")
            if path == "status" and base in statuses:
                return statuses[base]
            raise OSError(f"unreachable {url}")

        p = mock.patch.object(hitl_client, "_get", fake_get)
        p.start()
        self.addCleanup(p.stop)

    def picks(self, lane, n=200, environ=None, **kw):
        kwargs = phone_pool.reservation_kwargs(lane, dict(environ or {}), **kw)
        return collections.Counter(Reservation(**kwargs)._pick_server() for _ in range(n))


class DiscoveryTest(_FleetTest):
    def test_tagged_online_rigs_by_magicdns_label(self) -> None:
        self.assertEqual(
            _REAL_DISCOVER(json.dumps(TAILSCALE)),
            ["amd-rig", "hitl-rig-1", "hitl-rig-mac-2", "mac-mini"],
        )

    def test_extra_daemons_join_the_discovered_pool(self) -> None:
        self.assertEqual(
            hitl_client._pool(["http://amd-rig:8088"]),
            [
                "http://amd-rig:8087",
                "http://hitl-rig-1:8087",
                "http://hitl-rig-mac-2:8087",
                "http://mac-mini:8087",
                "http://amd-rig:8088",
            ],
        )

    def test_the_c6_pool_has_no_extra_daemons(self) -> None:
        os.environ["HITL_EXTRA_SERVERS"] = "amd-rig:8088"  # a phone-lane knob only
        self.assertNotIn("http://amd-rig:8088", hitl_client._pool())

    def test_exclusions(self) -> None:
        os.environ["HITL_EXCLUDE_HOSTS"] = "hitl-rig-1"
        pool = hitl_client._pool(["amd-rig:8088"], exclude=["hitl-rig-mac-2"])
        self.assertEqual(
            pool, ["http://amd-rig:8087", "http://mac-mini:8087", "http://amd-rig:8088"]
        )


class KwargsTest(unittest.TestCase):
    def test_unpinned_lane_reserves_by_type(self) -> None:
        kw = phone_pool.reservation_kwargs(phone_pool.IOS, {})
        self.assertEqual(
            kw,
            {
                "server": None,
                "owner": "ios-ci",
                "extra_servers": ["http://amd-rig:8088"],
                "needs_ap": False,
                "sku": "ios-phone",
                "require_caps": ["ios-device", "real-ble"],
            },
        )

    def test_extra_servers_env_overrides_the_default(self) -> None:
        kw = phone_pool.reservation_kwargs(phone_pool.ANDROID, {"HITL_EXTRA_SERVERS": "none"})
        self.assertEqual(kw["extra_servers"], [])
        kw = phone_pool.reservation_kwargs(phone_pool.ANDROID, {"HITL_EXTRA_SERVERS": ""})
        self.assertEqual(kw["extra_servers"], ["http://amd-rig:8088"])  # unset CI var
        kw = phone_pool.reservation_kwargs(phone_pool.ANDROID, {"HITL_EXTRA_SERVERS": "a:1, b:2"})
        self.assertEqual(kw["extra_servers"], ["a:1", "b:2"])

    def test_pins_precedence(self) -> None:
        env = {
            "HITL_ANDROID_SERVER": "http://lane:1",
            "HITL_SERVER": "http://gen:1",
            "HITL_DEVICE": "android-2m",
        }
        self.assertEqual(phone_pool.pins(phone_pool.ANDROID, env), ("http://lane:1", "android-2m"))
        self.assertEqual(
            phone_pool.pins(phone_pool.ANDROID, env, server="http://arg:1", unit="u"),
            ("http://arg:1", "u"),
        )
        self.assertEqual(
            phone_pool.pins(phone_pool.IOS, {"HITL_SERVER": "http://gen:1"}), ("http://gen:1", "")
        )

    def test_a_pinned_unit_matches_by_name_not_type(self) -> None:
        kw = phone_pool.reservation_kwargs(phone_pool.IOS, {"HITL_IOS_UNIT": "ios-16e+coil"})
        self.assertEqual(kw["device"], "ios-16e+coil")
        self.assertNotIn("sku", kw)
        self.assertNotIn("require_caps", kw)


class SelectionTest(_FleetTest):
    def test_ios_spreads_over_every_rig_with_a_free_iphone(self) -> None:
        picks = self.picks(phone_pool.IOS)
        self.assertEqual(set(picks), {"http://mac-mini:8087", "http://hitl-rig-mac-2:8087"})
        # weighted by free units: mac-2 has two iPhones, mac-mini one
        self.assertGreater(picks["http://hitl-rig-mac-2:8087"], picks["http://mac-mini:8087"])

    def test_ios_lands_on_mac2_when_mac_mini_is_busy(self) -> None:
        self.use_fleet(fleet(mac_mini_busy=True))
        self.assertEqual(self.picks(phone_pool.IOS), {"http://hitl-rig-mac-2:8087": 200})

    def test_ios_lands_on_mac2_when_mac_mini_is_down(self) -> None:
        statuses = fleet()
        del statuses["http://mac-mini:8087"]
        self.use_fleet(statuses)
        self.assertEqual(self.picks(phone_pool.IOS, n=20), {"http://hitl-rig-mac-2:8087": 20})

    def test_android_reaches_amd_rigs_second_daemon_and_mac2(self) -> None:
        picks = self.picks(phone_pool.ANDROID)
        self.assertEqual(set(picks), {"http://amd-rig:8088", "http://hitl-rig-mac-2:8087"})

    def test_without_the_extra_daemon_android_only_sees_mac2(self) -> None:
        picks = self.picks(phone_pool.ANDROID, environ={"HITL_EXTRA_SERVERS": "none"})
        self.assertEqual(picks, {"http://hitl-rig-mac-2:8087": 200})

    def test_a_full_fleet_queues_where_the_wait_is_shortest(self) -> None:
        self.use_fleet(fleet(mac_mini_busy=True, mac2_busy=("ios-16e", "ios-15")))
        # one busy unit on mac-mini vs two on mac-2, no queue: mac-2's wait is shorter
        self.assertEqual(self.picks(phone_pool.IOS, n=20), {"http://hitl-rig-mac-2:8087": 20})

    def test_no_phone_units_anywhere_fails(self) -> None:
        self.use_fleet({"http://hitl-rig-1:8087": fleet()["http://hitl-rig-1:8087"]})
        kwargs = phone_pool.reservation_kwargs(phone_pool.IOS, {})
        with mock.patch.object(hitl_client.time, "sleep"):
            with self.assertRaises(hitl_client.ReserveError):
                Reservation(**kwargs)._pick_server()

    def test_unit_pin_finds_its_rig_in_the_pool(self) -> None:
        self.assertEqual(
            self.picks(phone_pool.IOS, n=20, unit="ios-16e"), {"http://hitl-rig-mac-2:8087": 20}
        )
        # a pin_only +coil variant is reachable by name only
        self.assertEqual(
            self.picks(phone_pool.IOS, n=20, unit="ios-16e+coil"),
            {"http://hitl-rig-mac-2:8087": 20},
        )

    def test_server_pin_sticks_even_when_busy(self) -> None:
        self.use_fleet(fleet(mac_mini_busy=True))
        self.assertEqual(
            self.picks(phone_pool.IOS, n=20, server="http://mac-mini:8087"),
            {"http://mac-mini:8087": 20},
        )

    def test_routed_away_rig_is_left_out(self) -> None:
        kwargs = phone_pool.reservation_kwargs(phone_pool.IOS, {})
        r = Reservation(**kwargs, exclude_servers=["http://hitl-rig-mac-2:8087"])
        self.assertEqual({r._pick_server() for _ in range(20)}, {"http://mac-mini:8087"})


MAC2_IOS = {"os": "Darwin", "wifi_ssid": "", "wifi_pass": "", "ios_udid": "set"}
MINI_IOS = {"os": "Darwin", "wifi_ssid": "mac-mini-hitl", "wifi_pass": "set", "ios_udid": "set"}
# hitl-rig-mac-2's Android units: a Mac session (esptool + the board's MAC) whose bench
# AP is named for the Android lane only.
MAC2_ANDROID = {
    "os": "Darwin",
    "android_serial": "set",
    "hitl_flash": "",
    "ttyacm0": "",
    "esptool": "yes",
    "adapter_serial": "set",
    "android_wifi_ssid": "hitl-rig-mac-2",
    "android_wifi_pass": "set",
}
AMD_ANDROID = {"os": "Linux", "android_serial": "set", "hitl_flash": "yes", "ttyacm0": "yes"}


class FitnessTest(unittest.TestCase):
    def test_parse_probe(self) -> None:
        out = "os=Darwin\nwifi_ssid=\nwifi_pass=set\nios_udid=set\nnoise line\n"
        self.assertEqual(
            phone_pool.parse_probe(out),
            {"os": "Darwin", "wifi_ssid": "", "wifi_pass": "set", "ios_udid": "set"},
        )

    def test_ios_needs_a_network_only_for_real_ble(self) -> None:
        unfit = phone_pool.unfit_reason
        self.assertIn("HITL_WIFI_SSID", unfit(phone_pool.IOS, "hitl-rig-mac-2", MAC2_IOS, True))
        self.assertEqual(unfit(phone_pool.IOS, "hitl-rig-mac-2", MAC2_IOS, False), "")
        self.assertEqual(unfit(phone_pool.IOS, "hitl-rig-mac-2", MAC2_IOS, True, ssid="X"), "")
        self.assertEqual(unfit(phone_pool.IOS, "mac-mini", MINI_IOS, True), "")
        self.assertIn("UDID", unfit(phone_pool.IOS, "m", {"ios_udid": ""}, False))

    def test_ios_needs_its_iphone_on_usb(self) -> None:
        unfit = phone_pool.unfit_reason
        off = dict(MINI_IOS, ios_attached="no")
        self.assertIn("not attached", unfit(phone_pool.IOS, "m", off, False))
        self.assertEqual(unfit(phone_pool.IOS, "m", dict(MINI_IOS, ios_attached="yes"), False), "")
        # A rig without idevice_id reports nothing: not a reason to route away.
        self.assertEqual(unfit(phone_pool.IOS, "m", MINI_IOS, False), "")

    def test_probe_reports_attachment_without_the_udid(self) -> None:
        self.assertIn("ios_attached=", phone_pool.PROBE_CMD)
        self.assertNotIn('printf "%s" "$HITL_IOS_UDID"', phone_pool.PROBE_CMD)

    def test_android_runs_in_a_linux_rig_container_or_a_mac_session(self) -> None:
        unfit = phone_pool.unfit_reason
        # amd-rig: container toolbox + its lab AP from RIG_WIFI
        self.assertEqual(unfit(phone_pool.ANDROID, "amd-rig", AMD_ANDROID, True), "")
        self.assertIn("HITL_WIFI_SSID", unfit(phone_pool.ANDROID, "rig-x", AMD_ANDROID, True))
        # hitl-rig-mac-2: esptool + the board's MAC + the Android-only bench AP
        self.assertEqual(unfit(phone_pool.ANDROID, "hitl-rig-mac-2", MAC2_ANDROID, True), "")
        no_esptool = dict(MAC2_ANDROID, esptool="")
        self.assertIn("esptool", unfit(phone_pool.ANDROID, "m", no_esptool, True))
        no_mac = dict(MAC2_ANDROID, adapter_serial="")
        self.assertIn("HITL_ADAPTER_SERIAL", unfit(phone_pool.ANDROID, "m", no_mac, True))
        no_ap = dict(MAC2_ANDROID, android_wifi_ssid="", android_wifi_pass="")
        self.assertIn("HITL_ANDROID_WIFI_SSID", unfit(phone_pool.ANDROID, "m", no_ap, True))
        # A Linux session without the container toolbox still can't run it.
        bare = dict(AMD_ANDROID, hitl_flash="")
        self.assertIn("Linux rig container", unfit(phone_pool.ANDROID, "amd-rig", bare, True))

    def test_the_android_only_network_does_not_make_ios_fit(self) -> None:
        # mac-2's iPhones are not on the bench AP: the Android lane's network must not
        # route the iOS real-BLE lane there.
        facts = dict(MAC2_IOS, android_wifi_ssid="hitl-rig-mac-2", android_wifi_pass="set")
        self.assertIn(
            "HITL_WIFI_SSID", phone_pool.unfit_reason(phone_pool.IOS, "hitl-rig-mac-2", facts, True)
        )

    def test_probe_names_the_mac_tools_and_never_prints_a_psk(self) -> None:
        for key in ("esptool=", "adapter_serial=", "android_wifi_ssid=", "android_wifi_pass="):
            self.assertIn(key, phone_pool.PROBE_CMD)
        self.assertIn("${HITL_ANDROID_WIFI_PASS:+set}", phone_pool.PROBE_CMD)
        self.assertNotIn('"$HITL_ANDROID_WIFI_PASS"', phone_pool.PROBE_CMD)

    def test_the_network_file_of_a_rig(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "wifi.env")
            with open(path, "w") as f:
                f.write("HITL_WIFI_SSID=rig-net\nHITL_WIFI_PASS=s3cret\n")
            probe = phone_pool.PROBE_CMD.replace(phone_pool.WIFI_FILE, path)

            def run(cmd: str, **env: str) -> str:
                env = {"PATH": os.environ["PATH"], **env}
                return subprocess.run(
                    ["sh", "-c", cmd], env=env, capture_output=True, text=True, check=True
                ).stdout

            out = run(probe)
            facts = phone_pool.parse_probe(out)
            self.assertEqual((facts["wifi_ssid"], facts["wifi_pass"]), ("rig-net", "set"))
            self.assertNotIn("s3cret", out)
            read = phone_pool.LOAD_WIFI.replace(phone_pool.WIFI_FILE, path)
            self.assertEqual(run(read + 'printf %s "$HITL_WIFI_PASS"'), "s3cret")
            # The session's own network wins; without the file nothing changes.
            own = phone_pool.parse_probe(run(probe, HITL_WIFI_SSID="bench"))
            self.assertEqual((own["wifi_ssid"], own["wifi_pass"]), ("bench", ""))
            os.remove(path)
            self.assertEqual(phone_pool.parse_probe(run(probe))["wifi_ssid"], "")

    def test_resolve_wifi_precedence(self) -> None:
        def no_read():
            raise AssertionError("session PSK read when not needed")

        def read(want):
            return lambda var: {want: "s3cret"}[var]

        self.assertEqual(
            phone_pool.resolve_wifi("amd-rig", AMD_ANDROID, "cli", "pw", no_read), ("cli", "pw")
        )
        self.assertEqual(
            phone_pool.resolve_wifi("amd-rig", AMD_ANDROID, "", "", no_read),
            ("amd-rig-ap", "amd-rig-provision"),
        )
        facts = dict(AMD_ANDROID, wifi_ssid="bench", wifi_pass="set")
        self.assertEqual(
            phone_pool.resolve_wifi("amd-rig", facts, "", "", read("HITL_WIFI_PASS")),
            ("bench", "s3cret"),
        )
        self.assertEqual(phone_pool.resolve_wifi("rig-x", AMD_ANDROID, "", "", no_read), ("", ""))
        # The Android lane's own network wins over the shared one, PSK from its own var.
        both = dict(facts, android_wifi_ssid="droid-ap", android_wifi_pass="set")
        lane = phone_pool.ANDROID
        self.assertEqual(
            phone_pool.resolve_wifi("m", both, "", "", read("HITL_ANDROID_WIFI_PASS"), lane=lane),
            ("droid-ap", "s3cret"),
        )
        # ...but only for that lane.
        self.assertEqual(
            phone_pool.resolve_wifi("m", both, "", "", read("HITL_WIFI_PASS")), ("bench", "s3cret")
        )


class FakeRes:
    """Reservation stand-in: `plan` maps each base URL to (unit, probe facts) and
    `order` is the pick order (first base not excluded). A rig with several units
    maps to a list of (unit, facts): the daemon hands out the first one unless the
    request pins a unit by name."""

    log: list = []

    def __init__(self, order, plan, **kw):
        self.kw, self.order, self.plan = kw, order, plan
        self.server, self._unit, self.released = None, None, False

    def acquire(self):
        left = [b for b in self.order if b not in self.kw["exclude_servers"]]
        if not left:
            raise hitl_client.ReserveError("no reachable host with a matching unit")
        self.server = self.kw.get("server") or left[0]
        units = self.plan[self.server]
        units = units if isinstance(units, list) else [units]
        want = self.kw.get("device")
        self._unit, self._facts = next(u for u in units if not want or u[0] == want)
        FakeRes.log.append(("acquire", self.server, self._unit))

    def ssh(self, cmd, capture=False, timeout=None):
        facts = self._facts
        return SimpleNamespace(stdout="".join(f"{k}={v}\n" for k, v in facts.items()))

    def release(self):
        self.released = True
        FakeRes.log.append(("release", self.server))


def _cls(order, plan):
    return lambda **kw: FakeRes(order, plan, **kw)


class AcquireTest(unittest.TestCase):
    MAC2, MINI = "http://hitl-rig-mac-2:8087", "http://mac-mini:8087"

    def setUp(self) -> None:
        FakeRes.log = []

    def run_acquire(self, order, plan, kwargs=None, needs_wifi=True, lane=phone_pool.IOS):
        def status_of(base):
            units = plan[base] if isinstance(plan[base], list) else [plan[base]]
            caps = list(lane.caps)
            return {
                "units": [
                    {"name": n, "type": lane.unit_type, "capabilities": caps} for n, _ in units
                ]
            }

        return phone_pool.acquire(
            lane,
            kwargs or {"server": None},
            needs_wifi=needs_wifi,
            reservation_cls=_cls(order, plan),
            host_of=hitl_client._host_of,
            log=lambda m: None,
            status_of=status_of,
        )

    def test_keeps_the_lamp_out_of_open_meshes_but_leaves_second_boards_alone(self) -> None:
        sent: list[str] = []

        class Res:
            _serial_on = True

            def __init__(self, unit):
                self._unit = unit

            def _serial_dir(self):
                return "/tmp/hitl-serial-1"

            def ssh(self, cmd, **kw):
                sent.append(cmd)
                raise OSError("gone")  # require_kept_out decides

        logged: list[str] = []
        phone_pool.keep_out_of_open_meshes(Res("ios-16e+second"), logged.append)
        self.assertEqual((sent, logged), ([], []))
        phone_pool.keep_out_of_open_meshes(Res("ios-16e"), logged.append)
        self.assertEqual((len(sent), len(logged)), (1, 1))
        self.assertIn("/tmp/hitl-serial-1/keep-out-of-open-meshes", sent[0])

    def test_the_setup_fails_unless_the_lamp_confirmed(self) -> None:
        class Res:
            keeps_out = True
            answer = "off"

            def _serial_dir(self):
                return "/tmp/hitl-serial-1"

            def ssh(self, cmd, **kw):
                return mock.Mock(stdout=self.answer + "\n", stderr="")

        res, logged = Res(), []
        phone_pool.require_kept_out(res, logged.append)
        self.assertEqual(logged, ["[pool] the lamp joins no open mesh"])
        for answer, says in (
            ("no answer", r"didn't confirm .*\(no answer\)"),
            ("", "nothing read"),
            ("in a mesh", "joined a mesh that isn't the test's"),
        ):
            res.answer = answer
            with self.assertRaisesRegex(SystemExit, says):
                phone_pool.require_kept_out(res, logged.append)
        # Not asked (a second board, no serial log): nothing to check.
        res.keeps_out = False
        phone_pool.require_kept_out(res, logged.append)

    def test_routes_away_from_an_unfit_rig_to_a_fit_one(self) -> None:
        plan = {self.MAC2: ("ios-16e", MAC2_IOS), self.MINI: ("ios-phone", MINI_IOS)}
        res, facts = self.run_acquire([self.MAC2, self.MINI], plan)
        self.assertEqual((res.server, res._unit), (self.MINI, "ios-phone"))
        self.assertEqual(facts["wifi_ssid"], "mac-mini-hitl")
        self.assertEqual(
            FakeRes.log,
            [
                ("acquire", self.MAC2, "ios-16e"),
                ("release", self.MAC2),
                ("acquire", self.MINI, "ios-phone"),
            ],
        )

    def test_a_fit_first_pick_is_kept(self) -> None:
        plan = {self.MAC2: ("ios-16e", MAC2_IOS), self.MINI: ("ios-phone", MINI_IOS)}
        res, _ = self.run_acquire([self.MAC2, self.MINI], plan, needs_wifi=False)
        self.assertEqual(res.server, self.MAC2)
        self.assertFalse(res.released)

    def test_no_fit_rig_left_is_a_fail_naming_every_reason(self) -> None:
        plan = {self.MAC2: ("ios-16e", MAC2_IOS)}
        with self.assertRaises(SystemExit) as cm:
            self.run_acquire([self.MAC2], plan)
        msg = str(cm.exception)
        self.assertTrue(msg.startswith("FAIL: no rig can run the ios journeys"))
        self.assertIn("ios-16e@hitl-rig-mac-2", msg)
        self.assertEqual(FakeRes.log[-1], ("release", self.MAC2))

    def test_a_pinned_unfit_unit_fails_instead_of_moving(self) -> None:
        plan = {self.MAC2: ("ios-16e", MAC2_IOS), self.MINI: ("ios-phone", MINI_IOS)}
        with self.assertRaises(SystemExit) as cm:
            self.run_acquire([self.MAC2, self.MINI], plan, kwargs={"device": "ios-16e"})
        self.assertIn("pinned unit", str(cm.exception))
        self.assertEqual(FakeRes.log, [("acquire", self.MAC2, "ios-16e"), ("release", self.MAC2)])

    def test_a_down_pool_propagates_the_reserve_error(self) -> None:
        with self.assertRaises(hitl_client.ReserveError):
            self.run_acquire([], {})

    # mac-mini serves two iPhone units (ios-phone, ios-phone-2): a problem with one
    # unit's own iPhone moves to its sibling on the same rig, not off the rig.
    def test_an_unplugged_iphone_moves_to_its_sibling_on_the_same_rig(self) -> None:
        off_usb = dict(MINI_IOS, ios_attached="no")
        ok = dict(MINI_IOS, ios_attached="yes")
        plan = {
            self.MINI: [("ios-phone-2", off_usb), ("ios-phone", ok)],
            self.MAC2: ("ios-16e", MAC2_IOS),
        }
        res, _ = self.run_acquire([self.MINI, self.MAC2], plan)
        self.assertEqual((res.server, res._unit), (self.MINI, "ios-phone"))
        self.assertEqual(
            FakeRes.log,
            [
                ("acquire", self.MINI, "ios-phone-2"),
                ("release", self.MINI),
                ("acquire", self.MINI, "ios-phone"),
            ],
        )

    def test_a_rig_problem_leaves_the_rig_without_trying_siblings(self) -> None:
        # mac-2 has no bench network: both its iPhones are unfit for real BLE, so the
        # lane leaves the rig at once.
        plan = {
            self.MAC2: [("ios-16e", MAC2_IOS), ("ios-15", MAC2_IOS)],
            self.MINI: ("ios-phone", MINI_IOS),
        }
        res, _ = self.run_acquire([self.MAC2, self.MINI], plan)
        self.assertEqual(res.server, self.MINI)
        self.assertNotIn(("acquire", self.MAC2, "ios-15"), FakeRes.log)

    def test_every_unit_on_a_rig_unfit_then_the_rig_is_left(self) -> None:
        off_usb = dict(MINI_IOS, ios_attached="no")
        plan = {
            self.MINI: [("ios-phone", off_usb), ("ios-phone-2", off_usb)],
            self.MAC2: ("ios-16e", dict(MAC2_IOS, wifi_ssid="b", wifi_pass="set")),
        }
        res, _ = self.run_acquire([self.MINI, self.MAC2], plan)
        self.assertEqual(res.server, self.MAC2)
        self.assertEqual(
            [e for e in FakeRes.log if e[0] == "acquire"],
            [
                ("acquire", self.MINI, "ios-phone"),
                ("acquire", self.MINI, "ios-phone-2"),
                ("acquire", self.MAC2, "ios-16e"),
            ],
        )

    def test_unit_scoped(self) -> None:
        ios = phone_pool.IOS
        self.assertTrue(phone_pool.unit_scoped(ios, {"ios_udid": ""}))
        self.assertTrue(phone_pool.unit_scoped(ios, {"ios_udid": "set", "ios_attached": "no"}))
        self.assertFalse(phone_pool.unit_scoped(ios, MAC2_IOS))
        self.assertTrue(phone_pool.unit_scoped(phone_pool.ANDROID, {"android_serial": ""}))
        self.assertFalse(phone_pool.unit_scoped(phone_pool.ANDROID, MAC2_ANDROID))

    def test_android_runs_on_a_mac2_phone(self) -> None:
        amd = "http://amd-rig:8088"
        plan = {self.MAC2: ("android-qr", MAC2_ANDROID), amd: ("android-phone", AMD_ANDROID)}
        res, facts = self.run_acquire([self.MAC2, amd], plan, lane=phone_pool.ANDROID)
        self.assertEqual(res.server, self.MAC2)
        self.assertTrue(phone_pool.darwin(facts))

    def test_android_leaves_a_mac_without_its_network_for_amd_rig(self) -> None:
        amd = "http://amd-rig:8088"
        no_ap = dict(MAC2_ANDROID, android_wifi_ssid="", android_wifi_pass="")
        plan = {self.MAC2: ("android-qr", no_ap), amd: ("android-phone", AMD_ANDROID)}
        res, _ = self.run_acquire([self.MAC2, amd], plan, lane=phone_pool.ANDROID)
        self.assertEqual(res.server, amd)


class SuspendedSiblingTest(unittest.TestCase):
    """A unit its rig suspended (hitl-reserve health checks: the phone left adb) is
    never pinned as the sibling to retry on."""

    def test_a_suspended_sibling_is_skipped(self) -> None:
        lane = phone_pool.ANDROID
        caps = list(lane.caps)
        st = {
            "units": [
                {"name": "android-qr", "type": lane.unit_type, "capabilities": caps},
                {"name": "android-2m", "type": lane.unit_type, "capabilities": caps,
                 "health": {"state": "suspended", "reason": "adb: no devices"}},
            ]
        }  # fmt: skip
        self.assertEqual(phone_pool.sibling_unit(lane, st, {"android-qr"}), "")
        st["units"][1]["health"] = {"state": "ok"}
        self.assertEqual(phone_pool.sibling_unit(lane, st, {"android-qr"}), "android-2m")


if __name__ == "__main__":
    unittest.main()
