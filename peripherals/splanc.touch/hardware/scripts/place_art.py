"""Silkscreen art for splanc-touch. Run: "$(ato --python-path)" scripts/place_art.py
- Splanc logo (art/src/splanc_icon.svg) on the component side (front silk).
- Finger-pressing-a-button pictogram on the electrode side (back silk).
Re-running replaces what it placed before (ids in art/art.ids.json).
`--dry` only writes art/art_preview.json."""
import json, sys
from pathlib import Path
import svgelements as se
from shapely import affinity
from shapely.geometry import Point, Polygon, box
from shapely.ops import unary_union
from fileformats.bindings.python import PCBBossClient
ROOT = Path(__file__).parent.parent; IDS = ROOT / "art" / "art.ids.json"
LOGO_H, LOGO_C = 3.2, (-8.6, 5.3)     # logo height and centre, mm
W = 0.4                                # pictogram line width, mm

def logo():
    g = None
    for e in se.SVG.parse(ROOT / "art/src/splanc_icon.svg").elements():
        if not isinstance(e, se.Shape): continue
        for sp in se.Path(e).as_subpaths():
            sp = se.Path(sp); n = max(24, int(sp.length(error=1e-3) / 0.15))
            pts = [(sp.point(i / n).x, -sp.point(i / n).y) for i in range(n)]
            if len(pts) >= 3:
                r = Polygon(pts).buffer(0); g = r if g is None else g.symmetric_difference(r)
    x0, y0, x1, y1 = g.bounds; k = LOGO_H / (y1 - y0)
    g = affinity.scale(affinity.translate(g, -(x0 + x1) / 2, -(y0 + y1) / 2), k, k, origin=(0, 0))
    return affinity.translate(g, *LOGO_C)

def pictogram():
    """Cartoon glove hand (the old link-cursor pose): index finger up, three
    curled fingers, thumb out to the side, a cuff at the wrist."""
    from shapely.geometry import LineString
    cap = lambda a, b, r: LineString([a, b]).buffer(r, 24)
    K = 0.8                                             # overall scale
    W = 0.4 / K                                         # so lines end up 0.4 mm
    c = Point(0, 1.4)                                   # fingertip centre = ring centre
    ring = lambda r: c.buffer(r + W / 2, 64).difference(c.buffer(r - W / 2, 64))
    tops = [(2.35, -2.3), (4.5, -2.7), (6.5, -3.4)]     # curled fingers
    hand = unary_union([cap((0, -5), (0, 1.4), 1.2)] + [cap((x, -6), (x, y), 1.1) for x, y in tops]
                       + [box(-1.2, -8.8, 6.7, -4.5).buffer(0.9, 16),
                          cap((-1.2, -7.0), (-3.5, -4.2), 1.0)])
    # wrist and cuff follow one arc, so the hand reads as rounded, not flat
    arc = Point(2.85, 4)
    hand = hand.intersection(unary_union([arc.buffer(13.4, 128), box(-8, -7, 9, 5)])).buffer(-0.6, 16).buffer(0.6, 16)
    hand = hand.buffer(0.3, 16).buffer(-0.3, 16)        # soften the inside corners
    # one smooth web between thumb and index (no palm corner poking through)
    hand = unary_union([hand, hand.intersection(box(-6, -8, 0, 0)).buffer(1.0, 24).buffer(-1.0, 24)])
    cuff = arc.buffer(15.8, 128).difference(arc.buffer(13.9, 128)).intersection(box(-1.6, -13, 7.3, -8))
    cuff = cuff.buffer(-0.4, 16).buffer(0.4, 16)
    lines = unary_union([cap((x, -5.6), (x, y), W / 2) for x, y in ((1.2, -3.6), (3.42, -3.9), (5.5, -4.4))])
    solid = unary_union([hand, cuff])
    art = unary_union([hand.difference(hand.buffer(-W)), cuff.difference(cuff.buffer(-W)), lines])
    waves = unary_union([ring(3.6), ring(5.4), ring(7.2)]).difference(solid.buffer(0.5))
    # fingertip and rings centred on the board (the electrode) centre
    g = affinity.scale(affinity.translate(unary_union([art, waves]), 0, -1.4), K, K, origin=(0, 0))
    return affinity.rotate(g, 18, origin=(0, 0))        # tilt about the fingertip, degrees

def edits(g, layer):
    out = []
    for p in getattr(g.simplify(0.004), "geoms", [g]):
        if isinstance(p, Polygon) and p.area > 0.004:
            out.append({"op": "add", "layer": layer, "shape": {"type": "polygon", "fill": True,
                "points": [{"x": round(a, 4), "y": round(b, 4)} for a, b in p.exterior.coords[:-1]],
                "holes": [[{"x": round(a, 4), "y": round(b, 4)} for a, b in i.coords[:-1]] for i in p.interiors]}})
    return out

E_ = edits(logo(), "front_silkscreen") + edits(pictogram(), "back_silkscreen")
(ROOT / "art/art_preview.json").write_text(json.dumps(E_))
if "--dry" in sys.argv: print(len(E_)); sys.exit()
with PCBBossClient.from_workspace(project=str(ROOT), target="default") as c:
    if IDS.exists():
        try: c.operation("artwork", edits=[{"op": "delete", "ids": json.loads(IDS.read_text())}])
        except Exception as ex: print("old artwork not removed:", str(ex)[:120])
    r = c.operation("artwork", edits=E_); found = []
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("created_ids", "ids") and isinstance(v, list): found.extend(v)
                elif k == "id" and isinstance(v, str): found.append(v)
                else: walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(r); IDS.write_text(json.dumps(found)); print(len(E_), "shapes", len(found), "ids")
    ch = c.inspect("check", refresh=True)["checks"]; print(ch["errors"], ch["warnings"], [(x["title"], x["message"][:120]) for x in ch["results"]])
