"""Gate: every firmware image a release ships fits the partition it is written into, with
the margin image_size_budget.json gives it (and justifies). Below `margin` it fails; below
`warn` it passes and warns (a PR annotation, WARN in the job summary).

Built as release.yaml builds them (tools/transitions/release.bzl: -c opt, the P4's tracker,
release-length agent bundle strings), and measured as they are flashed and sent:

- the P4 player's USB bundle (bootloader, table, app in slot 0) and its update (the image
  after the signed manifest, into the smaller of its two slots);
- the C6 player in both layouts: the plain bundle (app in huge_app's factory slot) and the
  loader + app bundle (the loader in factory, the app in ota_0), and its update (into ota_0);
- the C6 images the P4 carries for its own C6 (the front end into the C6's ota_0, the
  flasher into its factory slot), against the C6 table the P4 writes.

Partition sizes come from each layout's own table binary, built from the repo's CSV. Every
check needs a margin in the budget file, and every margin a check: an image added to a
release fails here until it has one. The headroom of each goes out as `IMAGE_HEADROOM
name=... bytes=...` lines (the RAM dashboard picks them up next to the RAM numbers).
"""

import json
import os
import unittest

from image_size import (
    AREA_SIZE,
    Check,
    areas_for,
    ota_image,
    parse_table,
    read_bundle,
    smallest_ota_slot,
    space_at,
    split_payload,
)


def rf(rel: str) -> str:
    base = os.environ.get("RUNFILES_DIR") or os.environ.get("TEST_SRCDIR") or ""
    for cand in (os.path.join(base, "_main", rel), rel):
        if os.path.exists(cand):
            return cand
    raise FileNotFoundError(rel)


def one(var: str, suffix: str) -> bytes:
    """The one file ending in `suffix` among `var`'s runfiles ($(rootpaths ...))."""
    hits = [p for p in os.environ[var].split() if p.endswith(suffix)]
    if len(hits) != 1:
        raise FileNotFoundError(f"{var}: {len(hits)} files ending in {suffix}: {os.environ[var]}")
    with open(rf(hits[0]), "rb") as f:
        return f.read()


class ReleaseImageSizeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(rf(os.environ["BUDGET"])) as f:
            cls.budget = json.load(f)["checks"]
        cls.checks, cls.problems = [], []

        def add(name, what, size, space):
            entry = cls.budget.get(name)
            margin = entry["margin"] if entry else 0
            warn = entry.get("warn", margin) if entry else 0
            if entry is None:
                cls.problems.append(f"no margin in image_size_budget.json for {name!r}")
            elif warn < margin:
                cls.problems.append(f"{name!r}: warn ({warn}) is below its margin ({margin})")
            cls.checks.append(Check(name, what, size, space, margin, warn))

        def bundle(key, var):
            b = read_bundle(one(var, ".tar"))
            areas = areas_for(b.chip, b.table)
            for off, img in sorted(b.images.items()):
                what, space = space_at(b.table, off, areas)
                add(f"{key}: {b.names[off]}", f"{what} at {off:#x}", len(img), space)
            return b

        def update(key, var, table, app, front_end=b""):
            pkg, manifest = one(var, ".ota"), one(var, ".manifest")
            img, after = split_payload(ota_image(pkg, len(manifest)))
            if pkg[: len(manifest)] != manifest or img != app or after != front_end:
                cls.problems.append(
                    f"{key}: the package is not the manifest followed by the bundle's app image"
                    + (" and front end" if front_end else "")
                )
            slot = smallest_ota_slot(table)
            add(
                f"{key}: image into the smallest OTA slot",
                f"partition {slot.label}",
                len(img),
                slot.size,
            )
            if front_end:
                add(
                    f"{key}: front end into the slot's area",
                    "a front-end area",
                    len(after),
                    AREA_SIZE,
                )
                # A 1.19.x lamp writes the whole payload into its slot and refuses one that
                # is bigger: until updates from 1.19.x are no longer supported, the payload
                # (image + padding + front end) must fit one slot. Drop this check and its
                # budget entry then (firmware/p4/frontend_area/frontend_area.h).
                add(
                    f"{key}: whole payload into a 1.19.x slot",
                    f"partition {slot.label} (as 1.19.x writes it)",
                    len(ota_image(pkg, len(manifest))),
                    slot.size,
                )

        p4 = bundle("P4 USB bundle", "P4_BUNDLE")
        p4_app0 = smallest_ota_slot(p4.table).offset
        update(
            "P4 update",
            "P4_OTA",
            p4.table,
            p4.images[p4_app0],
            p4.images.get(min(areas_for(p4.chip, p4.table)), b""),
        )
        bundle("C6 plain bundle", "C6_BUNDLE")
        c6o = bundle("C6 loader + app bundle", "C6_OTA_BUNDLE")
        update("C6 update", "C6_OTA", c6o.table, c6o.images[smallest_ota_slot(c6o.table).offset])

        table = parse_table(one("C6_FRONTEND_TABLE", ".bin"))
        by_label = {p.label: p for p in table}
        for key, var, label in (
            ("C6 front end carried by the P4", "C6_FRONTEND", "app0"),
            ("C6 flasher carried by the P4", "C6_FLASHER", "flasher"),
        ):
            p = by_label[label]
            add(
                f"{key}: into the C6's {label}", f"partition {label}", len(one(var, ".bin")), p.size
            )

        names = {c.name for c in cls.checks}
        for stale in sorted(set(cls.budget) - names):
            cls.problems.append(
                f"image_size_budget.json has a margin for {stale!r}, which no image has"
            )
        print("\n".join(str(c) for c in cls.checks))
        for c in cls.checks:
            print(
                f"IMAGE_HEADROOM name={c.name!r} bytes={c.headroom} size={c.size} space={c.space}"
            )
        for c in cls.checks:
            if c.low:  # a GitHub annotation on the PR (test.yaml echoes the log)
                print(f"::warning title=Image headroom low::{c}")

    def test_every_image_fits_with_its_margin(self):
        short = [str(c) for c in self.checks if not c.ok]
        self.assertEqual(short, [], "images without their margin:\n" + "\n".join(short))

    def test_every_image_has_a_margin_and_every_margin_an_image(self):
        self.assertEqual(self.problems, [], "\n".join(self.problems))


if __name__ == "__main__":
    unittest.main()
