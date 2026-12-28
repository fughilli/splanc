#!/usr/bin/env bash
# Seed a NETWORK DUT (a device reached over the LAN and provisioned over BLE — e.g.
# the LED Mapper Pi) onto a running HITL rig so it gets its own work queue, WITHOUT
# rebuilding the image. The daemon's --discover monitor ingests
# /var/lib/hitl/seeded-units.json within a few seconds — no restart. Re-run after a
# reflash (which wipes /var/lib), same as seed_grafana.
#
#   bazel run //pi/hitl:seed_network_dut -- [host] --name pi-ledmapper-1 \
#       --addr splanc-max-1.local [--ble-mac AA:BB:CC:DD:EE:FF] [--ssh-user root] [--ssh-port 22]
#   bazel run //pi/hitl:seed_network_dut -- hitl-rig-4 --name p4-c \\
#       --usb-dev /dev/serial/by-path/platform-fe3c0000.usb-usb-0:1.4:1.0 --sku esp32p4-c6 \\
#       --station-mac b0:a6:04:98:6b:e8 --cap ethernet
#   bazel run //pi/hitl:seed_network_dut -- [host] --list
#   bazel run //pi/hitl:seed_network_dut -- [host] --remove pi-ledmapper-1
#
# host defaults to hitl-rig.local. The name MUST start with pi-/net- so it can
# never collide with a discovered board (c6-*). --addr is the DUT's LAN management
# address (mDNS host or IP) — prefer its ETHERNET address so provisioning (which
# cycles the DUT's WiFi) can never drop monitoring/journalctl. The DUT is PIN-ONLY:
# only an explicit hardware target — `hitl reserve --device <name>` or `--sku <sku>`
# — lands on it, never an unpinned "any DUT" or a bare `--require-caps` request.
#
# --usb-dev seeds a USB board the by-id discovery can't see instead (an ESP32-P4 + C6
# board behind a CH343 bridge: its by-id name is not the Espressif USB-JTAG glob). The
# unit is kind "usb", its tty mapped to /dev/ttyACM0 in the container (as a discovered
# C6's), and its name must start with p4-. Still pin-only: `--type esp32p4-c6` or
# `--unit p4-c`. Key it by USB port (/dev/serial/by-path/…, the default: the unit is
# whatever board sits in that port, so a swapped board needs no reseed) or, for a board
# that must follow its own serial number across ports, by /dev/serial/by-id/….
#
# JSON is merged locally (the rig host may lack python3/jq) and shipped atomically.
set -euo pipefail

HOST="hitl-rig.local"
NAME=""; ADDR=""; USB_DEV=""; BLE_MAC=""; BLE_ADAPTER=""; SKU=""; CAPS=""; STATION_MACS=""; SSH_USER="root"; SSH_PORT="22"; ACTION="add"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2;;
    --addr) ADDR="$2"; shift 2;;
    --usb-dev) USB_DEV="$2"; shift 2;;
    --ble-mac) BLE_MAC="$2"; shift 2;;
    # The DUT's resource type (e.g. "led-mapper-pi"), a key in the catalog's
    # resource_types (reserve/catalog.json). Its capabilities come from there, so
    # capability-targeted tests fan to it. (Kept as --sku for CLI compatibility.)
    --sku) SKU="$2"; shift 2;;
    # An extra capability this unit has beyond its type's (repeatable), e.g.
    # `--cap ethernet` for a P4 board whose IP101 PHY is fitted and cabled (only rig-4's
    # p4-c/p4-d, 2026-12-24); the daemon unions it with the type's capabilities.
    --cap) CAPS="${CAPS:+$CAPS,}$2"; shift 2;;
    # The Wi-Fi MAC of a board whose USB serial isn't its radio's MAC (an ESP32-P4 + C6:
    # the C6's base MAC). Repeatable. The container-to-board filter
    # (nix/hitl-dutnet.nix) knows the board's address by it.
    --station-mac)
      [[ "$2" =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]] || { echo "not a MAC: $2" >&2; exit 2; }
      STATION_MACS="${STATION_MACS:+$STATION_MACS,}$2"; shift 2;;
    # Override the container's BLE central (HITL_BLE_ADAPTER, e.g. "hci1"). Only
    # needed when the rig doesn't set --ble-adapter itself AND its default adapter
    # can't reach this DUT — e.g. a Pi5 rig whose flaky onboard controller scans
    # but won't connect, so a USB dongle (hci1) must be used. The rig's own
    # --ble-adapter, when set, wins over this.
    --ble-adapter) BLE_ADAPTER="$2"; shift 2;;
    --ssh-user) SSH_USER="$2"; shift 2;;
    --ssh-port) SSH_PORT="$2"; shift 2;;
    --list) ACTION="list"; shift;;
    --remove) ACTION="remove"; NAME="$2"; shift 2;;
    -h|--help) sed -n '2,18p' "$0"; exit 0;;
    --*) echo "unknown flag: $1" >&2; exit 2;;
    *) HOST="$1"; shift;;
  esac
done

WS="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)}"
# The host's own key (rig-keys.sh) when it has one, and the shared one until every host does.
KEYS=()
for k in "$WS/pi/secrets/deploy_key.${HOST%%.*}" "$WS/pi/secrets/deploy_key"; do
  [ -f "$k" ] && KEYS+=(-i "$k")
done
[ ${#KEYS[@]} -gt 0 ] || { echo "missing $WS/pi/secrets/deploy_key (run: bazel run //pi/hitl:hitl.keys -- init)" >&2; exit 1; }
SSH=(ssh "${KEYS[@]}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new)

# Current remote file (or an empty array if it doesn't exist yet).
CURRENT="$("${SSH[@]}" "root@$HOST" 'cat /var/lib/hitl/seeded-units.json 2>/dev/null || echo "[]"')"

if [ "$ACTION" = "list" ]; then
  printf '%s\n' "$CURRENT" | python3 -m json.tool
  exit 0
fi

[ -n "$NAME" ] || { echo "--name is required" >&2; exit 2; }
if [ -n "$USB_DEV" ]; then
  case "$NAME" in p4-*) ;; *) echo "a --usb-dev unit's name must start with p4- (got '$NAME')" >&2; exit 2;; esac
  case "$USB_DEV" in /dev/serial/by-path/*|/dev/serial/by-id/*) ;;
    *) echo "--usb-dev must be a stable /dev/serial/by-path/ (port) or /dev/serial/by-id/ (serial) path" >&2; exit 2;; esac
else
  case "$NAME" in pi-*|net-*) ;; *) echo "name must start with pi- or net- (got '$NAME')" >&2; exit 2;; esac
fi
if [ "$ACTION" = "add" ]; then
  [ -n "$ADDR" ] || [ -n "$USB_DEV" ] || { echo "--addr (or --usb-dev) is required for add" >&2; exit 2; }
  [ -n "$SKU" ]  || { echo "--sku is required for add (e.g. led-mapper-pi)" >&2; exit 2; }
fi

MERGED="$(CURRENT="$CURRENT" NAME="$NAME" ADDR="$ADDR" USB_DEV="$USB_DEV" BLE_MAC="$BLE_MAC" BLE_ADAPTER="$BLE_ADAPTER" SKU="$SKU" CAPS="$CAPS" STATION_MACS="$STATION_MACS" \
          SSH_USER="$SSH_USER" SSH_PORT="$SSH_PORT" ACTION="$ACTION" python3 - <<'PY'
import json, os, sys
try:
    cur = json.loads(os.environ["CURRENT"] or "[]")
except json.JSONDecodeError:
    cur = []
if not isinstance(cur, list):
    cur = []
name = os.environ["NAME"]
cur = [d for d in cur if isinstance(d, dict) and d.get("name") != name]  # replace/remove
if os.environ["ACTION"] == "add" and os.environ["USB_DEV"]:
    # A USB board (discovery.SeededUnit kind "usb"): its port's (or serial's) tty
    # pinned to /dev/ttyACM0 in the container, as a discovered board's is. The
    # runner splits host:container on the last ":/", so a by-path name's own colons
    # are fine.
    dev = os.environ["USB_DEV"]
    env = {"HITL_TTY": "/dev/ttyACM0"}
    if dev.startswith("/dev/serial/by-path/"):
        env["HITL_USB_PORT"] = dev.rsplit("/", 1)[-1]
    else:
        env["HITL_USB_SERIAL"] = dev.rsplit("_", 1)[-1].replace("-if00", "")
    unit = {"name": name, "type": os.environ["SKU"], "kind": "usb",
            "devices": [dev + ":/dev/ttyACM0"], "env": env}
    if os.environ["STATION_MACS"]:
        unit["station_macs"] = os.environ["STATION_MACS"].lower().split(",")
    if os.environ["CAPS"]:
        unit["capabilities"] = os.environ["CAPS"].split(",")
    cur.append(unit)
elif os.environ["ACTION"] == "add":
    env = {
        "HITL_DUT_ADDR": os.environ["ADDR"],
        "HITL_DUT_SSH_USER": os.environ["SSH_USER"],
        "HITL_DUT_SSH_PORT": os.environ["SSH_PORT"],
    }
    if os.environ["BLE_MAC"]:
        env["HITL_DUT_BLE_MAC"] = os.environ["BLE_MAC"]
    if os.environ["BLE_ADAPTER"]:
        env["HITL_BLE_ADAPTER"] = os.environ["BLE_ADAPTER"]
    # hitl-reserve seeded-unit schema (discovery.SeededUnit): the resource `type`
    # (its capabilities come from the catalog's resource_types), a network unit with
    # a single synthesized component at `address` (the runner injects it as
    # HITL_ADDRESS + resolves *.local host-side), plus the env the toolbox reads.
    # pin_only defaults true for seeded units, so it's a pin-only network unit.
    unit = {"name": name, "type": os.environ["SKU"], "kind": "network",
            "address": os.environ["ADDR"], "env": env}
    if os.environ["CAPS"]:
        unit["capabilities"] = os.environ["CAPS"].split(",")
    cur.append(unit)
json.dump(cur, sys.stdout, indent=2)
PY
)"

# Ship atomically: write a temp on the rig, then mv into place so the monitor
# never reads a half-written file.
"${SSH[@]}" "root@$HOST" 'install -d -m755 /var/lib/hitl'
printf '%s\n' "$MERGED" | "${SSH[@]}" "root@$HOST" '
  tmp="$(mktemp /var/lib/hitl/.seeded-units.XXXXXX)"
  cat > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" /var/lib/hitl/seeded-units.json'

echo "seeded -> root@$HOST:/var/lib/hitl/seeded-units.json (daemon ingests within ~3s)"
printf '%s\n' "$MERGED"
