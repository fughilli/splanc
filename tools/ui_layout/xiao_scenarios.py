"""Layout-guard scenarios: Hardware Setup on a Seeed XIAO ESP32-C6 (antenna switch).

`?demo=device,xiao` gives a connected XIAO: its own pin catalog (no GPIO 3 / 14) and
the Antenna group (docs/design/xiao-esp32c6.md), with no hardware or network.
"""

from __future__ import annotations

from layout_guard import Scenario

SCENARIOS = [
    Scenario(
        "xiao-antenna",
        "#/settings/hardware",
        search="?demo=device,xiao",
        steps=[("wait_for", ".hw-antenna", 15000), ("hover", ".hw-antenna .k-chip")],
        expect=".hw-antenna",
    ),
]
