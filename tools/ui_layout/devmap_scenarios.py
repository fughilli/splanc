"""The connected fixture's map card (Maps tab) and its device detail sheet, on a
fixture with an IMU and on one without (no Calibrate IMU there; every firmware
advertises imu_extrinsic, so the sensor probe decides)."""

from layout_guard import Scenario

MAPS = [("wait_for", ".devmap-actions", 15000), ("wait", 600)]
DETAIL = [
    ("wait_for", ".tab[data-tab=device]", 15000),
    ("click", ".tab[data-tab=device]"),
    ("wait_for", ".k-sheet button[title=Options]", 15000),
    ("click", ".k-sheet button[title=Options]"),
    ("wait_for", ".device-detail", 15000),
    ("wait", 600),
]

SCENARIOS = [
    Scenario(
        "devmap-1-card-imu",
        "#/maps",
        search="?demo=devmap-saved",
        steps=MAPS,
        expect='.devmap-actions button:has-text("Calibrate IMU")',
    ),
    Scenario(
        "devmap-2-card-noimu",
        "#/maps",
        search="?demo=devmap-saved,noimu",
        steps=MAPS,
        expect=".devmap-actions",
    ),
    Scenario(
        "devmap-3-detail-imu",
        "#/maps",
        search="?demo=devmap-saved",
        steps=DETAIL,
        root=".k-sheet:has(.device-detail)",
        expect='.device-detail button:has-text("Calibrate IMU")',
    ),
    Scenario(
        "devmap-4-detail-noimu",
        "#/maps",
        search="?demo=devmap-saved,noimu",
        steps=DETAIL,
        root=".k-sheet:has(.device-detail)",
        expect=".device-detail",
    ),
]
