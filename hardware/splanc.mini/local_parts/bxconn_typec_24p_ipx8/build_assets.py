"""BXCONN TYPE-C-24P-IPX8 footprint. Pad and slot sizes follow the
"RECOMMENDED PCB LAYOUT (Tolerance=+/-0.05)" on page 2 of the datasheet; pad and
slot positions derived from the page-1 part drawing agree with it. Source: BXCONN drawing TYPE-C-24P-IPX8, article
BX-CN-001-A, sheet 1 of 1 (the only sheet). Crops of the views are in sources/.

Frame: top view, PCB edge at the bottom, x right, y from the PCB edge into the
board; origin 3.5 mm inside the edge (same as the USB4730 it replaces).
"Printed" = a dimension on the drawing. CHOICE / INFERRED are mine.
"""
import sys
from pathlib import Path
from fileformats.bindings.python.factories_gen import (
    ManufacturingBoss, Point, ProjectBoss, ShapesBoss, Style, Tilt)
from fileformats.bindings.python.pcb_boss import PCBBoss

ORIGIN_FROM_EDGE = 3.5
# Seal ring: printed 4.06 tall (front view) about a centreline printed CH=1.5
# above the board (section C-C), so it hangs 0.53 below the board top and must
# overhang the edge. Ring spans about 1.15 (printed) to 2.3 (scaled) behind
# the mouth face.
EDGE_FROM_FRONT = 2.60          # CHOICE: board edge 0.3 behind the ring
LEG_FRONT, LEG_REAR = 4.20, 7.40  # printed "4.2+/-0.10", "7.4+/-0.10" (side view), from mouth face
LEG_SPAN_X = 8.90               # printed "2-8.9" (front view)
LEG_LEN = (1.30, 1.10)          # printed "1.30+/-0.05", "1.10+/-0.05" (section C-C); thickness printed "4-0.15"
SLOT_W = 0.50                   # CHOICE: page 2 prints "4*0.45"; 0.50 is the JLC minimum plated slot
SLOT_EXTRA = 0.35               # page 2: slots "2-1.65" (front) and "2-1.45" (rear) long
SLOT_ANNULUS = 0.20             # page 2: slot copper "2-2.05" and "2-1.85" long
# Tail ends: printed "12-2.4+/-0.10" (B row) and "12-3.65+/-0.10" (A row), bottom view.
# INFERRED: their datum is the front leg centre (scaling the view puts the
# tail ends 6.6 and 7.9 from the mouth face, i.e. 4.2 + 2.4 and 4.2 + 3.65).
B_END, A_END = LEG_FRONT + 2.40, LEG_FRONT + 3.65
TAIL_LEN = 0.55                 # INFERRED by scaling the bottom view (not printed)
TAIL_W = 0.20                   # printed "24*0.2+/-0.02"
PAD_W = 0.25                    # page 2: "24*0.25"
PAD_TOE = 0.10                  # page 2: pads "26*0.75" long, rows 1.25 apart, 0.5 gap
TAB_W = 0.25                    # printed "2*0.25+/-0.02" (item 2 tabs, A row)
MASK = 0.0                      # CHOICE: 1:1 mask on the fine-pitch rows

# x, bottom view: printed "2.25" + "10*0.5" (A2..A11), "3.05" (A1/A12),
# "3" (B12/B1; B row scaled at 0.5 pitch with no pin at 0), "3.55" (item 2 tabs).
A_X = {"A1": -3.05, **{f"A{n}": -2.25 + 0.5 * (n - 2) for n in range(2, 12)}, "A12": 3.05}
B_X = {f"B{n}": 3.0 - 0.5 * (n - 1) + (0 if n <= 6 else -0.5) for n in range(1, 13)}
TABS = {"5": -3.55, "6": 3.55}
BODY_W, BODY_LEN, RING_W = 9.50, 8.64, 9.85   # printed "9.50 MAX", "8.64+/-0.10", "9.85"

MODEL_DIR = "assets/3d_models/bxconn_typec_24p_ipx8"
SOLID = lambda: Style(fill=Style.FillStyle(type="solid"))
def L(y_front): return y_front - EDGE_FROM_FRONT - ORIGIN_FROM_EDGE
def rect(cx, y0, y1, w):
    return ShapesBoss.Rectangle.RectangleFactoryFromCorners(
        left_top=Point(x_mm=cx - w / 2, y_mm=y0), right_bottom=Point(x_mm=cx + w / 2, y_mm=y1), style=SOLID())
def obround(cx, cy, w, h):
    return ShapesBoss.ObroundFactory(center=Point(x_mm=cx, y_mm=cy), width_mm=w, height_mm=h, style=SOLID())

def build(out: Path):
    with PCBBoss.open_empty() as b:
        b.begin_action()
        pat = lambda layer, shape: b.insert(ManufacturingBoss.PatternOperationFactory(layer=layer, shape=shape))
        pads = []
        def smd(name, x, end, w):
            y0, y1 = L(end - TAIL_LEN - PAD_TOE), L(end + PAD_TOE)
            ops = [pat(l, rect(x, y0, y1, w)) for l in ("front_conductor", "front_mask", "front_paste")]
            pads.append(ProjectBoss.FootprintFactory.Pad(number=name, name=name, operation_ids=ops, shape="rect"))
        for n, x in B_X.items(): smd(n, x, B_END, PAD_W)
        for n, x in A_X.items(): smd(n, x, A_END, PAD_W)
        for n, x in TABS.items(): smd(n, x, A_END, TAB_W + 0.05)
        n = 0
        for ly, ll in zip((LEG_FRONT, LEG_REAR), LEG_LEN):
            for sx in (-LEG_SPAN_X / 2, LEG_SPAN_X / 2):
                n += 1
                y, h = L(ly), ll + SLOT_EXTRA
                pw, ph = SLOT_W + 2 * SLOT_ANNULUS, h + 2 * SLOT_ANNULUS
                ops = [pat(l, obround(sx, y, pw, ph)) for l in ("front_conductor", "back_conductor")]
                ops += [pat(l, obround(sx, y, pw + 0.1, ph + 0.1)) for l in ("front_mask", "back_mask")]
                ops.append(pat("front_paste", obround(sx, y, pw, ph)))
                drill = b.insert(ManufacturingBoss.RoutingOperationFactory(layer="drill_plated", shape=obround(sx, y, SLOT_W, h)))
                pads.append(ProjectBoss.FootprintFactory.Pad(number=str(n), name=str(n), operation_ids=ops, shape="oval",
                                                             drill_operation_ids=[drill], hole_plated=True))
        geo = []
        for layer, grow in (("front_fabrication", 0.0), ("front_courtyard", 0.25)):
            geo.append(pat(layer, ShapesBoss.Rectangle.RectangleFactoryFromCorners(
                left_top=Point(x_mm=-RING_W / 2 - grow, y_mm=L(0) - grow),
                right_bottom=Point(x_mm=RING_W / 2 + grow, y_mm=L(BODY_LEN) + grow), style=Style())))
        pnp = b.insert(ManufacturingBoss.PickAndPlaceOperationFactory(side="top", layer="", anchor=Point(x_mm=0, y_mm=0), rotation=Tilt(z_deg=0)))
        b.insert(ProjectBoss.FootprintFactory(pads=pads, geometry_operation_ids=geo, pick_and_place_ids=[pnp],
            models_3d=[ProjectBoss.FootprintFactory.Model3D(asset_dir=MODEL_DIR, name="bxconn_typec_24p_ipx8.3dmodel.step")]))
        b.end_action()
        b.write_hl_dir(out)

if __name__ == "__main__":
    build(Path(sys.argv[1]))
