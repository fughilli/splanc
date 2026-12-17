{
  # Splanc bridge — a ready-to-flash Raspberry Pi SD image
  # (pi/bridge/README.md, "The SD image"; users: docs/pi-bridge.md).
  #
  # A NixOS appliance that boots straight into `splanc-agent bridge` (the cloud
  # agent's LAN bridge) with its pairing code on HDMI and on a Waveshare 1.3" OLED
  # HAT. Nobody logs in: WiFi, the device name and the Wi-Fi country come from
  # files the Splanc Bridge Flasher (pi/bridge/flasher) writes onto the card's
  # FAT boot partition, and the agent bundle updates itself.
  #
  #   nix build ./pi/bridge/image#image-pi5     # -> result/sd-image/*.img
  #   nix build ./pi/bridge/image#image-pi4     # (also: image-pi3, image-zero2w)
  #   nix build ./pi/bridge/image#checks.aarch64-linux.vm   # QEMU smoke test
  #
  # Released by .github/workflows/pi-bridge-image.yml on `pi-bridge-v*` tags.
  #
  # Pins: sbc-deploy at the same commit as //MODULE.bazel's git_override, which
  # pins nixpkgs (nixos-25.05) + nvmd/nixos-raspberrypi exactly as
  # pi/provisioning/nix and td-deploy do — so kernels/firmware built for those
  # images (and pushed to the fugstudio Cachix) are reused here. This flake does
  # NOT use mkSbcSystem: that wires in sbc-deploy's live-deploy SSH key
  # (asserted non-empty) and tailscale, and this appliance has neither. It takes
  # the board modules + sbc-base (mDNS, NetworkManager, lean firmware) and
  # assembles the system itself.
  description = "Splanc bridge — Raspberry Pi SD image (splanc-agent bridge + HDMI/OLED screens)";

  inputs.sbc-deploy.url = "github:fughilli/sbc-deploy/23c03bdcefa0cd4b90ea1ec611456984d91a389a?dir=nix";

  nixConfig = {
    extra-substituters = [
      "https://fugstudio.cachix.org"
      "https://nixos-raspberrypi.cachix.org"
    ];
    extra-trusted-public-keys = [
      "fugstudio.cachix.org-1:aMsAK2MbgNI3DjPERtXcAP0SBu65/8PkzAXHRr/68pc="
      "nixos-raspberrypi.cachix.org-1:4iMO9LXa8BqhU+Rpg6LQKiGa2lsNh/j2oiYLNOQ5sPI="
    ];
  };

  outputs = { self, sbc-deploy, ... }:
    let
      inherit (sbc-deploy.inputs) nixpkgs nixos-raspberrypi;
      lib = nixpkgs.lib;
      system = "aarch64-linux";
      pkgs = nixpkgs.legacyPackages.${system};

      # Board key (asset name: splanc-bridge-<key>-<ver>.img.zst) -> nixos-raspberrypi board.
      boards = {
        pi5 = "raspberry-pi-5";
        pi4 = "raspberry-pi-4";
        pi3 = "raspberry-pi-3";
        zero2w = "raspberry-pi-02";
      };

      rev = self.shortRev or self.dirtyShortRev or "unknown";

      bridgeModules = [
        ./nix/boot-watchdog.nix
        ./nix/bridge.nix
        ./nix/flash-config.nix
        ./nix/improv.nix
        ./nix/lean.nix
        ./nix/mesh.nix
        ./nix/splash.nix
        ./nix/system-update.nix
        { splancBridge.imageRev = rev; }
      ];

      mkBridge = key: board:
        nixos-raspberrypi.lib.nixosSystem {
          specialArgs = { inherit nixos-raspberrypi; };
          modules = [
            nixos-raspberrypi.nixosModules.${board}.base
            nixos-raspberrypi.nixosModules.sd-image
            sbc-deploy.nixosModules.sbc-base
            sbc-deploy.nixosModules.spi
            ./nix/rpi.nix
            ./nix/system-update-rpi.nix
            # The Pi kernel's brcmfmac with Splanc's patch series (only the driver is
            # rebuilt): the mesh action-frame patches the players carry, and 0007,
            # the fix for the boot-time FORTIFY warning in brcmf_fweh_activate_events.
            # Pi-only: the QEMU checks run a stock kernel the series isn't for.
            ../../provisioning/nix/brcmfmac-actframe.nix
            { splancBridge.board = key; }
          ] ++ bridgeModules;
        };

      systems = lib.mapAttrs mkBridge boards;
      # The HITL bridge DUT (nix/hitl.nix, docs/design/hitl-bridge-unit.md): the pi3
      # system plus one module. Never released to users.
      hitlSystems = {
        pi3-hitl = systems.pi3.extendModules {
          modules = [ ./nix/hitl.nix { splancBridge.hitl.enable = true; } ];
        };
      } // lib.genAttrs' [ "bridge-unit" "kernel-panic" "ssh-unreachable" ] (b:
        lib.nameValuePair "pi3-hitl-bad-${b}" (systems.pi3.extendModules {
          modules = [ ./nix/hitl.nix { splancBridge.hitl = { enable = true; breakage = b; }; } ];
        }));
      bridgePkgs = pkgs.callPackage ./nix/packages.nix { };

      # The HITL bridge DUT's recovery netboot (nix/hitl-recovery.nix): the TFTP root
      # hitl-rig-1 serves to the bridge's MAC when its card no longer boots
      # (pi/hitl/nix/hitl-bridge-netboot.nix fills in @URL@).
      hitlRecoveryPi3 =
        let
          rc = (systems.pi3.extendModules { modules = [ ./nix/hitl-recovery.nix ]; }).config;
          fw = "${rc.boot.loader.raspberry-pi.firmwarePackage}/share/raspberrypi/boot";
        in
        pkgs.runCommand "splanc-bridge-hitl-recovery-pi3" { } ''
          mkdir $out
          cp ${fw}/bootcode.bin ${fw}/start.elf ${fw}/fixup.dat ${fw}/bcm2710-rpi-3-b-plus.dtb $out/
          cp ${rc.system.build.kernel}/${rc.system.boot.loader.kernelFile} $out/Image
          cp ${rc.system.build.initialRamdisk}/${rc.system.boot.loader.initrdFile} $out/initrd
          cat >$out/config.txt <<EOF
          arm_64bit=1
          kernel=Image
          initramfs initrd followkernel
          device_tree=bcm2710-rpi-3-b-plus.dtb
          enable_uart=1
          disable_splash=1
          EOF
          # panic + boot.panic_on_fail: a stage-1 failure reboots (and netboots again)
          # instead of waiting at a shell nobody can reach. splanc.wdt=0: the write
          # takes longer than the boot watchdog's deadline.
          echo "console=serial0,115200 console=tty1 panic=10 boot.panic_on_fail splanc.wdt=0 splanc.recovery_url=@URL@" >$out/cmdline.txt.in
        '';
    in
    {
      nixosConfigurations = lib.mapAttrs' (k: v: lib.nameValuePair "splanc-bridge-${k}" v) (systems // hitlSystems);

      packages.${system} =
        lib.mapAttrs' (k: v: lib.nameValuePair "image-${k}" v.config.system.build.sdImage) (systems // hitlSystems)
        // lib.mapAttrs' (k: v: lib.nameValuePair "toplevel-${k}" v.config.system.build.toplevel) (systems // hitlSystems)
        // {
          inherit (bridgePkgs) agentBundle pyEnv splancPy splash lgpio luma-core luma-oled;
          hitl-recovery-pi3 = hitlRecoveryPi3;
          default = systems.pi5.config.system.build.sdImage;
        };

      # A generic-aarch64 QEMU VM with the same appliance modules (no Pi kernel or
      # firmware): boots, applies a flash-time boot config, runs the bridge against
      # a stub bundle, and self-updates from a local latest.json. See nix/vm-test.nix.
      checks.${system} = {
        vm = import ./nix/vm-test.nix { inherit pkgs bridgeModules; };
        # Full-system OTA: signed delta update A -> B, a rejected unsigned /
        # wrong-key release, and a B that fails its health check rolling back.
        vm-ota = import ./nix/vm-test-ota.nix { inherit pkgs bridgeModules; };
        # The stage-1 watchdog: handed over to systemd, and a stalled stage 1 resets.
        vm-wdt = import ./nix/vm-test-wdt.nix { inherit pkgs; };
        # The boot splash binary, checked against luma.oled's SH1106 bytes.
        splash = bridgePkgs.splash;
        # A U-Boot card's first kernel-loader release installs as a one-shot
        # trial (nix/system-update-rpi.nix), then its commit makes it the default.
        migrate-pi3 = import ./nix/migrate-test.nix { inherit pkgs; system = systems.pi3; };
      };
    };
}
