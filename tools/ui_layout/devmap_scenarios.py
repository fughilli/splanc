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


# -- The Events sheet (#801), opened from the shell's device details: a lamp's
# restarts, newest first, with Report on the abnormal ones. Events are seeded
# straight into the store's IndexedDB (store/deviceEvents.ts) before the app
# boots; device ids follow deviceStore's idForUrl (and the MAC id, in case a
# welcome moved the record).
def _events_js(device_ids: list[str]) -> str:
    return """
(() => {
  const ids = %s;
  const now = Date.now(), H = 3600e3, D = 24 * H;
  const fw = { version: "1.9.2", build: "2026-12-10" };
  const make = (id) => [
    { reason: "crash", at: now - 2 * H, uptimeS: 7200, ranForS: 3 * 86400 },
    { reason: "power_on", at: now - 3 * D - 2 * H, uptimeS: 60 },
    { reason: "watchdog", at: now - 9 * D, uptimeS: 30, ranForS: 5 * 3600 },
    { reason: "software", at: now - 9 * D - 6 * H, uptimeS: 12 },
  ].map((e, i) => ({ id: id + "-boot-" + i, deviceId: id, kind: "restart", seenAt: e.at + 5000,
                     firmware: fw, ...e }));
  const req = indexedDB.open("splanc-device-events", 1);
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains("devices"))
      req.result.createObjectStore("devices", { keyPath: "deviceId" });
  };
  req.onsuccess = () => {
    const tx = req.result.transaction(["devices"], "readwrite");
    for (const id of ids) tx.objectStore("devices").put({ deviceId: id, events: make(id) });
    tx.oncomplete = () => req.result.close();
  };
})();
""" % repr(
        device_ids
    ).replace(
        "'", '"'
    )


EVENTS_ROOT = ".k-sheet:has(.dev-events)"


def _to_events(row: str, group: str | None = None) -> list:
    # A lamp that isn't reachable sits in a collapsed group (e.g. "Inactive").
    expand = (
        [("click", f".screen--devices-lib .device-collapse-head:has-text('{group}')")]
        if group
        else []
    )
    return expand + [
        ("wait_for", f".screen--devices-lib button.device-row:has-text('{row}')", 15000),
        ("click", f".screen--devices-lib button.device-row:has-text('{row}')"),
        ("click", 'button:has-text("Open device details")'),
        ("wait_for", ".device-detail", 15000),
        ("click", '.device-detail button:has-text("Events")'),
        ("wait_for", ".dev-events", 15000),
        ("wait", 700),
    ]


SCENARIOS += [
    # Connected lamp: its restarts, the crash and the watchdog reset with Report.
    Scenario(
        "devmap-5-events-connected",
        "#/devices",
        search="?demo=devmap-saved",
        init_js=_events_js(["dev-wss-living-room-local-8443-ws"]),
        steps=_to_events("Living Room"),
        root=EVENTS_ROOT,
        expect='.dev-events button:has-text("Report")',
    ),
    # Offline lamp: the history is on this phone, so it is there without a connection.
    Scenario(
        "devmap-6-events-offline",
        "#/devices",
        search="?demo=stale",
        init_js=_events_js(["dev-wss-192-168-1-77-ws", "dev-mac-AABBCC990077"]),
        steps=_to_events("Bedroom", "Inactive"),
        root=EVENTS_ROOT,
        expect='.dev-events button:has-text("Report")',
    ),
    # Nothing recorded yet: the empty state.
    Scenario(
        "devmap-7-events-empty",
        "#/devices",
        search="?demo=devmap-saved",
        steps=_to_events("Living Room"),
        root=EVENTS_ROOT,
        expect=".dev-events-empty",
    ),
]
