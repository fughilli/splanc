# The recovery netboot for the HITL bridge DUT (docs/design/hitl-bridge-unit.md §4.4;
# served by pi/hitl/nix/hitl-bridge-netboot.nix on hitl-rig-1). Only its kernel and
# initrd are used: the pi3 bridge system's own stage 1, plus a hook that runs once
# the network is up and before any root is mounted. When the kernel command line
# carries splanc.recovery_url=<url>, it streams <url> (a zstd-compressed SD image)
# onto the SD card, checks the download against <url>.sha256, and reboots; the card
# then boots by itself. It never gets as far as mounting a root.
{ lib, pkgs, ... }:
{
  # udhcpc in stage 1 (the LAN's own DHCP server; rig-1 only adds the PXE option).
  boot.initrd.network.enable = true;
  boot.initrd.network.udhcpc.enable = true;
  # The 3B+'s LAN7515 sits behind USB and takes a few seconds to link up: retry for
  # about a minute instead of udhcpc's default ~9 s.
  boot.initrd.network.udhcpc.extraArgs = [ "-t" "20" "-T" "3" ];
  boot.initrd.extraUtilsCommands = ''
    copy_bin_and_libs ${pkgs.zstd}/bin/zstd
  '';
  boot.initrd.postDeviceCommands = lib.mkAfter ''
    recovery_url=""
    for o in $(cat /proc/cmdline); do
      case "$o" in splanc.recovery_url=*) recovery_url="''${o#splanc.recovery_url=}" ;; esac
    done
    if [ -n "$recovery_url" ]; then
      card=/dev/mmcblk0
      for _ in $(seq 30); do [ -b $card ] && break; sleep 1; done
      echo "splanc recovery: writing $recovery_url to $card"
      for attempt in 1 2 3 4 5; do
        want="$(wget -q -O - "$recovery_url.sha256" | cut -d' ' -f1)"
        if [ -n "$want" ]; then
          rm -f /tmp/recovery.fifo /tmp/recovery.sum
          mkfifo /tmp/recovery.fifo
          sha256sum </tmp/recovery.fifo >/tmp/recovery.sum &
          wget -q -O - "$recovery_url" | tee /tmp/recovery.fifo | zstd -dc | dd of=$card bs=4M conv=fsync
          wait
          got="$(cut -d' ' -f1 /tmp/recovery.sum)"
          if [ "$got" = "$want" ]; then
            sync
            echo "splanc recovery: image written and checked; rebooting"
            sleep 2
            echo b >/proc/sysrq-trigger
          fi
          echo "splanc recovery: attempt $attempt: checksum $got, want $want"
        else
          echo "splanc recovery: attempt $attempt: no checksum at $recovery_url.sha256"
        fi
        sleep 10
      done
      echo "splanc recovery: giving up; rebooting (the ROM netboots again)"
      sleep 2
      echo b >/proc/sysrq-trigger
    fi
  '';
}
