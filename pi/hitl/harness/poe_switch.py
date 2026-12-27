"""Power-cycle the bridge DUT (pi-bridge-1, the former hitl-rig-3) at the rack's PoE switch,
a TP-Link TL-SG1428PE (Easy Smart, web UI only), by scripting its web UI over HTTP
(docs/design/hitl-bridge-unit.md §2.5).

The only write this module can make is the PoE state of BRIDGE_PORT. The port is a constant,
not an argument: there is no way to ask it for another port, and `port_state_form` refuses to
build a form that selects anything else or changes anything but the PoE state. It never saves
the switch config to flash: a cycle ends where it started (enabled), which is what the saved
config already says.

Credentials come from $TPLINK_USER / $TPLINK_PASS, or the env file $TPLINK_ENV (default
/workspace/credentials/tplink_switch.env). A rejected login raises at once and is never
retried: the web UI locks out after repeated failures.

The switch is on the rack LAN; reach it through a reservation on rig-1
(`Reservation.forward(SWITCH_ADDR, 80)`) or run this on the LAN.

    python3 poe_switch.py status --base http://127.0.0.1:<port>
    python3 poe_switch.py cycle --base http://127.0.0.1:<port> --off-s 10
"""

from __future__ import annotations

import argparse
import http.cookiejar
import os
import re
import sys
import time
import urllib.parse
import urllib.request

SWITCH_ADDR = "192.168.68.75"  # TL-SG1428PE, rack LAN
# The bridge's port, found read-only from the switch's port counters. It moved on 2026-12-27
# (the owner recabled it with rig-4): a 3000-packet burst from rig-1 to the bridge showed only
# on ports 9 (the bridge) and 10 (rig-1); one to rig-4 only on 13 and 10. Port 9 is also the
# PoE port drawing a Pi 3B+'s ~3.5-3.7 W. (Until 12-27 it was port 1.) If the rack is recabled
# again, find it the same way (docs/design/hitl-bridge-unit.md §2.5) and change this constant.
BRIDGE_PORT = 9
# A Pi 3B+, running or hung, draws ~2-4 W; a rig's Pi 5 draws ~10 W. Outside this range (0.1 W
# units) the port is powering something else: refuse to cycle it.
BRIDGE_DRAW_DW = (15, 60)
BRIDGE_MAC = "b8:27:eb:ee:d8:ad"
DEFAULT_ENV = "/workspace/credentials/tplink_switch.env"

# PoE Config form (PoeConfigRpm.htm): option value 7 is the blank "no change" entry.
_STATE = {False: "1", True: "2"}  # Disable, Enable
_NO_CHANGE = "7"

# logon.cgi's logonInfo[0]
_LOGON_ERR = {
    1: "the user name or the password is wrong",
    2: "the user is not allowed to login",
    3: "too many users logged in",
    4: "too many login users",
    5: "session timeout",
}


class SwitchError(RuntimeError):
    pass


def logon_err(html: str) -> int | None:
    """logonInfo[0] from a logon page (None: not a logon page, i.e. logged in)."""
    m = re.search(r"logonInfo\s*=\s*new Array\(\s*(\d+)", html or "")
    return int(m.group(1)) if m else None


def _js_array(html: str, key: str) -> list[int]:
    m = re.search(rf"\b{key}\s*:\s*\[([0-9,\s-]*)\]", html or "")
    if not m:
        raise SwitchError(f"no {key} in the PoE page")
    return [int(x) for x in m.group(1).split(",") if x.strip()]


def poe_port(html: str, port: int | None = None) -> dict:
    """One port's row of PoeConfigRpm.htm's portConfig (state 1 = enabled; power in 0.1 W;
    powerstatus 2 = delivering)."""
    port = BRIDGE_PORT if port is None else port
    out = {}
    for k in ("state", "power", "powerstatus", "priority", "powerlimit"):
        a = _js_array(html, k)
        out[k] = a[port - 1]
    return out


def port_state_form(enable: bool, port: int | None = None) -> dict[str, str]:
    """The poe_port_config.cgi form that sets BRIDGE_PORT's PoE state and nothing else."""
    if port is not None and port != BRIDGE_PORT:
        raise SwitchError(f"refusing port {port}: this tool only touches port {BRIDGE_PORT}")
    return {
        f"sel_{BRIDGE_PORT}": "1",
        "name_pstate": _STATE[bool(enable)],
        "name_ppriority": _NO_CHANGE,
        "name_ppowerlimit": _NO_CHANGE,
        "name_ppowerlimit2": "",
        "applay": "Apply",
    }


def load_creds(env_file: str | None = None) -> tuple[str, str]:
    user, pw = os.environ.get("TPLINK_USER"), os.environ.get("TPLINK_PASS")
    if user and pw:
        return user, pw
    path = env_file or os.environ.get("TPLINK_ENV") or DEFAULT_ENV
    kv = {}
    with open(path) as f:
        for line in f:
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.rstrip("\n").split("=", 1)
                kv[k.strip()] = v
    if not kv.get("TPLINK_USER") or not kv.get("TPLINK_PASS"):
        raise SwitchError(f"no TPLINK_USER/TPLINK_PASS in {path}")
    return kv["TPLINK_USER"], kv["TPLINK_PASS"]


class Switch:
    """A logged-in web UI session (cookie H_P_SSID). Use as a context manager: it logs out,
    since the switch allows only a few sessions."""

    def __init__(self, base: str, user: str, password: str, timeout: float = 15.0) -> None:
        self.base = base.rstrip("/")
        self.timeout = timeout
        self._user, self._pw = user, password
        self._op = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )

    def _req(self, path: str, form: dict[str, str] | None = None, referer: str = "/") -> str:
        data = urllib.parse.urlencode(form).encode() if form is not None else None
        req = urllib.request.Request(self.base + path, data=data)
        req.add_header("Referer", self.base + referer)
        with self._op.open(req, timeout=self.timeout) as r:
            return r.read().decode("latin-1")

    def login(self) -> None:
        self._req("/")
        page = self._req(
            "/logon.cgi",
            {"username": self._user, "password": self._pw, "cpassword": "", "logon": "Login"},
        )
        self._pw = ""  # one attempt only
        err = logon_err(page)
        if err not in (0, None):
            raise SwitchError(f"login refused ({_LOGON_ERR.get(err, err)}); not retrying")
        root = self._req("/", referer="/logon.cgi")
        if logon_err(root) is not None:
            raise SwitchError(f"login did not take (logon page, errType {logon_err(root)})")

    def logout(self) -> None:
        try:
            self._req("/Logout.htm")
        except OSError:
            pass

    def __enter__(self) -> "Switch":
        self.login()
        return self

    def __exit__(self, *exc) -> None:
        self.logout()

    def bridge_port(self) -> dict:
        page = self._req("/PoeConfigRpm.htm")
        if logon_err(page) is not None:
            raise SwitchError("session lost")
        return poe_port(page)

    def set_bridge_poe(self, enable: bool) -> dict:
        self._req("/poe_port_config.cgi", port_state_form(enable), referer="/PoeConfigRpm.htm")
        return self.bridge_port()


def cycle(sw: Switch, off_s: float = 10.0, log=print) -> dict:
    """Power the bridge off for off_s, then on. Refuses when BRIDGE_PORT isn't powering a
    device, or powers one that doesn't draw like a Pi 3B+ (a cabling change would make it
    someone else's port). Always leaves the port enabled."""
    before = sw.bridge_port()
    log(f"[poe] port {BRIDGE_PORT} before: {before}")
    if before["state"] == 1 and before["powerstatus"] != 2:
        raise SwitchError(
            f"port {BRIDGE_PORT} is enabled but powers nothing ({before}); "
            "is the bridge still on it? not cycling"
        )
    lo, hi = BRIDGE_DRAW_DW
    if before["state"] == 1 and not lo <= before.get("power", 0) <= hi:
        raise SwitchError(
            f"port {BRIDGE_PORT} draws {before.get('power', 0) / 10:.1f} W, not a Pi 3B+'s "
            f"{lo / 10:.1f}-{hi / 10:.1f} W ({before}); is the bridge still on it? not cycling"
        )
    rec: dict = {"port": BRIDGE_PORT, "before": before}
    try:
        off = sw.set_bridge_poe(False)
        rec["off"] = off
        log(f"[poe] port {BRIDGE_PORT} off: {off}")
        if off["state"] != 0:
            raise SwitchError(f"port {BRIDGE_PORT} did not turn off ({off})")
        time.sleep(off_s)
    finally:
        on = sw.set_bridge_poe(True)
        rec["on"] = on
        log(f"[poe] port {BRIDGE_PORT} on: {on}")
    if on["state"] != 1:
        raise SwitchError(f"port {BRIDGE_PORT} did not turn back on ({on})")
    return rec


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("cmd", choices=("status", "cycle"))
    ap.add_argument("--base", default=f"http://{SWITCH_ADDR}")
    ap.add_argument("--off-s", type=float, default=10.0)
    ap.add_argument("--env-file", default=None)
    a = ap.parse_args()
    user, pw = load_creds(a.env_file)
    with Switch(a.base, user, pw) as sw:
        if a.cmd == "status":
            print(sw.bridge_port())
        else:
            print(cycle(sw, a.off_s))
    return 0


if __name__ == "__main__":
    sys.exit(main())
