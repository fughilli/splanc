"""Chevron (arrow) solder jumper, two pads, one shared mask opening, no paste.
Pad 1 is the arrow, pad 2 the notched pad; 0.2 mm gap measured across the
slanted edges. Overall copper 1.8 x 1.0 mm. Run with atopile's Python."""
import shutil
from pathlib import Path
from fileformats.bindings.python.factories_gen import Point, ShapesBoss, Style
from fileformats.bindings.python.pcb_boss import FootprintLayerShape, FootprintPadSpec, PCBBoss
from fileformats.bindings.python.sch_boss import SCHBoss
S = lambda: Style(fill=Style.FillStyle(type="solid"))
poly = lambda pts: ShapesBoss.PolygonFactory(points=[Point(x_mm=x, y_mm=y) for x, y in pts], style=S())
P1 = [(-0.9, -0.5), (-0.35, -0.5), (0.15, 0), (-0.35, 0.5), (-0.9, 0.5)]
P2 = [(-0.07, -0.5), (0.9, -0.5), (0.9, 0.5), (-0.07, 0.5), (0.43, 0)]
MASK = [(-1.0, -0.6), (1.0, -0.6), (1.0, 0.6), (-1.0, 0.6)]
pads = [
    FootprintPadSpec(number="1", operations=(FootprintLayerShape(layer="front_conductor", shape=poly(P1)),
                                             FootprintLayerShape(layer="front_mask", shape=poly(MASK)))),
    FootprintPadSpec(number="2", operations=(FootprintLayerShape(layer="front_conductor", shape=poly(P2)),)),
]
out = Path("part"); shutil.rmtree(out, ignore_errors=True); out.mkdir()
with PCBBoss.open_empty() as b:
    b.insert_footprint(pads=pads)
    b.write_hl_dir(out / "solder_jumper.pcb.hl")
with SCHBoss.open_empty() as s:
    s.write_hl_dir(out / "solder_jumper.sch.hl")
