"""The connected fixture's map card (Maps tab) and its device detail sheet, on a
fixture with an IMU and on one without (no Calibrate IMU there; every firmware
advertises imu_extrinsic, so the sensor probe decides)."""

from layout_guard import Scenario

MAPS = [("wait_for", ".devmap-actions", 15000), ("wait", 600)]
DETAIL_ROOT = ":is(.k-sheet, .desktop-detail-panel):has(.device-detail)"
DETAIL = [
    ("wait_for", ".screen--devices-lib button.device-row", 15000),
    ("click", ".screen--devices-lib button.device-row"),
    ("click", 'button:has-text("Open device details")'),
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
        "#/devices",
        search="?demo=devmap-saved",
        steps=DETAIL,
        root=DETAIL_ROOT,
        expect='.device-detail button:has-text("Calibrate IMU")',
    ),
    Scenario(
        "devmap-4-detail-noimu",
        "#/devices",
        search="?demo=devmap-saved,noimu",
        steps=DETAIL,
        root=DETAIL_ROOT,
        expect=".device-detail",
    ),
]
