# Raspberry Pi-only HITL rig config: options that exist only under
# nixos-raspberrypi (hardware.raspberry-pi.*). flake.nix imports this for the Pi
# family only; a Rockchip rig (stock nixpkgs) has no such options.
{ lib, ... }:
let
  isPi3 = builtins.getEnv "SBC_BOARD" == "raspberry-pi-3";
in
{
  # Pi 5 USB current limit. The rigs are powered by a Waveshare PoE HAT (F), which
  # does no USB-PD negotiation, so the Pi 5 firmware assumes a 3 A supply and caps
  # total USB current at 600 mA. Four ESP32-C6 DUTs + the RTL8851BU dongle + a
  # Saleae exceed that: ports trip over-current, DUTs brown out, HITL goes flaky.
  # usb_max_current_enable=1 lifts the cap to 1.6 A. ASSUMES the PoE+ supply can
  # really deliver more than 3 A to the Pi. Pi-5-only (a Pi 3 has no such knob);
  # config.txt is generated, so this must live here, not as a hand edit on the rig.
  hardware.raspberry-pi.config.all.options.usb_max_current_enable = lib.mkIf (!isPi3) {
    enable = true;
    value = true;
  };
}
