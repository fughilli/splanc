# The HITL bridge DUT (docs/design/hitl-bridge-unit.md): the field image plus this
# one module, only in the `-hitl` flake outputs (toplevel-pi3-hitl, image-pi3-hitl).
# Never in an image users get.
#
# What differs from the field image, and why:
#   * SSH always on, for the rig's deploy key (hitl/deploy_key.pub): tests and the
#     recovery path reach the bridge over its Ethernet. The field image runs sshd only
#     when the flasher left an authorized_keys file on the card.
#   * System updates also trust the checked-in TEST key (hitl/test-signing-key.pub)
#     and may come over http: a test serves a TEST-signed channel from the reservation
#     container through an SSH tunnel and installs it with the real updater, so every
#     deploy is a one-shot tryboot trial with the health check and automatic rollback.
#     (A plain `switch-to-configuration boot` would make the new system the default at
#     once, with no rollback. Never deploy a HITL bridge that way.)
#   * The health check also needs sshd up and the management LAN reachable
#     (splanc-hitl-reach: the LAN gateway answers a ping, sshd answers on the LAN
#     address): a system that boots and runs the bridge but can't be reached any
#     more is rolled back before it is committed, not after.
#   * Ethernet stays a normal (default-route) link: it is the management path and,
#     until a test gives the bridge the rig AP, its only one. A test that needs the
#     field's Wi-Fi egress sets the wired profile never-default for its run.
#   * No background update checks (they'd race the tests); tests drive the updaters.
#   * The bridge agent may only touch the players listed in
#     /var/lib/splanc-hitl/players (SPLANC_BRIDGE_PLAYERS, agent #918): the rig's AP is
#     shared with other reservations' C6s. A missing file allows none.
#
# No Tailscale: the rig auth key tags a node tag:splanc-hitl, and the HITL client
# takes every online node with that tag for a reservation rig (it would query :8087,
# find no daemon and fail CI). The bridge is reached over the rig LAN instead, from a
# reservation on the rig it's registered with.
{ config, lib, pkgs, ... }:
let
  cfg = config.splancBridge.hitl;
  bp = pkgs.callPackage ./packages.nix { };

  # splanc-hitl-ota <toplevel> [version]: install a system through the REAL updater
  # (trial boot, health check, commit or roll back), from a TEST-signed channel this
  # bridge builds for itself: fetch the closure (Cachix), copy it into a file:// cache,
  # sign it with the TEST key, flatten it with sysrelease, serve it on 127.0.0.1 and
  # run `splanc-system-update apply --channel`. Everything runs on the DUT.
  # With SPLANC_HITL_OTA_RATE (bytes/s) the updater has to download the system as a bridge
  # in the field does, at that speed: whatever no installed system uses is taken out of the store first.
  ota = pkgs.writeShellScriptBin "splanc-hitl-ota" ''
    set -euo pipefail
    export PATH=${lib.makeBinPath [ config.nix.package pkgs.coreutils bp.pyEnv ]}:/run/current-system/sw/bin
    top="''${1:?usage: splanc-hitl-ota <toplevel store path> [version]}"
    ver="''${2:-0.0.$(date +%s)}"
    key="''${SPLANC_HITL_OTA_KEY:-${../hitl/test-signing-key.sec}}"
    port="''${SPLANC_HITL_OTA_PORT:-8099}"
    work=/var/tmp/splanc-hitl-ota
    subs="https://cache.nixos.org https://fugstudio.cachix.org https://nixos-raspberrypi.cachix.org"
    keys="cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY= fugstudio.cachix.org-1:aMsAK2MbgNI3DjPERtXcAP0SBu65/8PkzAXHRr/68pc= nixos-raspberrypi.cachix.org-1:4iMO9LXa8BqhU+Rpg6LQKiGa2lsNh/j2oiYLNOQ5sPI="
    # The file cache is kept between runs: nix copy skips what it already holds, so
    # only the first install pays for compressing the whole closure (~5 min on a Pi 3).
    rm -rf "$work/site"; mkdir -p "$work/site"
    nix-store -r "$top" --option substituters "$subs" --option trusted-public-keys "$keys" >/dev/null
    nix --extra-experimental-features nix-command copy --to "file://$work/cache?compression=zstd" "$top"
    nix --extra-experimental-features nix-command store sign --store "file://$work/cache" --key-file "$key" --recursive "$top"
    export PYTHONPATH=${bp.splancPy}
    base="http://127.0.0.1:$port"
    board=${config.splancBridge.board}
    python3 -m splanc_image.sysrelease manifest --cache "$work/cache" --toplevel "$top" --board "$board" \
      --version "$ver" --nar-base-url "$base/rel" --require-key splanc-bridge-hitl-test-1 --out "$work/site/rel"
    python3 -m splanc_image.sysrelease pointer --manifest "$work/site/rel/bridge-system-$board-$ver.json" \
      --manifest-url "$base/rel/bridge-system-$board-$ver.json" --out "$work/site/hitl.json" --allow-http
    if [ -n "''${SPLANC_HITL_OTA_RATE:-}" ]; then
      nix-store --gc >/dev/null
      python3 ${slowServer} "$work/site" "$port" "$SPLANC_HITL_OTA_RATE" >/dev/null 2>&1 &
    else
      python3 -m http.server -b 127.0.0.1 -d "$work/site" "$port" >/dev/null 2>&1 &
    fi
    srv=$!
    trap 'kill $srv 2>/dev/null || true' EXIT
    sleep 1
    # apply = install even if an app is connected; it reboots into the trial on success.
    splanc-system-update apply --channel "$base/hitl.json"
  '';

  # http.server at a fixed speed: <directory> <port> <bytes/s>.
  slowServer = pkgs.writeText "slow-server.py" ''
    import functools, http.server, sys, time


    class Handler(http.server.SimpleHTTPRequestHandler):
        def copyfile(self, source, out):
            while chunk := source.read(1 << 16):
                out.write(chunk)
                time.sleep(len(chunk) / rate)


    rate = int(sys.argv[3])
    handler = functools.partial(Handler, directory=sys.argv[1])
    http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[2])), handler).serve_forever()
  '';

  reach = pkgs.writeShellScript "splanc-hitl-reach" ''
    set -u
    export PATH=${lib.makeBinPath [ pkgs.iproute2 pkgs.iputils pkgs.coreutils pkgs.gnugrep pkgs.gawk pkgs.bash ]}
    # One round: every reach host answers a ping, and sshd answers with its banner on
    # the address this machine uses towards the first one (its rig-LAN address).
    round() {
      for h in ${lib.escapeShellArgs cfg.reachHosts}; do
        ping -c1 -W2 "$h" >/dev/null 2>&1 || { echo "$h does not answer"; return 1; }
      done
      src="$(ip -4 route get ${lib.escapeShellArg (lib.head cfg.reachHosts)} | grep -o 'src [0-9.]*' | awk '{print $2}')"
      [ -n "$src" ] || { echo "no source address"; return 1; }
      banner="$(timeout 5 bash -c "exec 3<>/dev/tcp/$src/22 && head -c 4 <&3" 2>/dev/null || true)"
      [ "$banner" = "SSH-" ] || { echo "sshd does not answer on $src:22"; return 1; }
      return 0
    }
    # Three failed rounds in a row (~15 s) end the unit; systemd restarts it, so the
    # health check (up and stable for 30 s) can't pass while the bridge is unreachable.
    fails=0
    while true; do
      if why="$(round)"; then
        fails=0
      else
        fails=$((fails + 1))
        echo "unreachable ($fails/3): $why"
        [ "$fails" -lt 3 ] || exit 1
      fi
      sleep 5
    done
  '';
in
{
  options.splancBridge.hitl = {
    enable = lib.mkEnableOption "the HITL bridge DUT settings (docs/design/hitl-bridge-unit.md)";
    breakage = lib.mkOption {
      type = lib.types.enum [ "none" "bridge-unit" "kernel-panic" "ssh-unreachable" ];
      default = "none";
      description = ''
        Deliberately broken systems for the rollback checks (flake outputs
        toplevel-pi3-hitl-bad-*): the bridge service never starts; the kernel panics
        in stage 1; sshd moves off port 22 (up, but unreachable where tests look).
      '';
    };
    reachHosts = lib.mkOption {
      type = lib.types.nonEmptyListOf lib.types.str;
      default = [ "192.168.68.1" ]; # the rack LAN's gateway (hitl-rig-1's LAN)
      description = ''
        Hosts on the management LAN that must answer a ping for the health check. Keep
        this to infrastructure that doesn't reboot with the rigs: a rig redeploy during
        a trial would otherwise roll a good system back.
      '';
    };
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.enable {
      # SSH: always, for the rig deploy key and the bridge test key (D-967: CI's scheduled
      # runs; it opens this HITL bridge only, never a user image or another Pi).
      users.users.root.openssh.authorizedKeys.keyFiles = [
        ../hitl/deploy_key.pub
        ../hitl/bridge_test_key.pub
      ];
      systemd.services.sshd.unitConfig.ConditionPathExists = lib.mkForce [ ];

      # Updates: TEST-signed channels over http, driven by the tests; no timers.
      # (Setting the option replaces its default, so the release keys are listed again.)
      splancBridge.systemUpdate.publicKeys =
        lib.filter (l: l != "" && !(lib.hasPrefix "#" l))
          (map lib.trim (lib.splitString "\n" (builtins.readFile ../ota-public-keys.txt)))
        ++ [ (lib.trim (builtins.readFile ../hitl/test-signing-key.pub)) ];
      splancBridge.systemUpdate.allowHttp = true;
      systemd.timers.splanc-system-update.enable = lib.mkForce false;
      systemd.timers.splanc-agent-update.enable = lib.mkForce false;

      # Health: reachable, not only running.
      splancBridge.systemUpdate.healthUnits = [ "sshd.service" "splanc-hitl-reach.service" ];
      systemd.services.splanc-hitl-reach = {
        description = "HITL bridge: the rig LAN and sshd are reachable (system update health check)";
        wantedBy = [ "multi-user.target" ];
        after = [ "network-online.target" "sshd.service" ];
        wants = [ "network-online.target" ];
        unitConfig.StartLimitIntervalSec = 0;
        serviceConfig = {
          ExecStart = reach;
          Restart = "always";
          RestartSec = 5;
        };
      };

      environment.systemPackages = [ ota ];

      # Only the reservation's players (agent #918; ignored by bundles that predate it).
      systemd.services.splanc-bridge.environment.SPLANC_BRIDGE_PLAYERS = "@/var/lib/splanc-hitl/players";
      systemd.tmpfiles.rules = [ "d /var/lib/splanc-hitl 0755 root root -" ];
    })

    # The deliberately broken systems (rollback checks only).
    (lib.mkIf (cfg.breakage == "bridge-unit") {
      systemd.services.splanc-bridge.serviceConfig.ExecStartPre = lib.mkBefore [ "${pkgs.coreutils}/bin/false" ];
    })
    (lib.mkIf (cfg.breakage == "kernel-panic") {
      # Crash the kernel in stage 1 (panic=10 resets; tryboot falls back to the default).
      boot.initrd.preDeviceCommands = "echo c > /proc/sysrq-trigger";
    })
    (lib.mkIf (cfg.breakage == "ssh-unreachable") {
      services.openssh.ports = lib.mkForce [ 2222 ];
    })
  ];
}
