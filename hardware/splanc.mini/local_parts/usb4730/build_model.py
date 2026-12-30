"""GCT USB4730 3D model, authored from GCT drawing USB4730 rev A3 (31/03/26), sheet 1/4.
Not the manufacturer's CAD: an envelope with the dimensioned features only.

Frame: footprint frame of build_assets.py (x across the mouth, y from the PCB
edge into the board minus ORIGIN_FROM_EDGE, z up from the board top surface).
Numbers are dimensions printed on sheet 1 unless marked CHOICE.

usage: build_model.py <out_dir> [ysign]
"""
import sys
from pathlib import Path
from build123d import (Align, Box, Color, Compound, Cylinder, Location, Pos, Rot,
                       SlotOverall, extrude, fillet, Axis, export_step, Plane)
from faebryk.libs.model_3d import bake_model

ORIGIN_FROM_EDGE = 3.5      # as build_assets.py
YS = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0

OVERALL_D = 8.35            # "8.35+/-0.3" side view, mouth face to rear
MOUTH_PROTRUDE = 1.47       # "1.47" top view, mouth collar ahead of the nylon shell
FRONT_AHEAD_OF_LEG = 3.10   # "3.10" side view, mouth face ahead of the front shell leg
LEG_FRONT_Y, LEG_PITCH = 1.50, 3.00   # PCB layout: PCB edge -> front slot row, row pitch
SHELL_W = 10.00             # "10.00" top view
COLLAR_W = 8.94             # "8.94" top view
HEIGHT = 4.66               # "4.66" side view, board top to shell top
OPEN_W, OPEN_H = 8.34, 2.56 # "8.34 +0.06/-0.02", "2.56+/-0.04" front view
TONGUE_W = 6.69             # "6.69 +0.045/-0.055" front view
LEG_BELOW = 0.80            # "0.80+/-0.10" side view, leg length below the seating plane
MOUTH_Z = 3.16 - LEG_BELOW  # "3.16+/-0.10" read as leg tip -> mouth centreline (ASSUMED datum)
LEG_SPAN, LEG_W, LEG_T = 9.79, 0.80, 0.20   # "9.79+/-0.20", "4x 0.80"; thickness CHOICE
PEG_SPAN, PEG_D, PEG_LEN = 6.50, 0.80, 0.60 # "6.50+/-0.10", "2x dia 0.80"; length CHOICE
PEG_FROM_FRONT_LEG = 2.90   # PCB layout "2.90"
PAD_FAR_FROM_PEG, PAD_LEN = 2.75, 1.55      # PCB layout
TAILS = [(-3.20, .60), (-2.40, .60), (-1.75, .30), (-1.25, .30), (-0.75, .30), (-0.25, .30),
         (0.25, .30), (0.75, .30), (1.25, .30), (1.75, .30), (2.40, .60), (3.20, .60)]
COLLAR_H = OPEN_H + 2 * 0.62  # CHOICE: collar wall 0.62 (not dimensioned); (8.94-8.34)/2 = 0.30 at the sides
TONGUE_T, CAVITY_D, TAIL_T = 0.70, 6.20, 0.15   # CHOICE (USB Type-C tongue 0.70; depth, tail thickness undimensioned)

front = LEG_FRONT_Y - FRONT_AHEAD_OF_LEG          # mouth face, from PCB edge (negative = overhang)
shell_front = front + MOUTH_PROTRUDE
rear = front + OVERALL_D
def Y(y_edge): return YS * (y_edge - ORIGIN_FROM_EDGE)
def ybox(w, y0, y1, z0, z1, x=0.0):
    return Pos(x, (Y(y0) + Y(y1)) / 2, (z0 + z1) / 2) * Box(w, abs(Y(y1) - Y(y0)), z1 - z0)
def ytube(w, h, y0, y1, z):   # obround profile in XZ, extruded along y
    prof = Plane.XZ * SlotOverall(w, h)
    solid = extrude(prof, abs(Y(y1) - Y(y0)))     # extrudes toward -y from the XZ plane
    return Pos(0, max(Y(y0), Y(y1)), z) * solid

shell = ybox(SHELL_W, shell_front, rear, 0.0, HEIGHT)
shell = fillet(shell.edges().filter_by(Axis.Y).group_by(Axis.Z)[-1], 1.2)   # CHOICE: top corner radius
collar = ytube(COLLAR_W, COLLAR_H, front, shell_front + 0.2, MOUTH_Z)
cavity = ytube(OPEN_W, OPEN_H, front - 0.01, front + CAVITY_D, MOUTH_Z)
tongue = ybox(TONGUE_W, front + 0.6, front + CAVITY_D, MOUTH_Z - TONGUE_T / 2, MOUTH_Z + TONGUE_T / 2)
steel = (collar - cavity)
nylon = shell - ytube(COLLAR_W - 0.02, COLLAR_H - 0.02, front, rear + 1, MOUTH_Z).intersect(
    ybox(SHELL_W, front, shell_front + 0.2, 0, HEIGHT)) - cavity
legs = []
for ly in (LEG_FRONT_Y, LEG_FRONT_Y + LEG_PITCH):
    for sx in (-1, 1):
        legs.append(ybox(LEG_T, ly - LEG_W / 2, ly + LEG_W / 2, -LEG_BELOW, 1.0, x=sx * LEG_SPAN / 2))
peg_y = LEG_FRONT_Y + PEG_FROM_FRONT_LEG
pegs = [Pos(sx * PEG_SPAN / 2, Y(peg_y), -PEG_LEN / 2) * Cylinder(PEG_D / 2, PEG_LEN) for sx in (-1, 1)]
tail_y1 = peg_y + PAD_FAR_FROM_PEG
tails = [ybox(w if w < .5 else .6, rear - 0.3, tail_y1, 0.0, TAIL_T, x=x) for x, w in TAILS]

def group(parts, color, label):
    c = Compound(children=[p if not isinstance(p, list) else p for p in parts], label=label)
    for p in c.children: p.color = color
    c.color = color
    return c
asm = Compound(label="USB4730", children=[
    group([nylon], Color(0.08, 0.08, 0.08), "insulator_shell"),
    group([steel] + legs, Color(0.75, 0.75, 0.78), "shell"),
    group([tongue] + pegs, Color(0.10, 0.10, 0.10), "insulator"),
    group(tails, Color(0.85, 0.70, 0.25), "contacts"),
])
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
raw = out / "usb4730_authored.step"
export_step(asm, str(raw))
bb = asm.bounding_box(); print("bbox", bb.min, bb.max)
print(bake_model(raw, step=out / "usb4730.3dmodel.step", glb=out / "usb4730.3dmodel.glb"))
