"""Project-local footprints for splanc-mini (fixed PCBBoss authoring script).

Run from the project root to regenerate ``local_parts/footprints/*.pcb.hl``:

    "$(ato --python-path)" local_parts/build_footprints.py

The bundles are checked in; ``splanc_mini_parts.ato`` binds them by path.
Do not patch the HL JSON: change the dimensions here and regenerate.

Three fixed land patterns that the catalog / stdlib cannot supply:

* ``TL3340Package``      E-Switch TL3340AF160QG side-actuated tact switch with
                         the Splanc v1 DFM adjustments.
* ``EolPadPackage``      MINI-EOL-V1 1.6 mm round SMD test land, no paste.
* ``M25HolePackage``     M2.5 mounting hole, 2.7 mm NPTH, 7 mm keepout courtyard.

Footprint frame: millimetres, origin at the part origin, **X right, Y up**
(KiCad sources are Y-down, so their Y values are negated here). Every shape
is built with PCBBoss factories; nothing here writes HL JSON directly.

Sources
-------
TL3340: v1 footprint ``SW-SMD_E-SWITCH_TL3340.kicad_mod`` + FOOTPRINT_NOTES.md
(fughilli/splanc PR #167 @ 311837b,
hardware/splanc_dev/elec/src/parts/E_Switch_TL3340AF160QG/), which derives from
E-Switch drawing P021301 rev B.
EOL pad: hardware/interfaces/mini-eol-v1.json (pad_diameter_mm 1.6,
mask_expansion_mm 0.05).
Mounting hole: hardware/splanc_dev/mini-constraints.yaml ``mounting_hole``
(2.7 mm non-plated, 7 mm keepout).
"""

from __future__ import annotations

from pathlib import Path

import shutil
import sys

# --------------------------------------------------------------------------
# small PCBBoss shape helpers (all millimetres, footprint frame, Y up)
# --------------------------------------------------------------------------


def _solid():
    from fileformats.bindings.python.factories_gen import Style

    return Style(
        fill=Style.FillStyle(type="solid"),
        stroke=Style.StrokeStyle(type="none"),
    )


def _stroke(width_mm: float):
    from fileformats.bindings.python.factories_gen import Style

    return Style(
        fill=Style.FillStyle(type="none"),
        stroke=Style.StrokeStyle(type="solid", width_mm=width_mm),
    )


def _rect(cx: float, cy: float, w: float, h: float):
    from fileformats.bindings.python.factories_gen import Point, ShapesBoss

    return ShapesBoss.Rectangle.RectangleFactoryFromCenter(
        center=Point(x_mm=cx, y_mm=cy),
        width_mm=w,
        height_mm=h,
        rotation_deg=0.0,
        corners=None,
        style=_solid(),
        mask_type="additive",
    )


def _poly(points: list[tuple[float, float]]):
    from fileformats.bindings.python.factories_gen import Point, ShapesBoss

    return ShapesBoss.PolygonFactory(
        points=[Point(x_mm=x, y_mm=y) for x, y in points],
        style=_solid(),
        mask_type="additive",
    )


def _disc(cx: float, cy: float, diameter: float):
    from fileformats.bindings.python.factories_gen import Point, ShapesBoss

    return ShapesBoss.CircleFactory(
        center=Point(x_mm=cx, y_mm=cy),
        radius_mm=diameter / 2,
        style=_solid(),
        mask_type="additive",
    )


def _ring(cx: float, cy: float, diameter: float, width: float):
    from fileformats.bindings.python.factories_gen import Point, ShapesBoss

    return ShapesBoss.CircleFactory(
        center=Point(x_mm=cx, y_mm=cy),
        radius_mm=diameter / 2,
        style=_stroke(width),
        mask_type="additive",
    )


def _line(x0: float, y0: float, x1: float, y1: float, width: float):
    from fileformats.bindings.python.factories_gen import Point, ShapesBoss

    return ShapesBoss.LineFactory(
        start=Point(x_mm=x0, y_mm=y0),
        end=Point(x_mm=x1, y_mm=y1),
        style=_stroke(width),
        mask_type="additive",
    )


def _outline(x0: float, y0: float, x1: float, y1: float, width: float, layer: str):
    from fileformats.bindings.python.pcb_boss import FootprintLayerShape

    corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
    return [
        FootprintLayerShape(layer=layer, shape=_line(*a, *b, width))
        for a, b in zip(corners, corners[1:])
    ]


def _smd_pad(number: str, shape_fn, *, logical: str = "rect", paste: bool = True,
             mask_shape=None, custom: bool = False):
    from fileformats.bindings.python.pcb_boss import (
        FootprintLayerShape,
        FootprintPadSpec,
    )

    ops = [
        FootprintLayerShape(layer="front_conductor", shape=shape_fn()),
        FootprintLayerShape(
            layer="front_mask",
            shape=mask_shape() if mask_shape is not None else shape_fn(),
        ),
    ]
    if paste:
        ops.append(FootprintLayerShape(layer="front_paste", shape=shape_fn()))
    return FootprintPadSpec(
        number=number,
        operations=tuple(ops),
        shape=logical,
        custom_anchor_kind="rect" if custom else "",
        custom_clearance_mode="outline" if custom else "",
    )


def _npth(cx: float, cy: float, diameter: float):
    from fileformats.bindings.python.pcb_boss import FootprintHoleSpec, FootprintPadSpec

    return FootprintPadSpec(
        number=None,
        operations=(),
        shape="circle",
        hole=FootprintHoleSpec(
            center_x_mm=cx, center_y_mm=cy, diameter_mm=diameter, plated=False
        ),
    )


# --------------------------------------------------------------------------
# TL3340AF160QG
# --------------------------------------------------------------------------

# v1 footprint, KiCad (Y down) -> here (Y up). Pads 1/3: 0.75 x 1.8 mm lands
# at x = -/+1.225, y = 0.98 with a 0.20 x 0.50 mm chamfer on the outside heel
# (toward the locator holes). Pad 2: 0.6 x 1.8 mm (unused contact).
# Pads 4/5: shell tabs 1.3 x 0.84 mm at x = +/-1.85, y = -1.01 (0.06 mm
# rear-edge relief vs. the 0.9 mm drawing land). Locators: 0.9 mm NPTH at
# x = +/-2.12, y = +0.07. Actuator faces local -Y (board south at rot 0).
_TL_PAD1 = [(-0.85, 0.08), (-0.85, 1.88), (-1.60, 1.88), (-1.60, 0.58), (-1.40, 0.08)]
_TL_PAD3 = [(0.85, 0.08), (1.40, 0.08), (1.60, 0.58), (1.60, 1.88), (0.85, 1.88)]


class TL3340Package:
    """E-Switch TL3340 side-actuated SMD tact switch, Splanc v1 land pattern."""

    _NAME = "tl3340-splanc-v1"

    @staticmethod
    def spec() -> dict:
        from fileformats.bindings.python.pcb_boss import (
            FootprintLayerShape,
            FootprintModel3DSpec,
            FootprintPlacementSpec,
        )

        pads = [
            _smd_pad("1", lambda: _poly(_TL_PAD1), custom=True),
            _smd_pad("2", lambda: _rect(0.0, 0.98, 0.6, 1.8)),
            _smd_pad("3", lambda: _poly(_TL_PAD3), custom=True),
            _smd_pad("4", lambda: _rect(1.85, -1.01, 1.3, 0.84)),
            _smd_pad("5", lambda: _rect(-1.85, -1.01, 1.3, 0.84)),
            _npth(-2.12, 0.07, 0.9),
            _npth(2.12, 0.07, 0.9),
        ]
        fab = "front_fabrication"
        geometry = [
            # silkscreen: rear edge line (v1 F.SilkS)
            FootprintLayerShape(
                layer="front_silkscreen", shape=_line(-1.6, 2.3, 1.6, 2.3, 0.15)
            ),
            # fabrication: v1 F.Fab body corners and actuator
            FootprintLayerShape(layer=fab, shape=_line(-2.25, 1.43, -2.25, 0.75, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(-2.25, 1.43, -1.83, 1.43, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(2.25, 1.43, 2.25, 0.75, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(1.83, 1.43, 2.25, 1.43, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(-1.24, -1.12, -1.0, -1.12, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(-1.0, -1.12, -1.0, -1.97, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(-1.0, -1.97, 1.0, -1.97, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(1.0, -1.97, 1.0, -1.12, 0.1)),
            FootprintLayerShape(layer=fab, shape=_line(1.0, -1.12, 1.24, -1.12, 0.1)),
            FootprintLayerShape(layer=fab, shape=_ring(-2.25, 1.58, 0.06, 0.06)),
        ]
        # courtyard: pads/locators/body (x +/-2.5, y -1.97..1.88) + 0.25 mm
        geometry += _outline(-2.75, -2.22, 2.75, 2.13, 0.05, "front_courtyard")
        return dict(
            pads=tuple(pads),
            geometry=tuple(geometry),
            placement=FootprintPlacementSpec(),
            max_abs_z_mm=3.4,
            models_3d=(FootprintModel3DSpec(
                asset_dir="assets/3d_models/tl3340af", name="tl3340af.3dmodel.step"),),
        )


# --------------------------------------------------------------------------
# MINI-EOL-V1 test land
# --------------------------------------------------------------------------

EOL_PAD_DIAMETER_MM = 1.6
EOL_MASK_EXPANSION_MM = 0.05


class EolPadPackage:
    """1.6 mm round SMD land, mask 1.7 mm, no paste (MINI-EOL-V1)."""

    _NAME = "mini-eol-v1-pad"

    @staticmethod
    def spec() -> dict:
        from fileformats.bindings.python.pcb_boss import (
            FootprintLayerShape,
            FootprintPlacementSpec,
        )

        d = EOL_PAD_DIAMETER_MM
        mask_d = d + 2 * EOL_MASK_EXPANSION_MM
        pads = [
            _smd_pad(
                "1",
                lambda: _disc(0.0, 0.0, d),
                logical="circle",
                paste=False,
                mask_shape=lambda: _disc(0.0, 0.0, mask_d),
            )
        ]
        # courtyard 2.0 mm: neighbours on the 2.54 mm grid keep 0.54 mm apart
        geometry = [
            FootprintLayerShape(
                layer="front_courtyard", shape=_ring(0.0, 0.0, 2.0, 0.05)
            )
        ]
        return dict(
            pads=tuple(pads),
            geometry=tuple(geometry),
            placement=FootprintPlacementSpec(),
            max_abs_z_mm=0.0,
        )


class PowerTestPadPackage(EolPadPackage):
    """2.5 mm round SMD land, mask 2.6 mm, no paste: pogo land for power nets."""

    _NAME = "test-pad-2-5"

    @staticmethod
    def spec() -> dict:
        from fileformats.bindings.python.pcb_boss import (
            FootprintLayerShape,
            FootprintPlacementSpec,
        )

        d = 2.5
        pads = [
            _smd_pad(
                "1",
                lambda: _disc(0.0, 0.0, d),
                logical="circle",
                paste=False,
                mask_shape=lambda: _disc(0.0, 0.0, d + 2 * EOL_MASK_EXPANSION_MM),
            )
        ]
        geometry = [
            FootprintLayerShape(layer="front_courtyard", shape=_ring(0.0, 0.0, 2.9, 0.05))
        ]
        return dict(
            pads=tuple(pads),
            geometry=tuple(geometry),
            placement=FootprintPlacementSpec(),
            max_abs_z_mm=0.0,
        )


# --------------------------------------------------------------------------
# M2.5 mounting hole
# --------------------------------------------------------------------------

MH_DRILL_MM = 2.7
MH_KEEPOUT_DIAMETER_MM = 7.0


class M25HolePackage:
    """2.7 mm NPTH for M2.5, 7 mm keepout drawn as courtyard (both sides)."""

    _NAME = "m2-5-npth-2-7"

    @staticmethod
    def spec() -> dict:
        from fileformats.bindings.python.pcb_boss import (
            FootprintLayerShape,
            FootprintPlacementSpec,
        )

        k = MH_KEEPOUT_DIAMETER_MM
        geometry = [
            FootprintLayerShape(layer="front_courtyard", shape=_ring(0, 0, k, 0.05)),
            FootprintLayerShape(layer="back_courtyard", shape=_ring(0, 0, k, 0.05)),
            FootprintLayerShape(layer="front_fabrication", shape=_ring(0, 0, k, 0.1)),
            FootprintLayerShape(
                layer="front_fabrication", shape=_ring(0, 0, MH_DRILL_MM, 0.1)
            ),
        ]
        return dict(
            pads=(_npth(0.0, 0.0, MH_DRILL_MM),),
            geometry=tuple(geometry),
            placement=FootprintPlacementSpec(),
            max_abs_z_mm=0.0,
        )


# --------------------------------------------------------------------------
# authoring entry point
# --------------------------------------------------------------------------

ALIGNED_MODELS = Path(__file__).resolve().parents[1] / "models" / "part-models" / "aligned"


def main() -> None:
    from fileformats.bindings.python.pcb_boss import PCBBoss

    out_root = Path(__file__).resolve().parent / "footprints"
    for cls in (TL3340Package, EolPadPackage, PowerTestPadPackage, M25HolePackage):
        if len(sys.argv) > 1 and cls._NAME not in sys.argv[1:]:
            continue
        out = out_root / f"{cls._NAME}.pcb.hl"
        if out.exists():
            shutil.rmtree(out)
        out.parent.mkdir(parents=True, exist_ok=True)
        with PCBBoss.open_empty() as boss:
            boss.insert_footprint(**cls.spec())
            boss.write_hl_dir(out)
        # E-Switch STEP, baked onto the footprint datum (models/part-models).
        for model in cls.spec().get("models_3d", ()):
            dst = out / model.asset_dir
            dst.mkdir(parents=True, exist_ok=True)
            stem = model.name.removesuffix(".step")
            for ext in ("step", "glb"):
                shutil.copy(ALIGNED_MODELS / f"{stem}.{ext}", dst / f"{stem}.{ext}")
        print(out)


if __name__ == "__main__":
    main()
