# splanc.touch hand-off bundle

Source: atopile project `splanc-touch` on dev stack 38952
(`/workspace/home/.cache/atopile/projects/splanc-touch`), snapshot commit 8b5828a.
Design source (`src/`, `layouts/`) and the fabrication outputs (`manufacturing/default/default.jlcpcb/`)
all date from the same build on 2026-11-30 19:25 UTC, the revision that was ordered from JLCPCB.

- `ato.yaml`, `src/main.ato`: the ato design (MCU ATtiny1616-MNR, LCSC C507118).
- `parts/`: the local solder-jumper part.
- `layouts/default/default.pcb.hl`: the board layout.
- `manufacturing/default/default.jlcpcb/`: `default.gerber.zip` (gerbers and drills), `default.odbpp.zip`, BOM and CPL CSVs, fabrication and manufacturing reports (HTML).
- `docs/product_shots/`: board renders (touch_1..4) and the family shot.
- `plans/touch-sensor.html`: the design plan. It still says ATtiny814 in places; the board uses the ATtiny1616.
- `art/`: silkscreen art.
