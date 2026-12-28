"""//peripherals:registry_test: every entry validates, its reference driver compiles, and the
generated TypeScript module is fresh (peripherals/README.md)."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
import gen_registry  # noqa: E402

ROOT = Path(os.environ.get("TEST_SRCDIR", ".")) / os.environ.get("TEST_WORKSPACE", "_main")


def runfile(p: str) -> Path:
    return ROOT / p


class RegistryTest(unittest.TestCase):
    def test_fresh(self):
        rc = gen_registry.main(["--check", str(ROOT), str(runfile(gen_registry.GENERATED))])
        self.assertEqual(rc, 0, "the generated registry is stale")

    def test_drivers_compile(self):
        compiler = os.environ["FX_COMPILE"]
        entries = gen_registry.load(ROOT)
        self.assertTrue(entries, "no registry entries")
        extra = [Path(runfile(p)) for p in gen_registry.FLASHERS.values()]
        sources = [(e["manifest"]["id"], e["driverSource"]) for e in entries]
        examples = sorted((ROOT / "peripherals").glob("*/examples/*.fx"))
        self.assertTrue(examples, "no registry examples")
        sources += [(p.name, p.read_text()) for p in extra + examples]
        for name, src in sources:
            with tempfile.NamedTemporaryFile("w", suffix=".fx", delete=False) as f:
                f.write(src)
            r = subprocess.run([runfile(compiler), f.name], capture_output=True, text=True)
            os.unlink(f.name)
            self.assertEqual(r.returncode, 0, f"{name}: {r.stderr}")

    def test_validation_rejects(self):
        d = Path(tempfile.mkdtemp()) / "acme.thing"
        d.mkdir()
        (d / "driver.fx").write_text("int cfg_addr() { return 48; }\nvoid poll() {}\n")
        good = {
            "id": "acme.thing",
            "name": "thing",
            "vendor": "acme",
            "summary": "s",
            "bus": "i2c",
            "status": "untested",
            "i2c": {"addresses": [48], "default_address": 48},
            "driver": {"source": "driver.fx", "config": {"cfg_addr": {"from": "address"}}},
        }
        gen_registry.validate(d, good, (d / "driver.fx").read_text())
        for bad in [
            {**good, "id": "other.thing"},
            {**good, "bus": "spi"},
            {**good, "i2c": {"addresses": [0x80], "default_address": 0x80}},
            {**good, "driver": {"source": "driver.fx", "config": {"cfg_pin": {}}}},
        ]:
            with self.assertRaises(gen_registry.Invalid):
                gen_registry.validate(d, bad, (d / "driver.fx").read_text())


if __name__ == "__main__":
    unittest.main()
