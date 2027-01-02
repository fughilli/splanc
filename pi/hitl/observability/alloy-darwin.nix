# nix-darwin module: Grafana Alloy on the Mac HITL host, pushing its reservation
# daemon's metrics to Grafana Cloud — the darwin counterpart of alloy.nix (which
# is a NixOS systemd unit). Imported by nix/hitl-darwin.nix.
#
# Same contract as the Linux rigs:
#   - fleet-identical creds in /var/lib/hitl/grafana.env (GRAFANA_CLOUD_PROM_URL /
#     _USER / _KEY), seeded out-of-band by `bazel run //pi/hitl:seed_grafana -- mac-mini`;
#   - the `rig` label comes from the hostname (HITL_RIG), not the env file;
#   - dormant until the creds exist (launchd has no ConditionPathExists, so the
#     wrapper idles and exits; KeepAlive + ThrottleInterval retry every 5 min, and
#     seed_grafana kickstarts it once the file lands).
#
# Needs grafana-alloy >= 1.22 on M4-generation Macs. nixos-25.05's 1.8.3 links
# go-m1cpu v0.1.6, whose package init segfaults on those CPUs (SIGSEGV in
# go-m1cpu._Cfunc_initialize, before any config is read). The daemon then
# crash-loops and the host never shows up in Grafana. hitl-rig-mac-2 overrides
# pkgs.grafana-alloy with a nixpkgs-unstable overlay (1.22.1, 2026-12-22). On a
# new Mac, check `launchctl list | grep hitl-alloy` and /var/log/hitl-alloy.err.log
# after the first switch.
{ config, pkgs, lib, ... }:

let
  # Alloy from a pinned nixos-unstable, not the host's nixpkgs: the 25.05 build
  # (1.8.3) SIGSEGVs at process init on Apple M6 (hitl-rig-mac-2, 2026-12-14) —
  # cgo crash in github.com/shoenig/go-m1cpu's init, so even `alloy --version`
  # dies. 1.22.0 runs there and validates alloy-darwin.alloy unchanged. Pinned by
  # sha256 (pure-eval safe); it is the exact rev mac-2 already built, so the switch
  # reuses that store path. Drop this once the hosts' nixpkgs carries Alloy >= 1.22.
  alloyPkgs = import (builtins.fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/a349d4b3ce421fa2a68b233bf13609665ebf0884.tar.gz";
    sha256 = "1xmp76sdbga06xqd9vallq5d8jscg8hsrqnfiyk6qpl2jz47a8qa";
  }) { system = pkgs.stdenv.hostPlatform.system; };
  alloy = alloyPkgs.grafana-alloy;
  envFile = "/var/lib/hitl/grafana.env";
  rig = config.networking.hostName or "mac-mini";
  run = pkgs.writeShellScript "hitl-alloy-darwin" ''
    set -eu
    if [ ! -f ${envFile} ]; then
      echo "hitl-alloy: ${envFile} not seeded yet; idling" >&2
      exit 0
    fi
    set -a
    . ${envFile}
    set +a
    export HITL_RIG=${lib.escapeShellArg rig}
    mkdir -p /var/lib/hitl-alloy
    exec ${alloy}/bin/alloy run ${./alloy-darwin.alloy} \
      --storage.path=/var/lib/hitl-alloy \
      --server.http.listen-addr=127.0.0.1:12345
  '';
in
{
  launchd.daemons.hitl-alloy = {
    serviceConfig = {
      # Wait for the /nix volume at boot: a store path as argv[0] fails to spawn before
      # it mounts and launchd never retries (see hitl-reserved in hitl-darwin.nix).
      ProgramArguments = [
        "/bin/sh"
        "-c"
        ''/bin/wait4path /nix/store && exec "$0"''
        "${run}"
      ];
      RunAtLoad = true;
      KeepAlive = true;
      ThrottleInterval = 300;
      UserName = "root"; # reads the root-only creds file, like the Linux unit's EnvironmentFile
      StandardOutPath = "/var/log/hitl-alloy.log";
      StandardErrorPath = "/var/log/hitl-alloy.err.log";
    };
  };
}
