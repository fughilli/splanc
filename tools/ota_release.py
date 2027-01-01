"""Sign a release's app for over-the-air updates (docs/design/ota.md "Signing").

  OTA_SIGNING_KEY=<hex> python3 tools/ota_release.py \\
      --bundle bazel-bin/firmware/player_app/esp32c6_ota_flashbundle.tar \\
      --version 1.9.0 --signer bazel-bin/firmware/ota/ota_sign \\
      --pubkey firmware/ota/keys/release.pub --out-dir _assets \\
      --loader-return-bundle esp32c6-ota-1.19.5.tar

Writes, for release X.Y.Z:
  esp32c6-netstack-X.Y.Z.ota  the signed package (108-byte manifest || app image),
                              what update_firmware / "Update over Wi-Fi" stream;
  esp32c6-ota-X.Y.Z.tar       the OTA-layout USB bundle (loader + app + migration
                              hints) with the same package inside, so the web app's
                              Flash screen can update over USB or Wi-Fi from one asset.
                              It also carries two packages for the app to replace the
                              updater (the loader) on lamps in use, named in flash.json:
                              `loader_package`, this release's loader, and
                              `loader_return_package`, the one before it, the way back
                              while the new one hasn't proven itself.

The way back must be byte for byte the published loader (what ran in the field; it alone is
signed as such), so it is never rebuilt: --loader-return-bundle is the published bundle,
and firmware/ota/loader_return.json pins its checksum. A C6 release without both packages,
or with one that differs from its loader by a byte, fails here.

With --target p4 (the ESP32-P4 player, docs/design/p4-c6-split.md section 5.1), from
//firmware/player_app:esp32p4_player_c6_flashbundle:
  esp32p4-player-X.Y.Z.ota    the signed package (manifest with board 16 || the P4
                              payload: the image, then the C6 front end it carries,
                              firmware/p4/frontend_area), what update_firmware /
                              "Update over Wi-Fi" stream to a P4;
  esp32p4-player-X.Y.Z.tar    the P4's USB flash bundle with the same package inside.

Refuses to sign an image without the version floor, or with a test key in it
(check_images: read from the finished images, not from the build's settings).

Refuses to sign when the key isn't the one whose public half is committed
(keys/release.pub): a release signed with any other key would be refused by every
loader in the field. Stdlib only; the signing itself is //firmware/ota:ota_sign.
"""

import argparse
import hashlib
import io
import json
import os
import re
import struct
import subprocess
import sys
import tarfile
import tempfile


def read_pub(path):
    lines = [ln.strip() for ln in open(path) if ln.strip() and not ln.strip().startswith("#")]
    return "".join(lines).lower()


# What differs per target. `board` is the manifest's signed board id (0 a C6 app, 16 the
# ESP32-P4 player): each chip refuses the other's packages. A C6 bundle's flash.json
# names its app offset in its "ota" block (the loader + app layout); the P4 has no
# loader and its app is the image at the first app slot.
TARGETS = {
    "c6": {"board": 0, "package": "esp32c6-netstack", "bundle": "esp32c6-ota", "app_offset": None},
    "p4": {
        "board": 16,
        "package": "esp32p4-player",
        "bundle": "esp32p4-player",
        "app_offset": 0x10000,
        # The C6 front end the P4 carries, in app0's area (firmware/p4/frontend_area): the
        # package carries it after the image, padded to 4 KB (frontend_area/payload.py).
        "front_end_offset": 0x700000,
    },
}


LOADER, LOADER_RETURN = "esp32c6-loader.ota", "esp32c6-loader-return.ota"
MANIFEST_LEN = 108
BLOCK = 4096  # firmware/ota/src/ldr_write.rs: each block travels with the next one's hash
FLAG_LOADER_CHAIN = 0b11  # manifest.rs FLAG_LOADER, ldr_write.rs FLAG_CHAIN
FLAG_PUBLISHED = 1 << 2  # ldr_write.rs: a published loader, taken without a marker or a visit
MARKER_OFFSET, MARKER_MAGIC = 0x120, b"SPLD"  # firmware/loader/loader_marker.h
FEATURE_PROBE = 1 << 1  # the loader reports that it started; a lamp takes no other


def version_number(v):
    major, minor, patch = (int(x) for x in v.split("."))
    return major * 1000000 + minor * 1000 + patch


def image_at(manifest, members, offset, what):
    found = [i for i in manifest["images"] if int(i["offset"], 16) == offset]
    if len(found) != 1:
        sys.exit(f"ota_release: the bundle has no {what} image at {offset:#x}")
    return members[found[0]["file"]]


def read_bundle(path):
    with tarfile.open(path) as t:
        members = {m.name: t.extractfile(m).read() for m in t.getmembers() if m.isfile()}
    return members, json.loads(members["flash.json"])


def loader_of(manifest, members):
    """The loader image of a C6 bundle: the factory partition, right before the app."""
    return image_at(manifest, members, 0x10000, "loader")


def return_loader(path, pin):
    """(version, image) of the pinned published loader; exits unless `path` is that file."""
    with open(path, "rb") as f:
        got = hashlib.sha256(f.read()).hexdigest()
    if got != pin["sha256"]:
        sys.exit(
            f"ota_release: {path} is not the published {pin['bundle']}: "
            f"sha256 {got}, pinned {pin['sha256']}"
        )
    members, manifest = read_bundle(path)
    return pin["version"], loader_of(manifest, members)


def check_marker(image, version):
    """A lamp refuses a loader without this marker, and knows it by the marker's version."""
    magic, _, board, _, got, features = struct.unpack_from("<4sHBBII", image, MARKER_OFFSET)
    if magic != MARKER_MAGIC or board != 0 or not features & FEATURE_PROBE:
        sys.exit("ota_release: the new loader has no marker a lamp accepts (loader_marker.h)")
    if got != version_number(version):
        sys.exit(f"ota_release: the new loader says version {got}, the release is {version}")


def unpack_loader(package):
    """(manifest, version, image) of a loader package, checked the way a lamp does: every
    block against the hash before it, the first against the signed manifest."""
    man = package[:MANIFEST_LEN]
    version, size = struct.unpack_from("<II", man)
    expect, flags = man[8:40], struct.unpack_from("<I", man, 40)[0]
    if flags & FLAG_LOADER_CHAIN != FLAG_LOADER_CHAIN:
        raise ValueError("not a loader package")
    image, at = b"", MANIFEST_LEN
    while len(image) < size:
        n = min(BLOCK, size - len(image))
        record = package[at : at + n + 32]
        if len(record) != n + 32 or hashlib.sha256(record).digest() != expect:
            raise ValueError(f"block {len(image) // BLOCK} doesn't match its hash")
        image, expect, at = image + record[:n], record[n:], at + n + 32
    if expect != bytes(32) or at != len(package):
        raise ValueError("the package doesn't end with its last block")
    return man, version, image


def manifest_flags(package):
    return struct.unpack_from("<I", package, 40)[0]


def check_published_flag(path, members, manifest):
    """Only the way back is signed as a published loader. On any other package the flag would
    let a loader in that no lamp has started; without it lamps refuse the way back."""
    back = manifest.get("ota", {}).get("loader_return_package")
    for name in sorted(n for n in members if n.endswith(".ota")):
        flagged = bool(manifest_flags(members[name]) & FLAG_PUBLISHED)
        if flagged and name != back:
            sys.exit(f"ota_release: {path}: {name} is signed as a published loader")
        if not flagged and name == back:
            sys.exit(f"ota_release: {path}: {name} is not signed as a published loader")


def check_bundle(path, wanted, verify):
    """The written bundle, read back: both loader packages named, there, signed, and byte for
    byte the loaders they stand for. `wanted`: flash.json's name -> (version, image)."""
    members, manifest = read_bundle(path)
    for key, (version, image) in wanted.items():
        name = manifest["ota"].get(key)
        if name is None or name not in members:
            sys.exit(f"ota_release: {path} has no {key}")
        try:
            man, got_version, got_image = unpack_loader(members[name])
        except (ValueError, struct.error) as e:
            sys.exit(f"ota_release: {key}: {e}")
        if got_image != image:
            sys.exit(f"ota_release: {key} is not the loader it stands for")
        if got_version != version_number(version):
            sys.exit(f"ota_release: {key} has version {got_version}, not {version}")
        verify(man, got_image)
    check_published_flag(path, members, manifest)


# firmware/ota/ota_ffi.h OTA_OWN_FLOOR. An image also holds the bare mark, without a version
# (firmware/ota/src/manifest.rs FLOOR_MARK): that one says nothing.
FLOOR_MARK = re.compile(rb"splanc-floor:([^\0]{1,64})\0")


def check_images(images, app, version, release_key, test_key, test_backup):
    """What is wrong with the images of a release, as a list of sentences.

    images: {file name: bytes}; app: the app's file name. The keys are raw SEC1 points. The
    images that decide what gets installed are the ones holding the release key: the C6's
    recovery program, the P4's app. Those hold the test key once as well, for the crypto
    self-test (ota_kat.h), which trusts nothing; a ring that trusts it holds it again, and
    its backup."""
    wrong = []
    if release_key in (test_key, test_backup):
        wrong.append("the release key is a test key")
    deciding = [n for n, b in images.items() if release_key[1:33] in b]
    if not deciding:
        wrong.append("no image holds the release key")
    for name, data in sorted(images.items()):
        if data.count(test_key[1:33]) > 1 or test_backup[1:33] in data:
            wrong.append(f"{name} trusts a test key")
        marks = {m.decode("latin-1") for m in FLOOR_MARK.findall(data)}
        if marks - {version}:
            wrong.append(f"{name} was built as version {', '.join(sorted(marks))}, not {version}")
        if not marks and (name == app or name in deciding):
            wrong.append(f"{name} does not refuse firmware older than the version floor")
    return wrong


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", choices=sorted(TARGETS), default="c6")
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--signer", required=True)
    ap.add_argument("--pubkey", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--key-env", default="OTA_SIGNING_KEY")
    # The release key is key id 0; raise --security-version when a release fixes a
    # security hole (docs/design/ota.md "Anti-rollback"): loaders then refuse older ones.
    ap.add_argument("--security-version", default="0")
    # The newest signed key-epoch record (firmware/ota/keys/epoch.bin), shipped as
    # key-epoch.bin so every client sends it with ota_begin (docs/design/ota.md).
    ap.add_argument("--key-epoch", default="")
    # C6 only, and required there: the published bundle whose loader is the way back.
    ap.add_argument("--loader-return-bundle", default="")
    ap.add_argument(
        "--loader-return-pin",
        default=os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "../firmware/ota/loader_return.json"
        ),
    )
    ap.add_argument(
        "--test-packages",
        action="store_true",
        help="packages for a check, signed with the test key: any version, no look at the images",
    )
    a = ap.parse_args()
    target = TARGETS[a.target]
    if a.target == "c6" and not a.loader_return_bundle:
        sys.exit("ota_release: a C6 release needs --loader-return-bundle, the way back")

    if not os.environ.get(a.key_env):
        sys.exit(f'ota_release: ${a.key_env} is not set — see docs/design/ota.md "Signing"')
    want = read_pub(a.pubkey)
    if want == "unset":
        sys.exit(f"ota_release: {a.pubkey} is UNSET — commit the release public key first")
    got = (
        subprocess.run(
            [a.signer, "pubkey", "--key-env", a.key_env], capture_output=True, text=True, check=True
        )
        .stdout.strip()
        .lower()
    )
    if got != want:
        sys.exit(f"ota_release: ${a.key_env} is not the key whose public half is {a.pubkey}")

    members, manifest = read_bundle(a.bundle)
    want_chip = "esp32" + a.target
    if manifest.get("chip") != want_chip:
        sys.exit(
            f"ota_release: --target {a.target} needs an {want_chip} bundle, not {manifest.get('chip')!r}"
        )
    if target["app_offset"] is None:
        app_off = int(manifest["ota"]["app_offset"], 16)
    else:
        app_off = target["app_offset"]
    image = image_at(manifest, members, app_off, "app")
    # A release without the version floor, or with a test key in it, must
    # not get out (docs/design/ota.md "Anti-rollback").
    keys = os.path.dirname(a.pubkey)
    test_key = read_pub(os.path.join(keys, "test.pub"))
    if a.test_packages:
        if want != test_key:
            sys.exit("ota_release: --test-packages is for the test key only")
    else:
        subprocess.run([a.signer, "floor", "--version", a.version], check=True)
        wrong = check_images(
            {i["file"]: members[i["file"]] for i in manifest["images"]},
            next(i["file"] for i in manifest["images"] if int(i["offset"], 16) == app_off),
            a.version,
            bytes.fromhex(want),
            bytes.fromhex(test_key),
            bytes.fromhex(read_pub(os.path.join(keys, "test_backup.pub"))),
        )
        if wrong:
            sys.exit("ota_release: " + "; ".join(wrong))
    fe_off = target.get("front_end_offset")
    fe = [i for i in manifest["images"] if fe_off is not None and int(i["offset"], 16) == fe_off]
    if fe:
        # The update payload: the image, 0xFF to the next 4 KB, then the front end.
        image = image + b"\xff" * ((-len(image)) % 0x1000) + members[fe[0]["file"]]

    os.makedirs(a.out_dir, exist_ok=True)

    def signer(*args):
        r = subprocess.run([a.signer, *args], capture_output=True, text=True)
        if r.returncode != 0:
            sys.exit(f"ota_release: ota_sign {args[0]}: {r.stderr.strip()}")
        print(r.stdout.strip())

    def verify(man, data):
        with tempfile.TemporaryDirectory() as d:
            paths = [os.path.join(d, n) for n in ("manifest", "image")]
            for p, b in zip(paths, (man, data)):
                with open(p, "wb") as f:
                    f.write(b)
            signer("verify", "--pubkey", want, "--manifest", paths[0], "--in", paths[1])

    def sign(data, version, loader=False, published=False):
        """The package: the signed manifest, then the image (a loader: its block stream)."""
        with tempfile.TemporaryDirectory() as d:
            img, man, stream = (os.path.join(d, n) for n in ("image", "manifest", "stream"))
            with open(img, "wb") as f:
                f.write(data)
            signer(
                "sign",
                *("--key-env", a.key_env, "--key-id", "0"),
                *("--version", version, "--security-version", a.security_version),
                *("--board", str(target["board"])),
                *(["--loader"] if loader else []),
                *(["--published"] if published else []),
                *("--in", img, "--out", man),
            )
            if loader:
                signer("stream", "--in", img, "--out", stream)
            with open(man, "rb") as m, open(stream if loader else img, "rb") as body:
                head, rest = m.read(), body.read()
        verify(head, data)
        return head + rest

    package = sign(image, a.version)

    pkg_name = f"{target['package']}-{a.version}.ota"
    open(os.path.join(a.out_dir, pkg_name), "wb").write(package)

    inner = target["package"] + ".ota"
    if "ota" in manifest:
        # The loader + app layout names its package. A P4 bundle has no "ota" block
        # (that block tells a USB flasher how to migrate a legacy C6); a client finds
        # its package as the bundle's one *.ota member.
        manifest["ota"]["package"] = inner
    members[inner] = package
    extra = [inner]  # first: a reader that doesn't know the names takes the first *.ota
    loaders = {}
    if a.target == "c6":
        with open(a.loader_return_pin) as f:
            back = return_loader(a.loader_return_bundle, json.load(f))
        new = loader_of(manifest, members)
        check_marker(new, a.version)
        loaders = {"loader_package": (a.version, new), "loader_return_package": back}
        for key, name in (("loader_package", LOADER), ("loader_return_package", LOADER_RETURN)):
            version, data = loaders[key]
            published = key == "loader_return_package"
            members[name] = sign(data, version, loader=True, published=published)
            manifest["ota"][key] = name
            extra.append(name)
    if "ota" in manifest:
        members["flash.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    if a.key_epoch and os.path.exists(a.key_epoch):
        epoch = open(a.key_epoch, "rb").read()
        if len(epoch) != 80:
            sys.exit(f"ota_release: {a.key_epoch} is not an 80-byte key-epoch record")
        members["key-epoch.bin"] = epoch
        extra.append("key-epoch.bin")
        open(os.path.join(a.out_dir, "key-epoch.bin"), "wb").write(epoch)
    tar_path = os.path.join(a.out_dir, f"{target['bundle']}-{a.version}.tar")
    order = ["flash.json"] + [i["file"] for i in manifest["images"]] + extra
    with tarfile.open(tar_path, "w") as t:
        for name in order:
            data = members[name]
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    check_bundle(tar_path, loaders, verify)
    print(f"wrote {pkg_name} ({len(package)} B) and {os.path.basename(tar_path)}")


if __name__ == "__main__":
    main()
