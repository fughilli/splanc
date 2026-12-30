"""Front silkscreen legend for splanc-touch: name, address-jumper encoding,
pull-up jumper note. Text is outlined with matplotlib (DejaVu Sans Bold) by
system python3 (`python3 scripts/place_silk.py --outline`), then placed with
atopile's python (`"$(ato --python-path)" scripts/place_silk.py`).
Re-running replaces the artwork it placed before (ids in art/silk.ids.json).
"""
import json, sys
from pathlib import Path
ROOT = Path(__file__).parent.parent
J = ROOT / "art" / "silk_text.json"; IDS = ROOT / "art" / "silk.ids.json"
# string, cap height mm, lower-left x, y
LABELS = [
    ("splanc.touch", 1.2, -10.5, -6.9),
    ("ADDR 0x30..0x3F", 0.8, -10.5, -8.5),
    ("X: SOLDER BRIDGE = 1", 0.8, -10.5, -9.8),
    ("PU: CUT BRIDGE = PULL-UPS OFF", 0.8, -10.5, -11.1),
    ("UPDI 3V3 GND >", 0.55, -10.3, 9.5),
    # address hint: each X sits over its jumper (A3..A0)
    ("I2C ADDR = 0b011", 0.7, ("r", -0.35), 7.65),
    ("X", 0.7, ("c", 0.6), 7.65),
    ("X", 0.7, ("c", 2.15), 7.65),
    ("X", 0.7, ("c", 3.7), 7.65),
    ("X", 0.7, ("c", 5.25), 7.65),
    ("PU", 0.6, -3.2, 1.1),
]
if "--outline" in sys.argv:
    from matplotlib.font_manager import FontProperties
    from matplotlib.textpath import TextPath
    prop = FontProperties(family="DejaVu Sans", weight="bold")
    cap = TextPath((0, 0), "H", size=10, prop=prop).get_extents().height
    out = {}
    for s, *_ in LABELS:
        tp = TextPath((0, 0), s, size=10, prop=prop); e = tp.get_extents(); k = 1 / cap
        out[s] = {"w": e.width * k, "h": e.height * k,
                  "contours": [[[(x - e.x0) * k, (y - e.y0) * k] for x, y in p[:-1]] for p in tp.to_polygons()]}
    J.write_text(json.dumps(out)); print({s: round(v["w"], 2) for s, v in out.items()}); sys.exit()
from shapely import affinity
from shapely.geometry import Polygon
from fileformats.bindings.python import PCBBossClient
TEXT = json.loads(J.read_text()); edits = []
for s, cap, x, y in LABELS:
    if isinstance(x, tuple): x = x[1] - TEXT[s]["w"] * cap * (1 if x[0] == "r" else 0.5)
    shape = None
    for c in TEXT[s]["contours"]:
        if len(c) >= 3:
            r = Polygon(c).buffer(0); shape = r if shape is None else shape.symmetric_difference(r)
    g = affinity.translate(affinity.scale(shape, cap, cap, origin=(0, 0)), x, y).simplify(0.004)
    for p in getattr(g, "geoms", [g]):
        if isinstance(p, Polygon) and p.area > 0.004:
            edits.append({"op": "add", "layer": "front_silkscreen", "shape": {"type": "polygon", "fill": True,
                "points": [{"x": round(a, 4), "y": round(b, 4)} for a, b in p.exterior.coords[:-1]],
                "holes": [[{"x": round(a, 4), "y": round(b, 4)} for a, b in i.coords[:-1]] for i in p.interiors]}})
with PCBBossClient.from_workspace(project=str(ROOT), target="default") as c:
    if IDS.exists():
        try: c.operation("artwork", edits=[{"op": "delete", "ids": json.loads(IDS.read_text())}])
        except Exception as ex: print("old artwork not removed:", str(ex)[:120])
    r = c.operation("artwork", edits=edits)
    found = []
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("created_ids", "ids") and isinstance(v, list): found.extend(v)
                elif k == "id" and isinstance(v, str): found.append(v)
                else: walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(r)
    IDS.write_text(json.dumps(found)); print(len(edits), "shapes", len(found), "ids", "" if found else str(r)[:300])
