# HITL rig — Pi system config: Podman, Tailscale, the reservation daemon, and
# the test container image. A FUNCTION of the hitl-reserve module source
# (`hitlSrc`), returning an appModule for mkSbcProject (flake.nix applies it). The
# daemon + CLI (hitl-reserved / hitl) are built from that source in packages.nix.
#
# Hardware-dependent bits (ESP32 device path, USBIP bind, BT controller, the
# Tailscale auth key) are MVP placeholders — see DESIGN.md "Open items".
{ hitlSrc }:
{ config, pkgs, lib, ... }:
let
  hitl = pkgs.callPackage ./packages.nix { src = hitlSrc; };
  image = pkgs.callPackage ./container.nix { inherit pkgs; };
  imageRef = "hitl-test:latest"; # matches container.nix name:tag
  # The declarative catalog baked into the image (single source of truth, shared
  # with the //pi/hitl/reserve Bazel consumer). The daemon reads it at --catalog.
  catalogFile = ../reserve/catalog.json;

  apiPort = 8087; # daemon API (reached over the tailnet)
  sshPort = 2222; # published container sshd port for the first DUT

  # ESP32-C6 passthrough (MVP): the serial tty. Hardware-dependent — override to
  # the real node / switch to USBIP once the bus id is known.
  devices = [ "/dev/ttyACM0" ];

  # DUTs on this rig. Each DUT gets its own container, published sshd port, and
  # /dev nodes, run concurrently. A node mapping is "host" or "host:container";
  # pin each DUT's serial tty to /dev/ttyACM0 inside the container so the toolbox
  # (hitl-flash/monitor, which default to /dev/ttyACM0) works on every DUT.
  #
  # Default: auto-discover. The daemon enumerates the ESP32-C6 boards attached to
  # the host by their stable /dev/serial/by-id/* symlinks and builds one DUT per
  # board (sequential name/port from sshPort, tty pinned to /dev/ttyACM0, JTAG
  # serial filled in) — so plugging in a second board Just Works with no config.
  #
  # To pin an explicit set instead, set autoDiscover = false and list each board
  # by its stable by-id path on a distinct port, e.g.:
  #   duts = [
  #     { name = "c6-0"; sshPort = 2222;
  #       devices = [ "/dev/serial/by-id/usb-1a86_…-if00:/dev/ttyACM0" ];
  #       env = { HITL_ADAPTER_SERIAL = "…"; }; }  # optional: select this board's USB-JTAG
  #     { name = "c6-1"; sshPort = 2223;
  #       devices = [ "/dev/serial/by-id/usb-1a86_…-if00:/dev/ttyACM0" ]; }
  #   ];
  autoDiscover = true;
  # Ports opened for discovered DUTs (they're assigned at runtime, sequentially
  # from sshPort, so we open a fixed range up front).
  discoverMaxDuts = 8;
  # Seeded network DUTs (a Pi reached over the LAN, provisioned over BLE; see
  # scripts/seed-network-dut.sh) get sshd ports from a DEDICATED range just above
  # the discovery pool ([sshPort+discoverMaxDuts .. +networkMaxDuts)), so a
  # hot-plugged board can never steal one. Keep this in sync with the daemon's
  # --network-max-duts below and open the range in the firewall.
  # 6: rig-1 seeds its 3 network DUTs plus 2 P4 + C6 boards (= catalog seeded_max).
  networkMaxDuts = 6;

  # Run reservation containers UNprivileged so each is confined to its own DUT's
  # tty (mounted as /dev/ttyACM0) plus the USB bus — a privileged container
  # bind-mounts the whole host /dev, leaking every DUT's /dev/ttyACM* into every
  # container. Flip back to true only to debug a device/cap the confined path is
  # missing. (HARDWARE-GATED: verify sshd + esptool + openocd still work here.)
  privilegedContainers = false;
  duts = [
    { name = "c6-0"; sshPort = sshPort; devices = devices; }
  ];

  # One --dut JSON flag per DUT for the daemon; a distinct sshd port each.
  dutFlags = lib.concatMapStringsSep " "
    (d: "--dut " + lib.escapeShellArg (builtins.toJSON {
      name = d.name;
      ssh_port = d.sshPort;
      devices = d.devices;
      env = d.env or { };
    }))
    duts;
  # DUT config passed to the daemon: live discovery, or the explicit --dut list.
  # Discovery polls /dev/serial/by-id, so boards hot-plugged after boot attach
  # without a restart; --discover-max-duts must match the opened port range below.
  dutArgs =
    if autoDiscover
    then "--discover --ssh-port ${toString sshPort} --discover-max-duts ${toString discoverMaxDuts} --network-max-duts ${toString networkMaxDuts}"
    else dutFlags;
  # sshd ports to open in the firewall: the discovery range PLUS the seeded
  # network-DUT range (discover mode), or the explicit ports.
  dutPorts =
    if autoDiscover
    then lib.genList (i: sshPort + i) (discoverMaxDuts + networkMaxDuts)
    else map (d: d.sshPort) duts;

  # Provisioning AP: the onboard WiFi radio is a DEDICATED, always-on 2.4 GHz
  # access point (the rig's uplink is Ethernet, so the radio isn't shared with a
  # STA). DUTs are ImprovBLE-provisioned onto it — no external WiFi. A dedicated
  # radio means a fixed 2.4 GHz channel and none of the single-radio AP+STA
  # co-channel fragility. SSID is unique per rig; the PSK is world-readable in the
  # store (same posture as wifi.yaml) and the harness fetches both from the daemon
  # (`hitl wifi`), so it's never typed by hand.
  # AP interface. By default the rig hosts its provisioning AP on onboard wlan0
  # (verified working on Pi 5, and on the Pi 3B+). Set SBC_AP_DONGLE=1 to instead
  # own the AP on a dedicated RTL8851BU USB radio renamed to ap0 (leaving wlan0 for
  # STA) — for a board whose onboard WiFi can't host an AP. (useApDongle is defined
  # below; nix `let` bindings are order-independent.)
  apIface = if useApDongle then "ap0" else "wlan0";
  apConn = "hitl-ap";
  # Fixed 2.4 GHz channel (the C6 is 2.4-only), assigned PER RIG from the three
  # non-overlapping 2.4 GHz channels (1/6/11). rig-1 and rig-2 run the netstack
  # suite CONCURRENTLY (--max-concurrent 2), so a shared channel made their APs
  # co-channel and their DUTs contend for airtime — which timed out the
  # RF-sensitive wss opening handshake and flaked fx_bench_jit/led_capture_jit.
  # WiFi APs don't channel-hop (that's BLE/FHSS) and hostapd ACS only picks once at
  # boot (two rigs can collide), so pin distinct channels statically: rig-1→1,
  # rig-2→11 (max separation), everything else (rig-3 Pi 3, one-off boxes)→6.
  # rig-5 moved off 6 (2026-12-15): rig-4 and rig-5 sit side by side, and on a shared
  # channel 6 (also overlapping a loud neighbour network on 7) their links ran at
  # 23–34% retries, which failed video_latency_netstack. A scan from rig-5 heard
  # rig-1 at -57 dBm on 1 vs rig-2 at -47 dBm on 11, and 3/9 sit inside the ch7
  # neighbour, so rig-5 shares 1 with the farther rig-1.
  # rig-4 moved off 6 to 11 (2026-12-15, owner test D-766): on 6 it ran
  # video_latency_netstack at ~23 fps, p50 ~800 ms; on 11 it went 10/10 PASS across
  # both DUTs (30 fps, p50 15-17 ms). It shares 11 with rig-2.
  # amd-rig's provisioning AP is pinned to 6 in hitl-amd-ap.nix: off the rigs' channels,
  # because it answers every device that searches on its channel (#2164).
  # D-887 (owner-approved, live via nmcli 2026-12-19): rig-4 11->1 at 18:20Z, rig-5
  # 1->6 at 18:27Z then ->11 at 19:03Z (ch6, next to the house mesh on 7, was much
  # worse). Each dongle rig (rig-4/5) now shares with a brcmfmac rig, never with the
  # other dongle rig; pinned here so a reboot or redeploy keeps it.
  # This is the BOOT channel. hitl-autochan (nix/hitl-autochan.nix) measures the
  # air and, on a rig in mode "on", moves the AP while the rig is idle; its choice
  # persists in /var/lib/hitl/autochan and is re-applied after a reboot/redeploy.
  apChannel =
    if config.networking.hostName == "hitl-rig-1" then 1
    else if config.networking.hostName == "hitl-rig-2" then 11
    else if config.networking.hostName == "hitl-rig-4" then 1
    else if config.networking.hostName == "hitl-rig-5" then 11
    else 6;
  # Per-rig fixed AP transmit power in mBm (100 mBm = 1 dBm); null = driver auto.
  # Lowered fleet-wide (owner, 2026-12-17) to cut SAR and 2.4 GHz congestion in the
  # house; a rig keeps its value only while its pinned video_latency_netstack and
  # mesh_range pass (otherwise back it off a step). Set at the PHY
  # (`iw phy <phy> set txpower fixed`; on 6.12 `iw dev ap0 set txpower` is a no-op):
  #  * RTL8851BU dongle AP (rtw89, rig-4/5): takes effect with the BSS_CHANGED_TXPOWER
  #    fix in rtl8851bu.nix (#850); unpatched, rtw89 ignores it.
  #  * Pi 5 onboard AP (brcmfmac, rig-1/2): `iw` reads back whatever was set (and 31 dBm
  #    on auto), so the read-back proves nothing. Measured over the air from amd-rig on
  #    rig-1 (flushed scans): fixed 0 dBm drops its beacons only ~6 dB (median about -33
  #    -> -39 dBm); the firmware clamps it. Still worth having, just weaker.
  apTxpowerMbm = {
    "hitl-rig-1" = 0;
    "hitl-rig-2" = 0;
    "hitl-rig-4" = 500;
    "hitl-rig-5" = 500;
  }.${config.networking.hostName} or null;
  # Per-rig C6 DUT TX attenuation in dB below full power (firmware "WIFI TXATTEN",
  # persisted on the DUT as /lfs/wifi_txatten); null = full power. The value lands
  # in /run/hitl-dut/txatten-db, mounted into every reservation container, and
  # hitl-flash re-applies it after each flash (an --erase-fs wipes the DUT's copy).
  # Lowered fleet-wide with the AP (above, same keep/back-off rule). rig-4 measured
  # 0/10/20/25 dB -> AP hears -32/-44/-53/-58 dBm with no tx failures: 20 dB keeps
  # ~25 dB of margin over the C6's sensitivity at the bench's distances.
  dutTxAttenDb = {
    "hitl-rig-1" = 20;
    "hitl-rig-2" = 20;
    "hitl-rig-4" = 20;
    "hitl-rig-5" = 20;
  }.${config.networking.hostName} or null;
  # Per-unit board identity for C6 DUTs whose wiring the firmware must know (firmware
  # "BOARD <name>", persisted in the DUT's NVS; firmware/player_app/board_id.h). Each
  # entry lands in /run/hitl-dut/board-<unit> (mounted into every reservation as
  # /run/hitl/dut), and hitl-flash sends it after each flash (an --erase-fs wipes it),
  # before the TX attenuation. Keyed by unit name, which stays on its USB port
  # (reserve/catalog.json port_names), so a board swapped onto a port must be re-listed.
  #  * xiao-c6: Seeed XIAO ESP32-C6. Its RF switch is powered by GPIO3 (active low) and
  #    GPIO14 picks the ceramic antenna; without the setting the radio is heard ~30 dB
  #    weaker (rig-4, 2026-12-23: -60/-74 dBm vs -32/-39 for its other C6s).
  dutBoards = {
    "hitl-rig-4" = {
      "c6-877188" = "xiao-c6";
      "c6-86ff9c" = "xiao-c6";
    };
  }.${config.networking.hostName} or { };
  # Canonical naming (README "Rig naming"): the AP SSID IS the system hostname, so
  # a box is addressed identically everywhere (hostname = tailscale name = SSID).
  apSsid = config.networking.hostName;
  apPsk = "${config.networking.hostName}-provision"; # ≥8 chars; override for a fixed one

  # The shared FX2/fx2lafw logic analyzer is shipped UNCONDITIONALLY: sigrok, the
  # capture broker, the udev rules, and the fx2lafw firmware are in EVERY rig image.
  # There is NO build-time analyzer flag to commit wrong (a stale SBC_ANALYZER=0
  # once silently disabled a wired rig). Instead the daemon probes for the FX2 at
  # runtime (analyzer.FX2Present); a rig with no FX2 attached is simply dormant and
  # advertises no logic-analyzer-* caps, while the seeded per-DUT channel map
  # (map_la, persisted under /var/lib/hitl) decides how a present FX2 is used.
  #
  # The remaining board-agnostic knobs are still env-toggled at (impure) deploy eval
  # — so ONE appModule builds any {Pi 3, Pi 5} × {onboard AP, dongle AP}:
  #
  #   SBC_AP_DONGLE=1  → host the provisioning AP on a dedicated RTL8851BU USB radio
  #                      (ap0) instead of onboard wlan0 — for a board that can't AP.
  #                      (Still a build-time flag: which interface hosts the AP is
  #                      baked NetworkManager config. Runtime auto-select is a TODO.)
  #
  # The RTL8851BU dongle's BLUETOOTH half is NOT a build-time flag: like the analyzer,
  # every image ships its BT firmware + the CD-ROM→combo modeswitch, and the daemon
  # ALWAYS runs --ble-adapter usb, which resolves the USB Bluetooth controller at
  # runtime (resolveBLEAdapter) and falls back to the onboard controller when no
  # dongle is up. So a dongle plugged into any rig is used automatically (the Pi 5
  # onboard Cypress BCM4345/6 marginally fails LE — 0/20 vs the dongle's 20/20 — so
  # the harness must prefer the dongle wherever present), and a dongle-less rig just
  # uses onboard. No SBC_BT_DONGLE to commit wrong.
  sigrok = import ./sigrok.nix { inherit pkgs; };
  useApDongle = builtins.getEnv "SBC_AP_DONGLE" == "1";
  # Serialize the USB-serial device ops (flash + monitor/reset) across a rig's
  # reservation containers. A board whose USB ports + radio all hang off one shared
  # USB 2.0 bus (a Pi 3) corrupts/times-out two DUTs' concurrent flash/monitor, so
  # such a rig sets SBC_SERIALIZE_FLASH=1 and the daemon mounts a host-shared flash
  # -lock dir into every container; the harness (hitl_client.ssh_serialized) flocks
  # it around those ops. A capable rig (Pi 5) leaves it off and flashes 2-wide. This
  # is the flash-side twin of the always-on provisioning lock — each rig DESCRIBES
  # which device ops it must serialize purely by which lock dirs its daemon mounts.
  serializeFlash = builtins.getEnv "SBC_SERIALIZE_FLASH" == "1";
  isPi3 = builtins.getEnv "SBC_BOARD" == "raspberry-pi-3";
  # Make the rig AP behave like a commercial/mesh AP so the heapless netstack meets
  # on the rig the behaviors a home AP exhibits but the lenient rig default hides.
  # This is regression protection: the netstack's DHCP OFFER arrived BROADCAST +
  # GTK-encrypted on a real mesh, and three device-side bugs (group-frame RX gate,
  # GTK-KDE parse, DHCP a3 addressing) were invisible on the rig only because NM's
  # dnsmasq unicast the OFFER under the pairwise key. See the netstack "join
  # commercial mesh APs" fix.
  #
  # Broadcast OFFER is ON BY DEFAULT (opt out with SBC_AP_LENIENT=1): with all rigs
  # broadcasting, the existing netstack HITL gates traverse the group-RX + GTK-decrypt
  # path on every CI run with no dedicated wiring. It's safe for the vendor stack too
  # (a normal STA handles a broadcast OFFER fine).
  #  - dhcp-broadcast: dnsmasq answers DISCOVER/REQUEST by BROADCAST even when the
  #    client didn't set the flag → the OFFER is group-addressed + GTK-encrypted.
  # PMF (802.11w) is a separate opt-in (SBC_AP_PMF=1) for exercising that path when
  # wanted — MFP-capable, not required (our STA doesn't negotiate PMF, and required
  # would reject it at assoc). Left off by default since it changes mgmt-frame
  # protection for every DUT, unlike the zero-risk broadcast OFFER.
  apBroadcastDhcp = builtins.getEnv "SBC_AP_LENIENT" != "1";
  apPmf = builtins.getEnv "SBC_AP_PMF" == "1";
  # RTL8851BU driver + WiFi firmware for the optional dongle AP (see rtl8851bu.nix).
  # usb_modeswitch flips the CD-ROM dongle to WiFi mode + a .link renames it to ap0;
  # rtw89 is mac80211-based, so it supports hostapd AP cleanly.
  rtl8851bu = config.boot.kernelPackages.callPackage ./rtl8851bu.nix { };
  # BT firmware blob for the dongle's btusb half (see rtl8851bu-bt.nix). Independent
  # of the WiFi driver — btusb is in-tree, it only lacks the firmware on this image.
  rtl8851buBt = pkgs.callPackage ./rtl8851bu-bt.nix { };
  # DUT → analyzer channels. A DUT's WS2812 DIN (the C6's GPIO20 / PIN20) is wired
  # to one FX2 channel; "default" catches the single-DUT case. Add per-DUT entries
  # keyed by the discovered c6-<serial> name (e.g. "c6-fa0324" = { channels =
  # [ "D7" ]; ... }) as boards are wired to distinct channels.
  analyzerChannelMap = builtins.toJSON {
    "default" = { channels = [ "D6" ]; protocol = "ws2812"; };
  };
  # Always wire the analyzer flags — the daemon self-gates on the FX2 being present
  # (see the header comment). The baked channel map is the single-DUT default; a
  # persisted map_la seed (MapPath) overlays it per DUT at runtime.
  analyzerArgs = [
    "--analyzer-driver"
    "fx2lafw"
    "--analyzer-sigrok"
    sigrok.cli
    "--analyzer-samplerate"
    "24m"
    "--analyzer-channel-map"
    (lib.escapeShellArg analyzerChannelMap)
  ];

  # Concurrency caps (see the hitl.maxConcurrent* options below). Rendered into the
  # daemon's ExecStart: the host-wide --max-concurrent and one per-class
  # --max-concurrent-class TYPE=N (class = the unit's catalog type).
  cfgConc = config.hitl;
  classCapArgs = lib.mapAttrsToList
    (cls: n: "--max-concurrent-class ${lib.escapeShellArg "${cls}=${toString n}"}")
    cfgConc.maxConcurrentPerClass;
  # The planner's reserve-after, where the rig sets one (nix/hitl-planner.nix).
  plannerReserveArgs = lib.optional (config.hitl.plannerReserveAfter != null)
    "--planner-reserve-after=${config.hitl.plannerReserveAfter}";

  concurrencyOptions = { config, lib, ... }: {
    # Reservation-concurrency knobs, per rig. Two layers, both enforced by the daemon's
    # FIFO scheduler (hitl-reserve engine.nextAssignmentLocked):
    #
    #  * maxConcurrent — the host-wide ceiling on live reservation environments. It was
    #    introduced (#170) at 2 fleet-wide because a rig running 4 DUTs' flash/
    #    provision/TLS at once over ONE shared USB 2.0 bus + a weak SBC CPU flaked the
    #    "ws never came up" checks. On rig-1 that 2 then counted the two NETWORK Pi DUTs
    #    (led-mapper-pi: no USB, no flash) against the same budget, so two Pi jobs left
    #    both USB C6 boards idle while 70+ C6 jobs queued.
    #  * maxConcurrentPerClass — a cap per unit class (catalog type, e.g. esp32c6 /
    #    led-mapper-pi), layered under maxConcurrent. It's where the USB-bus protection
    #    now lives: the esp32c6 class cap bounds concurrent USB flash/monitor/JTAG work
    #    (rig-1/rig-2 each carry 4 C6s: 2 on the Pi 5's own ports + 2 on a self-powered
    #    USB 2.0 hub, since the 3 A supply limits the Pi's USB to 600 mA), while network
    #    DUTs get their own budget. A class at its cap never idles another class's free
    #    units, and admission stays FIFO (strictly in order within a class; the oldest runnable
    #    waiter always takes a freed slot, so no class starves).
    #
    # The shared RADIO isn't a concurrency-cap concern anymore: airtime-critical phases
    # take the AP-exclusive flock (/run/hitl-ap-lock, #228) and BLE provisioning the
    # per-rig adapter lock (/run/hitl-provision), whatever the cap. So on the Pi 5 rigs
    # the host ceiling is the sum of the class caps (rig-1: 4 C6 + 2 Pi = 6; rig-2: 5;
    # rig-4: 4 C6 + 2 P4 = 6; rig-5: 4)
    # and the per-class caps do the shaping. If #170's symptoms ("ws never came up",
    # USB resets) come back at 4 concurrent C6s, drop esp32c6 to 3. Every other host
    # (the Pi 3 rig-3 with its single USB bus, one-off boxes) keeps the original host-wide 2 and no class caps.
    options.hitl.maxConcurrent = lib.mkOption {
      type = lib.types.ints.unsigned;
      default =
        # rig-1: 4 C6s + 2 led-mapper Pis, plus its 2 seeded P4 + C6 boards (2026-12-23),
        # so a P4 reservation doesn't wait behind a full C6 queue (as on rig-4).
        if config.networking.hostName == "hitl-rig-1" then 8
        else if config.networking.hostName == "hitl-rig-2" then 5
        # rig-4: its 4 C6s plus the 2 seeded P4 + C6 boards (esp32p4-c6, on their own
        # CH343 ports). At 4, a busy C6 queue held every slot and a P4 reservation
        # waited behind it with both P4 boards free.
        else if config.networking.hostName == "hitl-rig-4" then 6
        # rig-5: 4 C6s plus its 2 seeded P4 + C6 boards, same shape as rig-4.
        else if config.networking.hostName == "hitl-rig-5" then 6
        else 2;
      description = "Host-wide cap on concurrently-active reservations (0 = unlimited).";
    };
    options.hitl.maxConcurrentPerClass = lib.mkOption {
      type = lib.types.attrsOf lib.types.ints.positive;
      default =
        if config.networking.hostName == "hitl-rig-1" then {
          # All 4 USB ESP32-C6 boards (2 on-board ports + 2 on the powered hub) ...
          esp32c6 = 4;
          # ... and the 2 network led-mapper Pis (capped below, D-968).
          # The two P4 + C6 boards on its bus-3 hub (seeded units).
          # D-968 (2026-12-26): one of each class below at a time. rig-1's AP (the Pi 5's
          # brcmfmac) takes 8 stations and 11 units use it; uncapped, the C3s and the
          # bridge let 11 run at once, and the AP sat full for 662 min on 12-25 with
          # joins refused. 4 + 1 + 1 + 1 + 1 = 8.
          "esp32p4-c6" = 1;
          "led-mapper-pi" = 1;
          esp32c3 = 1;
          "pi-bridge" = 1;
        } else if config.networking.hostName == "hitl-rig-2" then {
          # Its 2 analyzer-tapped C6s on root ports + 3 on the powered USB hub (a 5th
          # board was plugged in 2026-11-19). Was 4: with 5 boards that left one C6
          # idle under the cap while 100+ reservations queued, and made the idle
          # unit look free to every client's rig picker. No bus reason to keep it:
          # rig-1 runs all 4 of its C6s behind ONE hub on one USB2 bus at once, and
          # rig-2 at 5 still puts at most 3 behind its hub (it already ran 3-on-hub
          # concurrently for ~33 h in the week before).
          esp32c6 = 5;
        } else if lib.elem config.networking.hostName [ "hitl-rig-4" "hitl-rig-5" ] then {
          # ROCK Pi 4A+ (RK3399): 4 C6s each since 2026-12-17 (was 2, so the new boards
          # sat idle under the old host-wide cap of 2). The RK3399 has four independent
          # USB host controllers: the AP dongle has one USB3 controller to itself (bus 1),
          # the original C6s share a hub on the other (bus 3), and the extra C6s go on
          # the two separate USB2 ports (buses 5-8). So no bus carries more than
          # rig-1's 4-behind-one-hub, and each rig has one C6 per AP-lock contender.
          esp32c6 = 4;
        } // lib.optionalAttrs (lib.elem config.networking.hostName [ "hitl-rig-4" "hitl-rig-5" ]) {
          # Each has two P4 + C6 boards (seeded units, pi/hitl/reserve/README.md).
          "esp32p4-c6" = 2;
        } else { };
      example = { esp32c6 = 2; "led-mapper-pi" = 2; };
      description = ''
        Per-unit-class (catalog unit type) concurrency caps, layered under
        hitl.maxConcurrent. Unlisted classes are bounded only by the host cap.
      '';
    };
  };
in
{
  imports = [
    concurrencyOptions
    ./hitl-planner.nix
    ./hitl-dev-yield.nix
    ./hitl-dutnet.nix
    ./build-profile.nix
    # Automatic, fleet-coordinated AP channel selection (apChannel above is its boot
    # default); see nix/hitl-autochan.nix.
    (import ./hitl-autochan.nix { inherit apIface apConn; })
  ];

  # The env flags read above, recorded into the closure so `:update` carries them
  # (see build-profile.nix). Normalized: exporting these reproduces this build.
  hitl.buildProfile = {
    SBC_AP_DONGLE = if useApDongle then "1" else "0";
    SBC_SERIALIZE_FLASH = if serializeFlash then "1" else "0";
    SBC_AP_LENIENT = if apBroadcastDhcp then "0" else "1";
    SBC_AP_PMF = if apPmf then "1" else "0";
  };

  # Headless rig: drop the NixOS manual + man-page closure (groff/texinfo/aspell/…),
  # which otherwise dominates the image and deploy download.
  documentation.enable = false;
  documentation.nixos.enable = false;

  # Podman for the per-reservation test containers.
  virtualisation.podman.enable = true;
  virtualisation.containers.enable = true;

  # Tailscale — agents reach the rig over the tailnet, so a move/reflash can't
  # strand it (WiFi alone did, once). The auth key is pre-seeded out of band to
  # authKeyFile (never in git or the nix store, per sbc-base's secrets policy);
  # tailscaled-autoconnect runs `tailscale up` from it on a fresh state dir (e.g.
  # after a reflash) and is a no-op once already logged in. --ssh lets agents SSH
  # to the rig over the tailnet with tailnet identity instead of managed keys.
  # The tailnet hostname IS the system hostname (canonical naming — see README),
  # so every box is distinct on the tailnet (no hitl-rig/hitl-rig-2 collision) and
  # `hitl reserve --require analyzer` can discover it without --server.
  services.tailscale = {
    enable = true;
    authKeyFile = "/var/lib/tailscale/authkey";
    extraUpFlags = [ "--ssh" "--hostname=${config.networking.hostName}" ];
  };

  # mDNS: the host resolves LAN *.local (nssmdns4) AND runs avahi-daemon, whose
  # socket the reservation container bind-mounts so its nss-mdns can resolve
  # *.local through the host (the bridged container can't multicast to the LAN
  # itself). Lets the harness reach a network DUT seeded by hostname
  # (e.g. splanc-max-2.local), not just its ETH IP. See nix/container.nix +
  # internal/runner/podman.go.
  services.avahi = {
    enable = true;
    nssmdns4 = true;
  };

  # Keep avahi up across a crash-at-boot (hitl-rig-1, 2026-12-15 21:24 boot): openresolv's
  # avahi hook signalled the daemon while it was still starting, systemd logged that as a
  # clean exit ("Deactivated successfully", so on-failure would not restart it), and the
  # PID file it left made every later start fail "Failed to create PID file: File exists".
  # The rig then resolved no *.local name for two days, and fpga_ws281x (seeded with
  # splanc-max-2.local) failed every attempt. Same fix as the Pi DUT image
  # (pi/provisioning/nix/ota.nix): clear a stale PID file before each start, and restart
  # on any exit.
  systemd.services.avahi-daemon.serviceConfig = {
    Restart = lib.mkForce "always";
    RestartSec = "2";
    ExecStartPre = [ "-${pkgs.coreutils}/bin/rm -f /run/avahi-daemon/pid" ];
  };

  # `tailscale up` (above) only sets --hostname on a fresh login, so an already-
  # registered rig keeps its old tailnet name across a redeploy. Enforce the
  # canonical hostname on every boot with `tailscale set` (a no-op once correct),
  # so the naming scheme sticks without a reflash.
  systemd.services.tailscale-hostname = {
    description = "Pin the tailscale device hostname to the system hostname";
    after = [ "tailscaled.service" "tailscaled-autoconnect.service" ];
    wants = [ "tailscaled.service" ];
    wantedBy = [ "multi-user.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      ts=${config.services.tailscale.package}/bin/tailscale
      # Wait for the backend to be Running (autoconnect logs in first); `tailscale
      # status` exits non-zero until then. Then pin the name; tolerate a not-yet-
      # ready daemon so boot never blocks on it.
      for _ in $(seq 1 30); do "$ts" status >/dev/null 2>&1 && break; sleep 2; done
      "$ts" set --hostname=${config.networking.hostName} || true
    '';
  };

  # USBIP host modules (attach the dev board into the container / to a remote).
  # Confirmed present in the nixos-raspberrypi kernel (usbip-host/vhci-hcd .ko);
  # the stock nixpkgs kernel (Rockchip rigs) ships them as modules too.
  boot.kernelModules = [ "usbip-host" "vhci-hcd" ]
    # rtw89 is built with -DCONFIG_RTW89_LEDS_MC, so rtw89_core_git needs
    # led-class-multicolor's symbols; load it first so the driver resolves them.
    ++ lib.optionals useApDongle [ "led-class-multicolor" "rtw89_8851bu_git" ];

  # Pi 3B+ onboard USB hub (LAN7515 = hub + Ethernet) reliability. This device tree
  # doesn't describe the hub's power rail, so the onboard_usb_dev driver logs
  # "supply vdd not found, using dummy regulator" and its reset/power sequencing
  # races and times out — "onboard-usb-dev 1-1: can't set config #1, error -110" —
  # which takes the LAN7515 (and thus end0 Ethernet) down, stranding a wired rig.
  # Blacklist the driver so the hub keeps its default (hardware) always-on power
  # instead of the driver's broken sequencing. Pi-3-only: the Pi 5's RP1 USB relies
  # on this driver, so never blacklist it there.
  boot.blacklistedKernelModules = lib.optionals isPi3 [ "onboard_usb_dev" ];

  # The Pi 5 config.txt USB current limit lives in ./hitl-rpi.nix, imported only for
  # the Raspberry Pi family (a Rockchip rig has no hardware.raspberry-pi options).

  # Dedicated USB AP radio (RTL8851BU / rtw89), only when SBC_AP_DONGLE=1. A
  # post-boot module (not initrd/kernel), so it rides the deploy_live layer — no SD
  # reimage. udev autoloads it once usb_modeswitch flips the dongle into WiFi mode.
  boot.extraModulePackages = lib.optionals useApDongle [ rtl8851bu ];

  # rtw89 loads rtw8851b_fw-1.bin from /lib/firmware/rtw89; our driver derivation
  # ships it (nixpkgs' linux-firmware predates 8851BU). No WiFi without it. The BT
  # half needs rtl_bt/rtl8851bu_fw.bin, which the trimmed rig firmware set omits —
  # ship it so btusb can bring the dongle's hci up (else it registers but stays DOWN).
  # rtl8851buBt (the BT half's firmware) ships on EVERY rig so a dongle plugged into
  # any bench brings its hci up and the daemon can prefer it (see the header comment).
  # rtl8851bu (the WiFi/AP half) is still gated on the AP-dongle flag.
  hardware.firmware = lib.optionals useApDongle [ rtl8851bu ]
    ++ [ rtl8851buBt ];

  # Stable name for the USB AP radio: rename the rtw89 AP interface (driver
  # rtw89_8851bu_git, the usb_driver's KBUILD_MODNAME) to ap0 so the AP profile
  # targets it regardless of wlanN enumeration order. Applied by systemd-udevd.
  systemd.network.links = lib.optionalAttrs useApDongle {
    "10-hitl-ap" = {
      matchConfig.Driver = "rtw89_8851bu_git";
      linkConfig.Name = "ap0";
    };
  };

  # Bluetooth controller (hci0) for BLE central: agents scan/connect to the DUT's
  # GATT from inside the container via bleak, which drives the host bluetoothd
  # over the system D-Bus socket (mounted into the container by the daemon).
  hardware.bluetooth.enable = true;
  hardware.bluetooth.powerOnBoot = true;

  # Disable btusb USB autosuspend. The RTL8851BU BT half (rtl8851bu-bt.nix) wedges LE
  # scanning if it autosuspends near a scan: the per-rig BLE-adapter mutex idles the
  # dongle past its 2s autosuspend delay between provisions, and the resume/scan-disable
  # race on this Realtek controller leaves BlueZ discovery stuck FINDING — so every LE
  # scan returns empty and Improv provisioning fails "no Improv device found in scan"
  # across all DUTs until a manual `systemctl restart bluetooth` (root cause of the
  # fleet-wide netstack-lane wedge seen 2026-09-28). The udev power/control=on rule
  # below is belt-and-suspenders (usbcore can suspend independently of the module
  # param). Harmless — only keeps a mains-powered controller awake; effective at next
  # module load / reboot.
  boot.extraModprobeConfig = "options btusb enable_autosuspend=0";

  # Let the container's non-root agent open the C6's raw USB (libusb: openocd/gdb
  # over the built-in USB-JTAG); the device nodes are otherwise root-only.
  services.udev.extraRules = ''
    SUBSYSTEM=="usb", ATTR{idVendor}=="303a", MODE="0666"
  '' + ''
    # FX2/fx2lafw logic analyzer, both the bare-clone VID:PID and the fx2lafw one
    # it re-enumerates to after firmware upload. Shipped on every rig (the daemon
    # self-gates on the FX2 being present); world-writable on this single-purpose
    # bench, where the daemon (root) owns it — belt-and-suspenders.
    SUBSYSTEM=="usb", ATTR{idVendor}=="0925", ATTR{idProduct}=="3881", MODE="0666"
    SUBSYSTEM=="usb", ATTR{idVendor}=="1d50", ATTR{idProduct}=="608c", MODE="0666"
  '' + ''
    # RTL8851BU USB dongle: it enumerates as a CD-ROM (0bda:1a2b); StandardEject
    # flips it into combo mode (re-enumerates as 0bda:b851), after which the
    # rtw89_8851bu_git driver binds the WiFi half (AP dongle → .link renames to ap0)
    # and the in-tree btusb binds the BT half (its hci, firmware above). Shipped on
    # every rig so a dongle plugged into any bench is used automatically (BT half);
    # the rule only matches the dongle's VID:PID, so it's inert without one.
    ACTION=="add", SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="1a2b", RUN+="${pkgs.usb-modeswitch}/bin/usb_modeswitch -v 0bda -p 1a2b -K"
    # Pin the combo dongle awake (see boot.extraModprobeConfig above): USB autosuspend
    # on the RTL8851BU BT half wedges LE scanning. usbcore can suspend the device
    # independently of btusb's enable_autosuspend param, so also hold power/control=on.
    ACTION=="add", SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="b851", TEST=="power/control", ATTR{power/control}="on"
  '';

  # The container's agent runs as uid 1000; the host needs a matching passwd entry
  # or the system D-Bus rejects its BLE connections (D-Bus won't accept a uid it
  # can't resolve). No login — this exists purely for credential resolution.
  users.groups.hitl-agent.gid = 1000;
  users.users.hitl-agent = {
    uid = 1000;
    group = "hitl-agent";
    isNormalUser = true;
    createHome = false;
    home = "/var/empty";
    shell = "${pkgs.shadow}/bin/nologin";
    description = "uid match for the HITL container agent (D-Bus)";
  };

  # Let the container (its agent user, over the mounted system D-Bus) drive
  # org.bluez for BLE central. Permissive, but this is a single-purpose bench.
  services.dbus.packages = [
    (pkgs.writeTextDir "share/dbus-1/system.d/hitl-bluetooth.conf" ''
      <!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
       "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
      <busconfig>
        <policy context="default">
          <allow send_destination="org.bluez"/>
          <allow send_destination="org.bluez" send_interface="org.freedesktop.DBus.Properties"/>
          <allow send_destination="org.bluez" send_interface="org.freedesktop.DBus.ObjectManager"/>
        </policy>
      </busconfig>
    '')
  ];

  # The `hitl` CLI is handy on the rig too; usbutils for lsusb/bus ids, usbip for
  # bind/attach; bluez for btmon (the daemon runs it for per-reservation BLE HCI
  # capture, and a human on the rig can `btmon -r` a fetched trace).
  environment.systemPackages = [ hitl pkgs.usbutils pkgs.linuxPackages.usbip pkgs.bluez ]
    # sigrok-cli + fx2lafw firmware ship on every rig (the daemon self-gates on the
    # FX2 being present); usb-modeswitch for the dongle.
    ++ sigrok.packages
    ++ [ pkgs.usb-modeswitch ];

  # Load the test image into Podman at boot (and on every deploy — the ExecStart
  # store path changes with the image, so switch-to-configuration re-runs this).
  systemd.services.hitl-image-load = {
    description = "Load the HITL test container image into podman";
    wantedBy = [ "multi-user.target" ];
    before = [ "hitl-manager.service" ];
    after = [ "network.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      # Untag the old image first: `podman load` will not move ${imageRef} to the
      # freshly-built image while the old one holds the tag, so container.nix
      # changes would silently never reach the rig. Untagging does NOT touch running
      # reservation containers: they keep the old image (by id) until they finish,
      # and every new reservation starts on the new one. A redeploy must never kill
      # running work (owner rule), so this no longer removes hitl containers;
      # hitl-reserved re-adopts the live ones and removes only unheld leftovers. The
      # prune drops old images no container uses any more.
      ExecStart = pkgs.writeShellScript "hitl-image-load" ''
        set -u
        pm=${pkgs.podman}/bin/podman
        $pm untag ${imageRef} 2>/dev/null || true
        $pm load -i ${image}
        $pm image prune -f >/dev/null 2>&1 || true
      '';
    };
  };

  # Provisioning AP — an always-on NetworkManager AP on the dedicated WiFi radio
  # (wlan0). autoconnect=true with a high priority so it owns wlan0 on boot and
  # stays up (the uplink is Ethernet; nothing else should claim the radio — any
  # STA profile that could is dropped, see below). A fixed 2.4 GHz channel (the
  # C6's band) since there's no STA to co-channel with. ipv4.method=shared → NM's
  # built-in dnsmasq gives DHCP + NAT on 10.42.0.0/24 (gw 10.42.0.1), NAT'd out
  # via Ethernet.
  networking.networkmanager.ensureProfiles.profiles.${apConn} = {
    connection = {
      id = apConn;
      type = "wifi";
      interface-name = apIface;
      autoconnect = "true";
      autoconnect-priority = "999";
    };
    wifi = {
      mode = "ap";
      ssid = apSsid;
      band = "bg";
      channel = toString apChannel;
    };
    wifi-security = {
      key-mgmt = "wpa-psk";
      proto = "rsn";
      psk = apPsk;
      # Pin CCMP (AES) for BOTH pairwise and group. With these unset, NM/wpa_supplicant
      # leaves the RSN GROUP cipher at its legacy default (TKIP) — which no modern
      # commercial AP uses and which the CCMP-only heapless netstack cannot do. The AP
      # then associates a correctly-CCMP-declaring STA and immediately deauths it with
      # reason 18 (invalid group cipher), storming re-join. Forcing CCMP makes the rig a
      # true WPA2/WPA3-style AP so the netstack (and the commercial-AP path it mirrors)
      # completes association + the 4-way. Vendor esp_wifi is unaffected (CCMP-capable).
      group = "ccmp";
      pairwise = "ccmp";
    } // lib.optionalAttrs apPmf {
      # 802.11w Management Frame Protection: "optional" (MFP-capable, not required) —
      # advertise like a modern AP without rejecting an STA that doesn't negotiate PMF.
      pmf = "2";
    };
    ipv4.method = "shared";
    ipv6.method = "ignore";
  };

  # Keep the provisioning-AP's neighbour table CORRECT for every leased DUT. Root cause
  # (proven by monitoring the AP's neigh+lease tables through a concurrent suite): the
  # netstack DUT firmware picks a FRESH random locally-administered MAC every boot
  # (02:0c:6a:xx:xx:xx — netstack_transport.cpp:1084, to dodge the AP's stale-4-way-SA →
  # PMF SA-Query/status-30 on same-MAC re-assoc). Each boot/reflash (dozens per suite ×
  # flaky retries) thus leaves a dead 02:0c:6a lease + neighbour entry. When dnsmasq later
  # REUSES that pool IP for a new boot's new MAC, the AP's neighbour entry for the DUT's
  # live IP still points at the PREVIOUS boot's DEAD MAC → the AP misroutes the inbound
  # wss/cert flight to nowhere → "ws never came up / timed out during opening handshake"
  # (the rotating hard-fail; observed in 733/437 per-second snapshots on rig-1/rig-2).
  # (The sibling #190 failure — a joining DUT's NM IPv4 ACD seeing a ghost as a duplicate
  # DHCP conflict — is the same pollution; the DUT side also disables ACD via dad-timeout 0.)
  #
  # A blind periodic `ip neigh flush` (the prior fix) only mitigated this on a cadence and
  # churned ACTIVE DUTs' entries. Instead RECONCILE: every 2s, force neigh[ip] = the
  # CURRENT lessee MAC for each active DHCP lease. Deterministic (a reused IP is corrected
  # within 2s of the new lease), targeted (only ever SETS correct entries, never deletes a
  # live DUT's), and drops the misroute-condition to ZERO (measured 733/437 → 0 across a
  # concurrent suite, no active-DUT disruption). NB dnsmasq's own dhcp-script hook can't do
  # this — NM runs dnsmasq with CAP_NET_RAW only (no CAP_NET_ADMIN), so `ip neigh` from the
  # hook fails; this service runs as root. arp_accept=1 additionally lets the AP adopt the
  # DUT's own gratuitous-ARP announce (netstack_transport.cpp:1551).
  boot.kernel.sysctl."net.ipv4.conf.${apIface}.arp_accept" = 1;
  systemd.services.hitl-ap-arp-flush = {
    description = "Reconcile provisioning-AP neighbours to current DHCP lessees (kill stale-MAC misroute)";
    wantedBy = [ "multi-user.target" ];
    after = [ "NetworkManager.service" ];
    serviceConfig = {
      Restart = "always";
      RestartSec = "10s";
      ExecStart = pkgs.writeShellScript "hitl-ap-neigh-sync" ''
        leases=/var/lib/NetworkManager/dnsmasq-${apIface}.leases
        while true; do
          if [ -f "$leases" ]; then
            while read -r _exp mac ip _rest; do
              case "$ip" in
                10.42.0.*) [ -n "$mac" ] && ${pkgs.iproute2}/bin/ip neigh replace "$ip" \
                  lladdr "$mac" dev ${apIface} nud reachable 2>/dev/null || true ;;
              esac
            done < "$leases"
          fi
          # reap only DEAD ghosts (FAILED); never touches a REACHABLE/STALE live entry.
          ${pkgs.iproute2}/bin/ip neigh flush dev ${apIface} nud failed 2>/dev/null || true
          sleep 2
        done
      '';
    };
  };

  # Force NM's shared-mode dnsmasq to BROADCAST DHCP replies (default; see
  # apBroadcastDhcp). NM's shared (ipv4.method=shared) dnsmasq reads extra options
  # from this drop-in dir; with dhcp-broadcast the OFFER/ACK go out group-addressed
  # (A1=ff:ff:ff:ff:ff:ff) and GTK-encrypted, so every join on this rig exercises the
  # netstack's group-frame RX + GTK-decrypt path that a unicast OFFER would hide.
  environment.etc = lib.optionalAttrs apBroadcastDhcp {
    "NetworkManager/dnsmasq-shared.d/hitl-broadcast-dhcp.conf".text = ''
      dhcp-broadcast
    '';
  };

  # Let the rig's reservation containers reach DUTs on the AP. NM's shared mode
  # (ipv4.method=shared) installs a private nft table `nm-shared-<iface>` whose
  # filter_forward chain ends in `oifname <iface> reject` — it blocks every NEW
  # connection forwarded INTO the AP subnet (shared mode expects clients to reach
  # OUT, not to be reached). That silently drops podman-bridge → wlan0 → DUT, so an
  # agent's container can't poke the device. NM regenerates that table on every AP
  # (re)activation, so re-insert an allow for the podman bridge on each `up` via a
  # dispatcher (idempotent). Scope is the local podman bridge only, not arbitrary
  # forwarding into the AP.
  networking.networkmanager.dispatcherScripts = [{
    type = "basic";
    source = pkgs.writeShellScript "hitl-ap-container-forward" ''
      iface="$1"; action="$2"
      [ "$iface" = "${apIface}" ] || exit 0
      case "$action" in up | dhcp4-change | connectivity-change) ;; *) exit 0 ;; esac
      tbl="nm-shared-${apIface}"
      rule='iifname "podman0" oifname "${apIface}" accept'
      ${pkgs.nftables}/bin/nft list chain ip "$tbl" filter_forward 2>/dev/null | grep -qF "$rule" \
        || ${pkgs.nftables}/bin/nft insert rule ip "$tbl" filter_forward \
             iifname "podman0" oifname "${apIface}" accept 2>/dev/null || true
    '';
  }] ++ lib.optional (apTxpowerMbm != null) {
    # Fixed AP txpower (apTxpowerMbm above), re-applied on every AP `up`: NM
    # (re)activation and a module reload both reset it. Resolve the phy from the
    # netdev each time, since the phy index changes when the module reloads.
    type = "basic";
    source = pkgs.writeShellScript "hitl-ap-txpower" ''
      iface="$1"; action="$2"
      [ "$iface" = "${apIface}" ] && [ "$action" = up ] || exit 0
      phy=$(cat /sys/class/net/${apIface}/phy80211/name 2>/dev/null) || exit 0
      ${pkgs.iw}/bin/iw phy "$phy" set txpower fixed ${toString apTxpowerMbm} \
        || echo "hitl-ap-txpower: failed to set ${toString apTxpowerMbm} mBm on $phy" >&2
    '';
  };

  # AP NAT watchdog: detect and self-heal a missing `nm-shared-<apIface>` table.
  # Incident 2026-12-10, hitl-rig-2: the table (the 10.42.0.0/24 masquerade and the
  # filter_forward chain) vanished while the AP connection stayed up. NM and its
  # dnsmasq never restarted, and the AP was never cycled, so neither NM nor the
  # dispatcher above put it back. DUTs still associated and got DHCP, but had no
  # route out: no SNTP or internet. clock_sntp_netstack failed on main for hours
  # with nothing in the journal, because NM logs at WARN. It was a targeted delete
  # of that one table, not `nft flush ruleset`: the iptables-nft and tailscale
  # tables kept their boot-time handles. Who did it is still unknown.
  #
  # Every 30 s this checks that, while the AP is active:
  #   - the masquerade rule is in the table,
  #   - the podman0 -> AP accept rule is there (agents reaching DUTs),
  #   - net.ipv4.ip_forward is 1.
  # If something is missing, it re-checks 3 s later, so it never races NM's own AP
  # (re)activation, which deletes and re-adds the table. It then restores what is
  # missing. The restore is NON-DISRUPTIVE: it rewrites the table with `nft -f`,
  # rule for rule what NM 1.52 installs (plus the podman0 rule), in one atomic
  # transaction. That table is NM's, and this stays compatible with it: on the
  # next AP `down` NM deletes it, and on `up` NM adds and flushes it. No Wi-Fi
  # drop, and a running test never notices. `nmcli con up ${apConn}`, which drops
  # every DUT off the AP for a few seconds, is only a FALLBACK: when the nft
  # restore fails or does not verify, and at most once every 10 min.
  #
  # Each detection and restore is logged at err/warning priority, along with a
  # forensic snapshot (tables, NM/dnsmasq PIDs, active connections) to help find
  # who deletes the table. The state is exported to Prometheus through Alloy's
  # textfile collector (observability/alloy.alloy) as hitl_ap_* series.
  systemd.services.hitl-ap-nat-watchdog = {
    description = "Detect + restore the provisioning-AP NAT (nm-shared-${apIface}) and export its state";
    after = [ "NetworkManager.service" ];
    serviceConfig = {
      Type = "oneshot";
      StateDirectory = "hitl-ap-nat-watchdog";
      ExecStart = pkgs.writeShellScript "hitl-ap-nat-watchdog" ''
        set -u
        PATH=${lib.makeBinPath [ pkgs.coreutils pkgs.gnugrep pkgs.gawk pkgs.iproute2 pkgs.procps pkgs.nftables config.networking.networkmanager.package ]}
        iface=${apIface}
        conn=${apConn}
        tbl="nm-shared-$iface"
        state=/var/lib/hitl-ap-nat-watchdog
        promdir=/run/hitl-textfile
        nmcli_min_interval=600
        # sd-daemon priority prefixes: <3> err, <4> warning, <6> info.
        log() { echo "<$1>$2"; }

        # Persistent counters (survive reboots; Prometheus counters only need to be
        # monotonic, and these never go backwards).
        get() { cat "$state/$1" 2>/dev/null || echo 0; }
        bump() { echo $(( $(get "$1") + 1 )) > "$state/$1"; }
        put() { echo "$2" > "$state/$1"; }

        # AP network from the iface's own address (NM's shared default is
        # 10.42.0.1/24). The masquerade rule uses the NETWORK address.
        ap_net() {
          local cidr ip plen a b c d n mask
          cidr=$(ip -4 -o addr show dev "$iface" scope global 2>/dev/null | awk '{print $4; exit}')
          [ -n "$cidr" ] || return 1
          ip=''${cidr%/*}; plen=''${cidr#*/}
          IFS=. read -r a b c d <<< "$ip"
          n=$(( (a << 24) | (b << 16) | (c << 8) | d ))
          mask=$(( plen == 0 ? 0 : (0xffffffff << (32 - plen)) & 0xffffffff ))
          n=$(( n & mask ))
          echo "$(( (n >> 24) & 255 )).$(( (n >> 16) & 255 )).$(( (n >> 8) & 255 )).$(( n & 255 ))/$plen"
        }
        ap_up() {
          [ "$(nmcli -t -g GENERAL.STATE connection show "$conn" 2>/dev/null)" = activated ] \
            && net=$(ap_net)
        }
        masq_ok() {
          nft list chain ip "$tbl" nat_postrouting 2>/dev/null \
            | grep -qF "ip saddr $net ip daddr != $net masquerade"
        }
        podman_ok() {
          nft list chain ip "$tbl" filter_forward 2>/dev/null \
            | grep -qF "iifname \"podman0\" oifname \"$iface\" accept"
        }
        fwd_ok() { [ "$(cat /proc/sys/net/ipv4/ip_forward)" = 1 ]; }
        all_ok() { masq_ok && podman_ok && fwd_ok; }

        forensics() {
          log 4 "forensics: tables: $(nft list tables 2>&1 | tr '\n' ' ')"
          log 4 "forensics: NetworkManager pid=$(pgrep -x NetworkManager | tr '\n' ' ') dnsmasq pid=$(pgrep -f "nm-dnsmasq-$iface" | tr '\n' ' ') uptime=$(cut -d' ' -f1 /proc/uptime)s"
          log 4 "forensics: active: $(nmcli -t -f NAME,DEVICE,STATE connection show --active 2>&1 | tr '\n' ' ')"
        }

        # The whole table as NM 1.52 writes it for ipv4.method=shared (+ our podman0
        # accept ahead of the rejects). add+flush+refill in ONE nft transaction:
        # atomic, idempotent, and no AP or Wi-Fi disruption.
        nft_restore() {
          nft -f - <<EOF
        add table ip $tbl
        flush table ip $tbl
        add chain ip $tbl nat_postrouting { type nat hook postrouting priority srcnat; policy accept; }
        add rule ip $tbl nat_postrouting ip saddr $net ip daddr != $net masquerade
        add chain ip $tbl filter_forward { type filter hook forward priority filter; policy accept; }
        add rule ip $tbl filter_forward iifname "podman0" oifname "$iface" accept
        add rule ip $tbl filter_forward ip daddr $net oifname "$iface" ct state { established, related } accept
        add rule ip $tbl filter_forward ip saddr $net iifname "$iface" accept
        add rule ip $tbl filter_forward iifname "$iface" oifname "$iface" accept
        add rule ip $tbl filter_forward iifname "$iface" reject
        add rule ip $tbl filter_forward oifname "$iface" reject
        EOF
        }

        net=""
        if ap_up && ! all_ok; then
          # Debounce: an AP (re)activation briefly deletes the table. Look again.
          sleep 3
          if ap_up && ! all_ok; then
            now=$(date +%s)
            put last_missing_ts "$now"
            if ! masq_ok; then
              bump missing_nat
              log 3 "AP NAT MISSING: no '$net' masquerade in ip $tbl (AP $conn on $iface is up). DUTs have no internet. Restoring."
              forensics
              if nft_restore && masq_ok && podman_ok; then
                bump restores_nat_nft; put last_restore_ts "$now"
                log 3 "AP NAT RESTORED via nft (non-disruptive): ip $tbl rebuilt."
              else
                bump restore_failures
                last_nmcli=$(get last_nmcli_ts)
                if [ $(( now - last_nmcli )) -ge $nmcli_min_interval ]; then
                  log 3 "AP NAT nft restore FAILED; falling back to 'nmcli connection up $conn' (drops all DUTs off the AP for a few seconds)."
                  put last_nmcli_ts "$now"
                  nmcli --wait 60 connection up "$conn" 2>&1 | while read -r l; do log 4 "nmcli: $l"; done
                  sleep 2
                  if ap_up && masq_ok; then
                    bump restores_nat_nmcli; put last_restore_ts "$(date +%s)"
                    log 3 "AP NAT RESTORED via nmcli connection up $conn."
                  else
                    bump restore_failures
                    log 3 "AP NAT STILL MISSING after nmcli connection up $conn. Needs a human."
                  fi
                else
                  log 3 "AP NAT STILL MISSING; nmcli fallback rate-limited (last $(( now - last_nmcli ))s ago < ''${nmcli_min_interval}s)."
                fi
              fi
            fi
            if masq_ok && ! podman_ok; then
              log 4 "AP container-forward rule missing in ip $tbl filter_forward; re-inserting (podman0 -> $iface)."
              if nft insert rule ip "$tbl" filter_forward iifname "podman0" oifname "$iface" accept && podman_ok; then
                bump restores_podman_nft; put last_restore_ts "$now"
              else
                bump restore_failures
                log 3 "AP container-forward rule re-insert FAILED."
              fi
            fi
            if ! fwd_ok; then
              log 3 "net.ipv4.ip_forward is 0 while the AP is up; setting it to 1."
              if sysctl -qw net.ipv4.ip_forward=1; then
                bump restores_ip_forward; put last_restore_ts "$now"
              else
                bump restore_failures
              fi
            fi
          fi
        fi

        # Export the state AFTER any remediation.
        up=0; nat=0; pod=0
        if ap_up; then
          up=1
          masq_ok && nat=1
          podman_ok && pod=1
        fi
        fwd=0; fwd_ok && fwd=1
        mkdir -p "$promdir"
        tmp=$(mktemp "$promdir/.hitl_ap_nat.XXXXXX")
        cat > "$tmp" <<EOF
        # HELP hitl_ap_up 1 if the provisioning-AP connection is activated and the AP iface has an IPv4 address.
        # TYPE hitl_ap_up gauge
        hitl_ap_up{iface="$iface"} $up
        # HELP hitl_ap_nat_present 1 if the AP subnet masquerade rule is in the nm-shared table. DUTs have no internet when this is 0 and hitl_ap_up is 1.
        # TYPE hitl_ap_nat_present gauge
        hitl_ap_nat_present{iface="$iface"} $nat
        # HELP hitl_ap_container_forward_present 1 if the podman0->AP accept rule (agents reaching DUTs) is present.
        # TYPE hitl_ap_container_forward_present gauge
        hitl_ap_container_forward_present{iface="$iface"} $pod
        # HELP hitl_ap_ip_forward 1 if net.ipv4.ip_forward is enabled.
        # TYPE hitl_ap_ip_forward gauge
        hitl_ap_ip_forward $fwd
        # HELP hitl_ap_nat_missing_total Times the watchdog found the AP masquerade missing while the AP was up.
        # TYPE hitl_ap_nat_missing_total counter
        hitl_ap_nat_missing_total{iface="$iface"} $(get missing_nat)
        # HELP hitl_ap_nat_restores_total Successful restores, by what was restored and how.
        # TYPE hitl_ap_nat_restores_total counter
        hitl_ap_nat_restores_total{iface="$iface",component="nat_table",method="nft"} $(get restores_nat_nft)
        hitl_ap_nat_restores_total{iface="$iface",component="nat_table",method="nmcli"} $(get restores_nat_nmcli)
        hitl_ap_nat_restores_total{iface="$iface",component="container_forward",method="nft"} $(get restores_podman_nft)
        hitl_ap_nat_restores_total{iface="$iface",component="ip_forward",method="sysctl"} $(get restores_ip_forward)
        # HELP hitl_ap_nat_restore_failures_total Restore attempts that failed or did not verify.
        # TYPE hitl_ap_nat_restore_failures_total counter
        hitl_ap_nat_restore_failures_total{iface="$iface"} $(get restore_failures)
        # HELP hitl_ap_nat_last_restore_timestamp_seconds Unix time of the last successful restore (0 = never).
        # TYPE hitl_ap_nat_last_restore_timestamp_seconds gauge
        hitl_ap_nat_last_restore_timestamp_seconds{iface="$iface"} $(get last_restore_ts)
        # HELP hitl_ap_nat_watchdog_last_run_timestamp_seconds Unix time the watchdog last completed a check.
        # TYPE hitl_ap_nat_watchdog_last_run_timestamp_seconds gauge
        hitl_ap_nat_watchdog_last_run_timestamp_seconds $(date +%s)
        EOF
        chmod 0644 "$tmp"
        mv -f "$tmp" "$promdir/hitl_ap_nat.prom"
      '';
    };
  };
  systemd.timers.hitl-ap-nat-watchdog = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "60s";
      OnUnitActiveSec = "30s";
      AccuracySec = "1s";
    };
  };

  # The radio is AP-only. autoconnect-priority=999 above means NM always brings
  # the AP up on wlan0 in preference to any (baked or seeded) STA profile — an AP
  # connection can always activate, so it wins the device over a lower-priority
  # STA. The uplink is Ethernet, so no STA is needed here.

  # The reservation daemon (hitl-reserved, from the hitl-reserve module). Reads the
  # baked catalog for its reservable units + shared resources; per-host values (the
  # provisioning-AP SSID/PSK, derived from the hostname) come in as flags since the
  # catalog is fleet-identical. USB C6 boards are auto-discovered and network DUTs
  # are runtime-seeded (scripts/seed-network-dut.sh -> the catalog's seeded_file).
  # Host-shared dir the reservation containers hold the BLE-adapter flock across
  # (see the --mount /run/hitl-provision below). /run is tmpfs, so a tmpfiles rule
  # recreates it each boot; world-writable because a non-root container agent user
  # creates the lock file inside it. It only ever holds a zero-byte lock file.
  systemd.tmpfiles.rules = [
    "d /run/hitl-provision 0777 root root -"
    # Per-rig AP-EXCLUSIVE bandwidth lock dir (the airtime twin of the BLE-adapter and
    # flash locks). Every DUT on a rig shares ONE AP on ONE 2.4 GHz channel with no
    # airtime-fairness lever, so under concurrent multi-DUT load a sibling's throughput
    # starves the channel — breaking cross-DUT isolation (provision-phase DHCP-OFFER
    # timeouts, throughput/TLS-latency starvation). A bandwidth-heavy test / a provision
    # join window holds an flock across this dir (hitl_client.ap_lock / hitl_improv's
    # _ap_lock) to take the air exclusively for just that phase. Always-on (the single-
    # AP/single-channel contention is fleet-wide); harmless where unused since the
    # harness self-gates on the mount's presence. Same tmpfs/world-writable rationale
    # as /run/hitl-provision above.
    "d /run/hitl-ap-lock 0777 root root -"
  ]
  # The flash/USB-serial lock dir exists only on a serialize-flash rig; its mere
  # presence in the container is what arms hitl_client.ssh_serialized's flock.
  ++ lib.optional serializeFlash "d /run/hitl-flash 0777 root root -"
  ++ lib.optional (dutTxAttenDb != null || dutBoards != { }) "d /run/hitl-dut 0755 root root -"
  ++ lib.optional (dutTxAttenDb != null)
    "f+ /run/hitl-dut/txatten-db 0444 root root - ${toString dutTxAttenDb}"
  ++ lib.mapAttrsToList (unit: board: "f+ /run/hitl-dut/board-${unit} 0444 root root - ${board}")
    dutBoards;

  # Hardware watchdog. A wedged rig (a Pi 3 locked up by a USB-bus stall under
  # concurrent DUT load — the very thing SBC_SERIALIZE_FLASH prevents — or any
  # kernel/PID1 hang) otherwise stays dead on the tailnet until a human power-cycles
  # it. The SoC watchdog (/dev/watchdog: bcm2835_wdt on every Pi, dw_wdt on an
  # RK3399 Rock Pi 4, both bound from the device tree) lets systemd pet it on a
  # timer and hard-reset the board when the system stops responding, so an
  # unattended rig self-heals. The BCM hardware
  # caps the timeout at ~15 s, so systemd pings well within that; a clean reboot
  # keeps the watchdog armed too, so even a stuck shutdown recovers.
  systemd.watchdog.runtimeTime = "15s";

  systemd.services.hitl-manager = {
    description = "HITL reservation manager";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" "tailscaled.service" "hitl-image-load.service" ];
    wants = [ "network-online.target" "hitl-image-load.service" ];
    # Force switch-to-configuration to RESTART the daemon whenever its binary
    # changes. The ExecStart store path already changes with `hitl`, so this should
    # be implicit — but in practice a live `deploy_live` switch left the OLD daemon
    # process running against the NEW unit (only a reboot picked up the new binary,
    # so a redeployed rig silently kept serving stale behaviour). Listing the
    # package in restartTriggers puts the unit in switch-to-configuration's
    # always-restart set, keyed on the exact binary, so a deploy reliably swaps it.
    restartTriggers = [ "${hitl}/bin/hitl-reserved" "${catalogFile}" ];
    # A deploy restarts ONLY the daemon; running reservations keep running.
    #  * stopIfChanged = false: switch-to-configuration restarts the unit after
    #    daemon-reload, with the NEW unit file, instead of stopping it under the old
    #    one first (the old KillMode would kill every reservation container).
    #  * KillMode = process (below): stopping signals only hitl-reserved, never the
    #    containers' conmons.
    #  * --systemd-run (below): each reservation's podman/conmon runs in its own
    #    transient scope (hitl-env-<id>.scope, machine.slice), outside this cgroup.
    # The new daemon reloads queue.json (queued AND active reservations) and
    # re-adopts every environment still running, so no drain is needed to deploy.
    stopIfChanged = false;
    # No restart rate-limit ([Unit] section): a reservation rig's daemon must
    # always come back, and rapid redeploys (or a crash loop during bring-up)
    # shouldn't trip the default StartLimitBurst and wedge it into a
    # "failed, refuses to start" state that then needs a manual reset-failed.
    unitConfig.StartLimitIntervalSec = 0;
    # sigrok-cli captures a unit's tapped LED line when an FX2 is present (shipped
    # on every rig; the analyzer broker self-gates on presence); getent resolves a
    # *.local network-DUT address host-side (nss-mdns) before the runner injects the
    # IP into the reservation container; podman/openssh for the reservation env.
    path = [ pkgs.podman pkgs.iproute2 pkgs.openssh pkgs.getent ]
      ++ sigrok.packages;
    serviceConfig = {
      ExecStart =
        lib.concatStringsSep " " ([
          "${hitl}/bin/hitl-reserved"
          "--addr :${toString apiPort}"
          "--catalog ${catalogFile}"
          "--workspace splanc"
          # The canonical host name: the generalized daemon uses this for BOTH the
          # metrics/status `host` label AND the reservation endpoint clients dial.
          # Keep it un-suffixed (the tailnet resolves the bare name via MagicDNS): a
          # `.local` here would leak into the `host` metric label, breaking continuity
          # with the pre-migration `rig` label (which was the bare hostname). The old
          # daemon had a separate --rig (label) and --host (.local address); the
          # generalized one has a single canonical name.
          "--host ${config.networking.hostName}"
          "--image ${imageRef}"
          "--podman ${pkgs.podman}/bin/podman"
          "--privileged=${lib.boolToString privilegedContainers}"
          "--state-dir /var/lib/hitl"
          # Each reservation environment in its own systemd scope, so it survives a
          # daemon restart/redeploy (see stopIfChanged above).
          "--systemd-run ${pkgs.systemd}/bin/systemd-run"
          # Concurrency caps: host-wide + per unit class (see the hitl.maxConcurrent*
          # options at the top of this module for the why). Surplus reservations
          # queue (FIFO) and start as active ones release. These are the DEFAULTS
          # only: `hitl limits --set …` / pi/hitl/scripts/hitl-limits.sh changes them
          # live (PUT /admin/limits), persisted in /var/lib/hitl/limits.json, and a
          # live override wins over these until `--reset`.
          "--max-concurrent ${toString cfgConc.maxConcurrent}"
          # Planner mode, per rig (nix/hitl-planner.nix; default off).
          "--planner ${config.hitl.planner}"
          # Dev work yields to waiting CI, per rig (nix/hitl-dev-yield.nix): no dev
          # backfill onto boards a queued CI request needs, and the dev hold limit.
          "--backfill-guard=${lib.escapeShellArg config.hitl.backfillGuard}"
          "--dev-hold-limit=${config.hitl.devHoldLimit}"
        ] ++ plannerReserveArgs ++ classCapArgs ++ [
          # Per-station AP link stats (`iw station dump`) for a reservation's own DUT
          # stations: GET/POST /reservation/{id}/wifi (hitl_client.wifi_stations). The
          # daemon maps a station IP to its current MAC via NM's dnsmasq leases.
          "--wifi-iface ${apIface}"
          "--wifi-leases /var/lib/NetworkManager/dnsmasq-${apIface}.leases"
          "--iw ${pkgs.iw}/bin/iw"
          # Each reservation's container only reaches its own boards (nix/hitl-dutnet.nix).
          "--dut-net-filter ${config.hitl.dutNetFilter}"
          "--dut-net-unknown ${config.hitl.dutNetUnknown}"
          "--nft ${pkgs.nftables}/bin/nft"
        ] ++ lib.mapAttrsToList (serial: mac: "--board-mac ${serial}=${mac}") config.hitl.boardMacs ++ [
          # Reservation containers reach the daemon's shared-resource brokers (e.g.
          # the logic analyzer at POST /shared/logic-analyzer) over the podman host
          # gateway; keep the port in sync with --addr above ($HITL_BROKER_URL).
          "--broker-url http://host.containers.internal:${toString apiPort}"
          # The AP is always-on (NM autoconnect); the daemon only ADVERTISES its
          # creds in /status so the harness can provision a DUT onto it with no OOB
          # creds. SSID = hostname (per-rig), so it's a flag, not in the catalog.
          "--provisioning-ssid ${apSsid}"
          "--provisioning-psk ${apPsk}"
          # Share the host system dbus socket into every reservation container so
          # in-container BLE (bleak: Improv provisioning + hitl-ble) can drive the
          # host bluetoothd — the old daemon bind-mounted this; the generalized one
          # needs it passed explicitly. --mount skips it if the socket is absent, so a
          # rig without bluetoothd is unaffected.
          "--mount /run/dbus/system_bus_socket:/run/dbus/system_bus_socket"
          # Per-rig BLE-adapter mutex for provisioning. A rig has ONE Bluetooth
          # controller (the USB dongle) shared by every reservation container over
          # the host system D-Bus (bluetoothd), and BLE provisioning is adapter-
          # exclusive end to end: two containers discovering/connecting at once
          # collide, and a second container's activity drops the Improv join-confirm
          # notification off the first's link right as its DUT brings up Wi-Fi, so a
          # DUT joins (DHCP lease appears) yet its provisioner times out. The AP
          # itself stays up the whole time (NM autoconnect), so already-joined DUTs
          # are reached over the network with no exclusion — only the BLE provision
          # is serialized. Bind-mount a per-host dir into every container so the
          # in-container provisioner (hitl_improv.py) holds an flock across it — a
          # host-wide mutex, since a bind mount shares the inode — for the whole
          # provision. --mount skips it if the dir is absent, so a rig not yet
          # redeployed just provisions unserialized.
          "--mount /run/hitl-provision:/run/hitl/provision-lock"
          # Per-rig AP-exclusive bandwidth lock (see the tmpfiles rule above). Bind-
          # mount the host-shared dir into every container so a bandwidth-heavy test
          # (hitl_client.ap_lock) or a provision join window (hitl_improv._ap_lock)
          # holds an flock across it — a host-wide airtime mutex, since the bind mount
          # shares the inode. Only the airtime-critical phase is held; every other step
          # stays concurrent. Always-on; --mount skips it if the dir is absent, so a rig
          # not yet redeployed simply runs unserialized (best-effort), as before.
          "--mount /run/hitl-ap-lock:/run/hitl/ap-lock"
          # Per-rig DUT settings hitl-flash applies after a flash (dutTxAttenDb, dutBoards above).
          # --mount skips it if the dir is absent: a rig with none set has no dir.
          "--mount /run/hitl-dut:/run/hitl/dut"
        ]
        # Flash/USB-serial serialization lock, mounted ONLY on a serialize-flash rig
        # (SBC_SERIALIZE_FLASH=1, e.g. the Pi 3 whose single USB bus can't run two
        # DUTs' flash/monitor at once). Its presence in the container arms
        # hitl_client.ssh_serialized; absent (Pi 5), those ops run concurrently.
        ++ lib.optional serializeFlash
          "--mount /run/hitl-flash:/run/hitl/flash-lock");
      # libsigrok uploads fx2lafw firmware to the bare FX2 from here. Set on every
      # rig (harmless when no FX2 is attached; the analyzer broker self-gates).
      Environment = [ "SIGROK_FIRMWARE_DIR=${sigrok.firmwareDir}" ];
      StateDirectory = "hitl";
      # Stop/restart signals only the daemon: reservation containers (and, for ones
      # started before --systemd-run, their conmons still in this cgroup) live on
      # and the restarted daemon re-adopts them.
      KillMode = "process";
      Restart = "on-failure";
      RestartSec = 3;
      # Runs as root: manages Podman + USB devices. Tighten once the exact
      # device/cap grants are known.
    };
  };

  # Reach the daemon API + the published container sshd over the tailnet. Trust the
  # provisioning-AP interface too, so the DUT gets DHCP and the container can reach
  # it (DHCP/DNS from NM's shared-mode dnsmasq + the ws tunnel to the DUT).
  networking.firewall.trustedInterfaces = [ "tailscale0" apIface ];
  # MVP/testing: also reach them over the LAN (mDNS). Tighten to tailscale-only
  # for production by dropping these. One published sshd port per DUT.
  networking.firewall.allowedTCPPorts = [ apiPort ] ++ dutPorts;
}
