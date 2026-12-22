"""BXCONN TYPE-C-24P-IPX8 envelope model, authored from drawing BX-CN-001-A
(sheet 1 of 1). Not manufacturer CAD. Frame and datums as build_assets.py."""
import sys
from pathlib import Path
from build123d import Box, Color, Compound, Pos, SlotOverall, extrude, export_step, Plane
from faebryk.libs.model_3d import bake_model
from build_assets import (L, LEG_FRONT, LEG_REAR, LEG_SPAN_X, LEG_LEN, A_X, B_X, A_END, B_END, TAIL_LEN, TAIL_W)

CH = 1.5                         # printed "CH=1.5"
SHELL_W, SHELL_H = 9.34, 3.13    # printed "9.34 +0.10/-0.12", "3.13+/-0.10"
RING_W, RING_H = 9.85, 4.06      # printed "9.85 +0.10/-0.05", "4.06 +0.10/-0.06"
RING_Y = (1.15, 2.30)            # printed "1.15+/-0.10"; rear scaled from the top view
MOUTH_W, MOUTH_H = 8.34, 2.56    # printed
BODY_FROM = 2.80                 # printed "2.80"
LEN = 8.64                       # printed "8.64+/-0.10"
LEG_BELOW, LEG_T = 0.5, 0.15     # printed "0.5+/-0.10", "4-0.15"

def ybox(w, y0, y1, z0, z1, x=0.0):
    return Pos(x, (L(y0) + L(y1)) / 2, (z0 + z1) / 2) * Box(w, abs(y1 - y0), z1 - z0)
def ytube(w, h, y0, y1):
    return Pos(0, L(y1), CH) * extrude(Plane.XZ * SlotOverall(w, h), abs(y1 - y0))
cavity = ytube(MOUTH_W - 0.6, MOUTH_H - 0.6, -0.01, 5.5)
snout = ytube(MOUTH_W, MOUTH_H, 0, BODY_FROM + 0.1) - cavity
ring = ytube(RING_W, RING_H, *RING_Y) - ytube(MOUTH_W - 0.02, MOUTH_H - 0.02, RING_Y[0] - 1, RING_Y[1] + 1)
body = ybox(SHELL_W, BODY_FROM, LEN, 0.0, CH + SHELL_H / 2) - cavity
tongue = ybox(6.69, 0.6, 5.5, CH - 0.35, CH + 0.35)   # printed "6.69"; 0.70 thick per USB Type-C
legs = [ybox(LEG_T, ly - ll / 2, ly + ll / 2, -LEG_BELOW, 1.0, x=sx * LEG_SPAN_X / 2)
        for ly, ll in zip((LEG_FRONT, LEG_REAR), LEG_LEN) for sx in (-1, 1)]
tails = [ybox(TAIL_W, end - TAIL_LEN, end, 0.0, 0.12, x=x) for xs, end in ((B_X, B_END), (A_X, A_END)) for x in xs.values()]
def group(parts, color, label):
    c = Compound(children=parts, label=label)
    for p in c.children: p.color = color
    c.color = color
    return c
asm = Compound(label="TYPE-C-24P-IPX8", children=[
    group([body, snout] + legs, Color(0.75, 0.75, 0.78), "shell"),
    group([ring], Color(0.05, 0.05, 0.05), "seal_ring"),
    group([tongue], Color(0.10, 0.10, 0.10), "insulator"),
    group(tails, Color(0.85, 0.70, 0.25), "contacts")])
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
raw = Path("sources/bxconn_authored.step"); export_step(asm, str(raw))
bb = asm.bounding_box(); print("bbox", bb.min, bb.max)
print(bake_model(raw, step=out / "bxconn_typec_24p_ipx8.3dmodel.step", glb=out / "bxconn_typec_24p_ipx8.3dmodel.glb"))
