"""Re-issue an imported footprint bundle through the PCBBoss factories.

Reads an existing ``.pcb.hl`` bundle, optionally (a) replaces the per-pad
solder-mask openings of a pad row with slices of one ganged window, (b) adds
1:1 paste apertures to pads that have none, (c) attaches a baked 3D model,
then re-creates the Footprint record (same id, same operations) with
``ProjectBoss.FootprintFactory`` and writes a new bundle.

Run with atopile's interpreter:  "$(ato --python-path)" local_parts/refit_footprint.py
"""
from __future__ import annotations

import base64
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from hl_records import load  # read-only record dump

from fileformats.bindings.python.factories_gen import (
    ManufacturingBoss, Point, ProjectBoss, ShapesBoss, Style,
)
from fileformats.bindings.python.pcb_boss import PCBBoss


def _raw(uid: str) -> bytes:
    return base64.urlsafe_b64decode(uid + "==")


def _rect(x0, y0, x1, y1):
    return ShapesBoss.Rectangle.RectangleFactoryFromCorners(
        left_top=Point(x_mm=min(x0, x1), y_mm=min(y0, y1)),
        right_bottom=Point(x_mm=max(x0, x1), y_mm=max(y0, y1)),
        style=Style(fill=Style.FillStyle(type="solid")),
    )


def refit(src: Path, out: Path, *, gang_mask: list[str] = (), gang_margin_mm=0.05,
          add_paste: list[str] = (), model: tuple[str, str] | None = None,
          keep_models=True, thermal_mask_mm: float | None = None,
          thermal_drill_mm: float | None = None,
          thermal_pads: list[str] = ()) -> None:
    rec = load(src)
    ref = lambda r: rec[r[1:]]
    lname = lambda op: ref(op["layer"])["name"]
    fp = next(o for o in rec.values() if o["__type__"].endswith("Assembly.Footprint"))

    def pad_ops(p):
        pat, drl = [], []
        for m in p.get("manufacturing_operations", []):
            (drl if ref(m)["__type__"].endswith("DrillOperation") else pat).append(m)
        return pat, drl

    # ganged window: union bbox of the row's copper + margin, sliced at midpoints
    slices = {}
    if gang_mask:
        boxes = {}
        for p in fp["pads"]:
            if p.get("pad_number") in gang_mask:
                cu = next(ref(ref(m)["shape"]) for m in pad_ops(p)[0] if lname(ref(m)) == "front_conductor")
                assert cu["__type__"].endswith("Rectangle") and cu["rotation_deg"] == 0
                cx, cy = cu["center"]["x_pm"] / 1e9, cu["center"]["y_pm"] / 1e9
                w, h = cu["width_pm"] / 1e9, cu["height_pm"] / 1e9
                boxes[p["pad_number"]] = (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
        assert set(boxes) == set(gang_mask), set(gang_mask) - set(boxes)
        order = sorted(boxes, key=lambda k: boxes[k][0])
        y0 = min(b[1] for b in boxes.values()) - gang_margin_mm
        y1 = max(b[3] for b in boxes.values()) + gang_margin_mm
        cuts = [boxes[order[0]][0] - gang_margin_mm]
        for a, b in zip(order, order[1:]):
            cuts.append((boxes[a][2] + boxes[b][0]) / 2)
        cuts.append(boxes[order[-1]][2] + gang_margin_mm)
        ov = 0.005  # slices overlap so the union is one window
        for i, k in enumerate(order):
            slices[k] = (cuts[i] - (ov if i else 0), y0, cuts[i + 1] + (ov if i < len(order) - 1 else 0), y1)

    if out.exists():
        raise FileExistsError(out)
    with PCBBoss.open_path(src) as boss:
        boss.begin_action()
        pads = []
        for p in fp["pads"]:
            pat, drl = pad_ops(p)
            num = p.get("pad_number")
            ids = [m[-22:] for m in pat]
            # thermal-pad fabrication fit: solder-mask-defined land and smaller
            # stitching drill, so mask web and annular ring meet the fab minima
            if thermal_mask_mm and num in thermal_pads:
                for m in pat:
                    if lname(ref(m)) == "front_mask":
                        c = ref(ref(m)["shape"])["center"]
                        cx, cy, h = c["x_pm"] / 1e9, c["y_pm"] / 1e9, thermal_mask_mm / 2
                        boss.insert(ManufacturingBoss.PatternOperationFactory(
                            layer="front_mask", shape=_rect(cx - h, cy - h, cx + h, cy + h)), id=_raw(m[-22:]))
            if thermal_drill_mm and num is None:
                for m in drl:
                    c = ref(ref(m)["shape"])["center"]
                    boss.insert(ManufacturingBoss.DrillOperationFactory(
                        layers=["front_conductor", "back_conductor"], diameter_mm=thermal_drill_mm,
                        anchor=Point(x_mm=c["x_pm"] / 1e9, y_mm=c["y_pm"] / 1e9)), id=_raw(m[-22:]))
            if num in slices:
                for m in pat:
                    if lname(ref(m)) == "front_mask":
                        boss.insert(ManufacturingBoss.PatternOperationFactory(
                            layer="front_mask", shape=_rect(*slices[num])), id=_raw(m[-22:]))
            if num in add_paste and not any(lname(ref(m)) == "front_paste" for m in pat):
                cu = next(ref(ref(m)["shape"]) for m in pat if lname(ref(m)) == "front_conductor")
                cx, cy = cu["center"]["x_pm"] / 1e9, cu["center"]["y_pm"] / 1e9
                w, h = cu["width_pm"] / 1e9, cu["height_pm"] / 1e9
                ids.append(boss.insert(ManufacturingBoss.PatternOperationFactory(
                    layer="front_paste", shape=_rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2))))
            sh = p["layers"][0]["shape"] if p.get("layers") else {"kind": "circle"}
            custom = sh["__type__"].endswith("CustomShape") if "__type__" in sh else False
            pads.append(ProjectBoss.FootprintFactory.Pad(
                number=num or "", numbered=num is not None, name=p.get("pad_name", "") or "",
                operation_ids=ids,
                shape=sh.get("anchor_kind", "rect") if custom else sh.get("kind", "rect"),
                custom_anchor_kind=sh.get("anchor_kind", "") if custom else "",
                custom_clearance_mode=sh.get("clearance_mode", "") if custom else "",
                electrical_type=p.get("electrical_type", "load"),
                drill_operation_ids=[m[-22:] for m in drl],
                hole_plated=p.get("hole", {}).get("plated", True),
            ))
        geom_ops = [ref(g)["manufacturing_operation"][-22:] for g in fp.get("geometry", [])]
        models = []
        if keep_models:
            for m in fp.get("models_3d", []):
                d = src / m["asset_dir"]
                name = m.get("name") or next(f.name for f in d.glob("*.3dmodel.step"))
                models.append(ProjectBoss.FootprintFactory.Model3D(asset_dir=m["asset_dir"], name=name))
        if model:
            models = [ProjectBoss.FootprintFactory.Model3D(asset_dir=model[0], name=model[1])]
        boss.insert(ProjectBoss.FootprintFactory(
            pads=pads, geometry_operation_ids=geom_ops,
            pick_and_place_ids=[fp["pick_and_place"][-22:]],
            models_3d=models,
            max_abs_z_mm=(fp["max_abs_z_pm"] / 1e9) if fp.get("max_abs_z_pm") else None,
            locked=fp.get("locked", False),
        ), id=_raw(fp["id"]))
        boss.end_action()
        # keep only what the re-issued footprint reaches (drops superseded records)
        thin = boss.extract_footprint_bundle(fp["id"])
    with PCBBoss.load(thin) as clean:
        clean.write_hl_dir(out)
    if (src / "assets").exists() and not (out / "assets").exists():
        shutil.copytree(src / "assets", out / "assets")
