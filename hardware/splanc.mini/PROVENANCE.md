# splanc.mini hand-off bundle

Source: atopile project `splanc-mini-prod-20261118` on dev stack 38952
(`/workspace/home/.cache/atopile/projects/splanc-mini-prod-20261118`, container
`atopile-dev-kb-monopile_rf-toolkit-8057b679-workspace-1`), snapshot commit `7f468c1`
(2026-12-02 17:06 UTC). The fabrication outputs in `manufacturing/default/default.jlcpcb/`
were built at that snapshot; `default.gerber.zip` is byte-identical (sha256 `4a0c9880…`)
to the one still in the workspace. Assumed to be the revision that was ordered: confirm
against the order before relying on it.

This folder is meant to capture enough of the design to reproduce the board, plus the
bring-up notes that drive the firmware work. It is not where the board is edited: that
is the atopile project. Planned: atopile mounts the project from this repo (through the
GitHub connector), and the firmware's board parameters (pins, I2C addresses, shunts,
divider setpoints) are derived from the ato definition as the single source of truth.
Until then, `bringup/notes.md` and `firmware/player_app/mini_board.cpp` / `mini_power.h`
carry them by hand.

- `ato.yaml`, `src/`: the ato design (`main.ato:App`; MCU ESP32-C6-WROOM-1-N8). The
  project `README.md` describes the blocks, power tree, I2C map and placement.
- `local_parts/`: local parts (symbols, footprints, `.ato`), as built.
- `manufacturing/default/default.jlcpcb/`: what was ordered: gerbers + drills, ODB++,
  BOM, CPL, reports. These reproduce the board as is.
- `bringup/notes.md`: the firmware bring-up guide and bench results.
- `docs/`: test lands and the Qwiic eFuse notes, which the bring-up notes cite.

Left out (all still in the source project):
- The layout (`layouts/default/default.pcb.hl`, ~27 MB of JSON). Placement and routing
  exist only there and in the gerbers; `ato.yaml` still names `./layouts`, so an ato
  build here starts an unplaced layout.
- The layout and silkscreen scripts (`scripts/`, `art/`), the routing and placement
  studies (`docs/power-routing/`, `docs/routing-status.md`, `docs/trials/`, silk and
  area previews), and the reference images the part scripts read
  (`local_parts/*/sources/`; the parts are already built, so those scripts won't rerun).
- 3D models
  (`*.step`, `*.glb`), `models/`, `mechanical/`, `fit/`, `build/`, the render folders, and
vendor datasheet PDFs from `local_parts/`.

## Changes in the source project after this snapshot

- **2026-12-22 `2f853b5`, `src/mcu/mcu.ato` `SideButton` (rev-1 erratum, confirmed on
  hardware):** this snapshot (the ordered board) wires TL3340AF160QG pin 1 to the signal
  and pin 3 to GND. Pins 1 and 3 are the wide outer legs, joined by the frame; pin 2 is
  the switched leg (E-Switch drawing P021301 rev B). The footprint lands are right; the
  pin note was wrong, carried over from v1 (fughilli/splanc PR #167, so the v1 Mini
  likely has the same bug). With the buttons fitted, **EN, IO9, IO22 and IO23 sit at
  GND**. Bench, 2026-12-21/22: EN read 0 V at TP15, legs 1 and 3 shorted on continuity,
  and the ESP32 serial port enumerated once the buttons were removed.
  Rev-1 rework: leave the switches off. Reset = short TP15 (EN) to GND; download mode =
  hold TP16 (boot_n) low through reset, though native USB flashing can usually do this
  itself. To restore a button: lift leg 1, solder legs 3/4/5, wire leg 2 to pad 1.
  Firmware: IO22/IO23 read as pressed on any board that still has those switches fitted.
- R105 and C127 were asked to move off the RF module for the next spin; they may be
  unfitted on rev 1 (see the bring-up notes).
- 2026-12-16 onward: enclosure builds (`enclosure.ato`, `enclosure_unsealed.ato`),
  mechanical/video props and renders. No circuit change apart from the button fix.
