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
      # Stage 1 brings up and leases whatever is in /sys/class/net right after
      # `udevadm settle`, but on the 3B+ the LAN7515 (lan78xx, built into this
      # kernel) sits behind the dwc_otg USB hub and appears seconds later: stage 1
      # found no interface, never ran udhcpc, and every wget below failed (12-27,
      # the first real netboot). So wait for the NIC, its link and a lease here.
      # Whatever happens below (a stalled download, a hung write), the recovery always
      # ends in a reboot: the ROM then netboots again, or the card boots if it was written.
      ( sleep 1800; echo "splanc recovery: 30 min limit reached; rebooting"; sync; echo b >/proc/sysrq-trigger ) &
      echo "splanc recovery: waiting for the wired interface"
      iface=""
      for _ in $(seq 90); do
        for i in /sys/class/net/*; do
          n="''${i##*/}"
          case "$n" in lo|wl*|*\*) ;; *) iface="$n" ;; esac
        done
        [ -n "$iface" ] && break
        sleep 1
      done
      if [ -z "$iface" ]; then
        echo "splanc recovery: no wired interface after 90 s"
      else
        echo "splanc recovery: interface $iface; waiting for link"
        ip link set dev "$iface" up
        for _ in $(seq 30); do
          [ "$(cat /sys/class/net/$iface/carrier 2>/dev/null)" = 1 ] && break
          sleep 1
        done
        echo "splanc recovery: $iface carrier=$(cat /sys/class/net/$iface/carrier 2>/dev/null)"
        if ! ip -4 addr show dev "$iface" | grep -q inet; then
          # udhcpc's lease script: address and default route, nothing else.
          {
            echo "#!$(command -v sh)"
            echo 'case "$1" in bound|renew)'
            echo '  ip -4 addr flush dev "$interface"'
            echo '  ip -4 addr add "$ip/''${mask:-24}" dev "$interface"'
            echo '  [ -n "$router" ] && ip -4 route replace default via "''${router%% *}" dev "$interface"'
            echo '  ;; esac'
            echo 'exit 0'
          } >/tmp/recovery-udhcpc.sh
          chmod +x /tmp/recovery-udhcpc.sh
          echo "splanc recovery: DHCP on $iface"
          udhcpc --quit --now -i "$iface" --script /tmp/recovery-udhcpc.sh -t 20 -T 3 \
            || echo "splanc recovery: no DHCP lease on $iface"
        fi
        echo "splanc recovery: $(ip -4 -o addr show dev "$iface")"
      fi
      card=/dev/mmcblk0
      for _ in $(seq 30); do [ -b $card ] && break; sleep 1; done
      echo "splanc recovery: writing $recovery_url to $card"
      for attempt in 1 2 3 4 5; do
        want="$(wget -q -T 30 -O - "$recovery_url.sha256" | cut -d' ' -f1)"
        if [ -n "$want" ]; then
          rm -f /tmp/recovery.fifo /tmp/recovery.sum
          mkfifo /tmp/recovery.fifo
          sha256sum </tmp/recovery.fifo >/tmp/recovery.sum &
          sumpid=$!
          wget -q -T 60 -O - "$recovery_url" | tee /tmp/recovery.fifo | zstd -dc | dd of=$card bs=4M conv=fsync
          # Only the checksum job: a bare `wait` also waits for stage 1's own
          # background log tee, which never exits (hung here after the write, 12-27).
          wait "$sumpid"
          echo "splanc recovery: write finished"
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
