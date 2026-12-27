{
  # LED Mapper — Raspberry Pi provisioning, as an sbc-deploy consumer.
  #
  # This used to be a bespoke nixos-raspberrypi flake with hand-written modules
  # and shell wrappers. That tooling was extracted into the reusable sbc-deploy
  # framework (github.com/fughilli/sbc-deploy) and this now just consumes it:
  # `mkSbcProject` builds the base + full images and the deploy config, and
  # `services.sbcApps` (from sbc-deploy) models the two long-lived Pi processes.
  #
  # The application packages are still PLACEHOLDERS (see apps.nix) — M1/M2 are
  # Bazel-built polyglot apps (Python + the Rust solver) not yet packaged for
  # Nix; only the `package` needs swapping in once they are.
  #
  # Built via `//pi/provisioning:ledmapper.*`. The sbc-deploy version is pinned
  # by flake.lock here (Nix side) in parallel with the git_override in
  # //MODULE.bazel (Bazel side) — keep the two revs in sync. To co-develop
  # sbc-deploy locally: `--override-input sbc-deploy path:/abs/path/to/nix`.

  description = "LED Mapper — Raspberry Pi image + live-deploy (sbc-deploy consumer)";

  # sbc-deploy main @ 23c03bd, the same rev as //MODULE.bazel on main. This used to
  # track the long-merged `build-data` branch (990f071, sbc-deploy #12); both revs
  # evaluate the ledmapper system to the identical toplevel derivation.
  inputs.sbc-deploy.url = "github:fughilli/sbc-deploy/23c03bdcefa0cd4b90ea1ec611456984d91a389a?dir=nix";

  outputs = { self, sbc-deploy, ... }:
    let
      project = sbc-deploy.lib.mkSbcProject {
        hostName = "ledmapper";
        board = "raspberry-pi-5"; # or "raspberry-pi-4"
        # ota.nix: over-the-air updates (docs/design/max-ota.md).
        # mesh.nix: Wi-Fi power save off for the mesh (docs/design/mesh-pi-transport.md).
        # network.nix: reachable over Ethernet and Wi-Fi on the same LAN.
        # brcmfmac-actframe.nix: the patched brcmfmac (plain nl80211 mesh radio, mesh-pi-transport.md §2.1).
        appModules = [ ./apps.nix ./improv.nix ./fpga.nix ./ota.nix ./mesh.nix ./network.nix ./brcmfmac-actframe.nix ];
        # Baked into BOTH the base and full images: hardware SPI (SK9822/APA102)
        # for the driver. WiFi can be added here too (sbcDeploy.wifi.networks).
        systemModules = [ sbc-deploy.nixosModules.spi ];
      };
      system = project.nixosConfigurations.ledmapper;
      pkgs = sbc-deploy.inputs.nixpkgs.legacyPackages.aarch64-linux;
    in
    project // {
      checks.aarch64-linux.dual-homed = import ./vm-test-dual-homed.nix {
        inherit pkgs;
        # The settings the image really ships (the options apps.nix & co. feed).
        imageFirewall = {
          inherit (system.config.networking.firewall)
            enable checkReversePath allowPing allowedTCPPorts allowedUDPPorts;
        };
      };

      images = project.images // {
        # The OTA unit: the full system's toplevel, for tools/max_ota_release.py.
        # Built like an image (`ledmapper_pi3.image_sd -- --no-write --attr
        # images.maxOtaSystem`) so the same Bazel launcher seams (board, build_data,
        # deploy key) apply; `toplevel.img` is a text file naming the store path (the
        # launcher reports the first *.img it finds), and `system` keeps it rooted.
        maxOtaSystem = system.pkgs.runCommand "splanc-max-ota-system" { } ''
          mkdir -p "$out"
          ln -s ${system.config.system.build.toplevel} "$out/system"
          echo ${system.config.system.build.toplevel} > "$out/toplevel.img"
        '';
      };
    };
}
