"""Regenerate the project-local copies of imported footprints.

sources/<name>.pcb.hl is the footprint as imported from the parts library;
part/<name>.pcb.hl is what the design uses. Aligned models come from
models/part-models/aligned (see models/part-models/README.md).

    "$(ato --python-path)" local_parts/build_library_refits.py
"""
import shutil
from pathlib import Path

from refit_footprint import refit

HERE = Path(__file__).resolve().parent
ALIGNED = HERE.parent / "models" / "part-models" / "aligned"
USB_ROW = ["A1B12", "A4B9", "B8", "A5", "B7", "A6", "A7", "B6", "A8", "B5", "B4A9", "B1A12"]

# part dir -> (model basename or None, extra refit options)
PARTS = {
    "usb4105": (None, dict(gang_mask=USB_ROW, add_paste=USB_ROW)),
    # EPAD 0.80 mm lands / 0.30 mm vias at 0.625 mm offset leave a 0.075 mm mask
    # web and 0.10 mm ring; 0.78 mm mask + 0.20 mm drill give 0.135 / 0.15 mm.
    "esp32_c6_wroom_1": ("esp32-c6-wroom-1", dict(
        thermal_mask_mm=0.78, thermal_drill_mm=0.20, thermal_pads=[str(n) for n in range(29, 38)])),
    "tps25730": ("wqfn38-4x6", {}),
    "degson_2edgrc": ("degson-2edgrc-5.08-03p", {}),
    "t5848": ("lga-3.5x2.65-mic", {}),
}


def main() -> None:
    for part, (model, opts) in PARTS.items():
        (src,) = (HERE / part / "sources").glob("*.pcb.hl")
        out = HERE / part / "part" / src.name
        if out.exists():
            shutil.rmtree(out)
        spec = (f"assets/3d_models/{model}", f"{model}.3dmodel.step") if model else None
        refit(src, out, model=spec, **opts)
        if model:
            d = out / "assets" / "3d_models" / model
            d.mkdir(parents=True, exist_ok=True)
            for ext in ("step", "glb"):
                shutil.copy(ALIGNED / f"{model}.3dmodel.{ext}", d / f"{model}.3dmodel.{ext}")
        print(out.relative_to(HERE.parent))


if __name__ == "__main__":
    main()
