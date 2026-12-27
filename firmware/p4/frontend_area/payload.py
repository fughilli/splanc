"""The P4 update payload: the app image, padded with 0xFF to a 4 KB boundary, then the C6
front-end bundle (frontend_area.h). Every P4 release reads this format: 1.19.x writes it
all into its slot; later firmware writes the bundle into the slot's area.

    payload.py <app.bin> <c6_bundle.bin> <out.bin>
"""

import struct
import sys

ALIGN = 0x1000


def image_len(app: bytes) -> int:
    """The ESP app image's length from its headers, as fe_area::ImageEnd finds it on the
    lamp: the receiver routes the bytes after it, so it must be the .bin's length."""
    segments, hash_appended = app[1], app[23] == 1
    pos = 24
    for _ in range(segments):
        (n,) = struct.unpack_from("<I", app, pos + 4)
        pos += 8 + n
    pos = (pos + 1 + 15) & ~15
    return pos + (32 if hash_appended else 0)


def payload(app: bytes, bundle: bytes) -> bytes:
    if image_len(app) != len(app):
        raise ValueError(
            f"the app image's headers say {image_len(app)} B, the file is {len(app)} B"
        )
    pad = (-len(app)) % ALIGN
    return app + b"\xff" * pad + bundle


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    with open(argv[1], "rb") as f:
        app = f.read()
    with open(argv[2], "rb") as f:
        bundle = f.read()
    if app[:1] != b"\xe9" or bundle[:4] != b"C6B1":
        print("payload.py: expected an ESP app image and a c6_bundle.py blob", file=sys.stderr)
        return 1
    try:
        out = payload(app, bundle)
    except ValueError as e:
        print(f"payload.py: {e}", file=sys.stderr)
        return 1
    with open(argv[3], "wb") as f:
        f.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
