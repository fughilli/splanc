"""GCT USB4730 footprint, from GCT drawing USB4730 rev A3 (31/03/26), sheet 1/4,
"Recommended PCB Layout" (tolerance +/-0.05 mm, PCB thickness 1.20 +/-0.10 mm).

Drawing frame: top view, PCB edge at the bottom, x right, y into the board from
the PCB edge. Footprint frame: same x; origin 3.5 mm inside the PCB edge so the
part drops onto the pose of the USB4105 it replaces.

Every number below is a dimension printed on that view unless marked CHOICE.
"""
import sys
from pathlib import Path

from fileformats.bindings.python.factories_gen import (
    ManufacturingBoss, Point, ProjectBoss, ShapesBoss, Style, Tilt)
from fileformats.bindings.python.pcb_boss import PCBBoss

ORIGIN_FROM_EDGE = 3.5          # CHOICE: matches USB4105 origin (board edge x=0, origin x=3.5)
SLOT_FRONT_Y = 1.50             # "1.50": PCB edge -> front slot row centre
SLOT_ROW_PITCH = 3.00           # "3.00": front -> rear slot row
PEG_FROM_FRONT_SLOT = 2.90      # "2.90": front slot row -> peg hole centre
SLOT_SPAN_X = 9.79              # "9.79"
SLOT_HOLE = (0.50, 1.20)        # "4x 0.50", "4x 1.20" plated slot
SLOT_PAD = (1.10, 1.80)         # "4x 1.10", "4x 1.80" land
PEG_SPAN_X = 6.50               # "6.50"
PEG_DIA = 1.02                  # "dia 1.02" (NPTH for 2x dia 0.80 pegs)
PAD_FAR_FROM_PEG = 2.75         # "2.75": peg hole centre -> far end of the pad row
PAD_LEN = 1.55                  # "12x 1.55"
SIG_W, PWR_W = 0.30, 0.60       # "8x 0.30", "4x 0.60"
MASK = 0.05                     # CHOICE: mask expansion per side (not on the drawing)

# x centres: "6.40" outer span, "2x 0.80" GND->VBUS, "3.50" signal span, "0.50 Pitch";
# left-to-right order is the pin label row of the same view.
PADS = [("A1B12", -3.20, PWR_W), ("A4B9", -2.40, PWR_W), ("B8", -1.75, SIG_W),
        ("A5", -1.25, SIG_W), ("B7", -0.75, SIG_W), ("A6", -0.25, SIG_W),
        ("A7", 0.25, SIG_W), ("B6", 0.75, SIG_W), ("A8", 1.25, SIG_W),
        ("B5", 1.75, SIG_W), ("B4A9", 2.40, PWR_W), ("B1A12", 3.20, PWR_W)]
# Component outline (dashed, same view) is not dimensioned there; body from sheet 1
# views: 10.00 wide over the shell legs, front face 3.10 ahead of the front legs.
BODY_W, FRONT_AHEAD_OF_FRONT_LEG, BODY_DEPTH = 10.00, 3.10, 8.35

MODEL_DIR = "assets/3d_models/usb4730"   # STEP/GLB written by build_model.py (authored from the same drawing)
XSIGN = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
SOLID = lambda: Style(fill=Style.FillStyle(type="solid"))

def L(y_edge):  # drawing y (from PCB edge) -> footprint y
    return y_edge - ORIGIN_FROM_EDGE

def rect(cx, cy, w, h):
    return ShapesBoss.Rectangle.RectangleFactoryFromCorners(
        left_top=Point(x_mm=cx - w / 2, y_mm=cy - h / 2),
        right_bottom=Point(x_mm=cx + w / 2, y_mm=cy + h / 2), style=SOLID())

def obround(cx, cy, w, h):
    return ShapesBoss.ObroundFactory(center=Point(x_mm=cx, y_mm=cy), width_mm=w, height_mm=h, style=SOLID())

def build(out: Path, slot_mode: str):
    peg_y = L(SLOT_FRONT_Y + PEG_FROM_FRONT_SLOT)
    pad_cy = peg_y + PAD_FAR_FROM_PEG - PAD_LEN / 2
    with PCBBoss.open_empty() as b:
        b.begin_action()
        pat = lambda layer, shape: b.insert(ManufacturingBoss.PatternOperationFactory(layer=layer, shape=shape))
        pads = []
        for name, x, w in PADS:
            x *= XSIGN
            ops = [pat("front_conductor", rect(x, pad_cy, w, PAD_LEN)),
                   pat("front_mask", rect(x, pad_cy, w, PAD_LEN)),  # CHOICE: 1:1 mask on the 0.5 mm row keeps a 0.2 mm web (JLC min 0.13)
                   pat("front_paste", rect(x, pad_cy, w, PAD_LEN))]
            pads.append(ProjectBoss.FootprintFactory.Pad(number=name, name=name, operation_ids=ops, shape="rect"))
        n = 0
        for sy in (SLOT_FRONT_Y, SLOT_FRONT_Y + SLOT_ROW_PITCH):
            for sx in (-SLOT_SPAN_X / 2, SLOT_SPAN_X / 2):
                n += 1
                y = L(sy)
                ops = []
                for layer in ("front_conductor", "back_conductor", "inner_1_conductor", "inner_2_conductor"):
                    if layer.startswith("inner") and slot_mode != "inner":
                        continue
                    ops.append(pat(layer, obround(sx, y, *SLOT_PAD)))
                for layer in ("front_mask", "back_mask"):
                    ops.append(pat(layer, obround(sx, y, SLOT_PAD[0] + 2 * MASK, SLOT_PAD[1] + 2 * MASK)))
                ops.append(pat("front_paste", obround(sx, y, *SLOT_PAD)))
                drill = b.insert(ManufacturingBoss.RoutingOperationFactory(
                    layer="drill_plated", shape=obround(sx, y, *SLOT_HOLE)))
                pads.append(ProjectBoss.FootprintFactory.Pad(
                    number=str(n), name=str(n), operation_ids=ops, shape="oval",
                    drill_operation_ids=[drill], hole_plated=True))
        for sx in (-PEG_SPAN_X / 2, PEG_SPAN_X / 2):
            drill = b.insert(ManufacturingBoss.DrillOperationFactory(
                layers=["drill_nonplated"], diameter_mm=PEG_DIA, anchor=Point(x_mm=sx, y_mm=peg_y)))
            pads.append(ProjectBoss.FootprintFactory.Pad(number="", numbered=False, operation_ids=[],
                                                         drill_operation_ids=[drill], hole_plated=False))
        front = L(SLOT_FRONT_Y - FRONT_AHEAD_OF_FRONT_LEG)
        geo = []
        x0, x1, y0, y1 = -BODY_W / 2, BODY_W / 2, front, front + BODY_DEPTH
        for layer, grow in (("front_fabrication", 0.0), ("front_courtyard", 0.25)):
            geo.append(pat(layer, ShapesBoss.Rectangle.RectangleFactoryFromCorners(
                left_top=Point(x_mm=x0 - grow, y_mm=y0 - grow),
                right_bottom=Point(x_mm=x1 + grow, y_mm=y1 + grow), style=Style())))
        pnp = b.insert(ManufacturingBoss.PickAndPlaceOperationFactory(side="top", layer="", anchor=Point(x_mm=0, y_mm=0), rotation=Tilt(z_deg=0)))
        b.insert(ProjectBoss.FootprintFactory(pads=pads, geometry_operation_ids=geo, pick_and_place_ids=[pnp],
            models_3d=[ProjectBoss.FootprintFactory.Model3D(asset_dir=MODEL_DIR, name="usb4730.3dmodel.step")]))
        b.end_action()
        b.write_hl_dir(out)

if __name__ == "__main__":
    build(Path(sys.argv[1]), "outer")
