"""The macOS /nix setup turns Spotlight off with a bounded retry and never fails on it."""

import os
import stat
import subprocess
import tempfile
import unittest

SCRIPT = ".github/actions/install-nix/macos_nix_volume.sh"


def _script():
    for base in (os.environ.get("TEST_SRCDIR", ""), os.getcwd()):
        for p in (os.path.join(base, "_main", SCRIPT), os.path.join(base, SCRIPT)):
            if os.path.isfile(p):
                return p
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(here, "..", "..", SCRIPT)


class MacosNixVolumeTest(unittest.TestCase):
    def run_with(self, fail_times, tries=4):
        d = tempfile.mkdtemp()
        mount = os.path.join(d, "nix")
        os.mkdir(mount)
        counter = os.path.join(d, "calls")
        fake = os.path.join(d, "mdutil")
        with open(fake, "w") as f:
            f.write(
                "#!/bin/bash\n"
                f'n=$(($(cat "{counter}" 2>/dev/null || echo 0) + 1)); echo $n > "{counter}"\n'
                f"if [ $n -le {fail_times} ]; then\n"
                '  echo "Error: unable to perform operation.  (401)"\n'
                '  echo "Error: unexpected indexing state.  kMDConfigSearchLevelTransitioning"\n'
                "  exit 1\nfi\n"
                'echo "$3: Indexing disabled."\n'
            )
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        env = dict(
            os.environ,
            NIX_MOUNT=mount,
            SUDO="env",
            MDUTIL=fake,
            SLEEP="true",
            SKIP_CREATE="1",
            MDUTIL_TRIES=str(tries),
            USER=os.environ.get("USER") or str(os.getuid()),
            # macOS keeps chown in /usr/sbin, which bazel's test PATH leaves out.
            PATH=os.environ.get("PATH", "/usr/bin:/bin") + ":/usr/sbin:/sbin",
        )
        p = subprocess.run(["bash", _script()], env=env, capture_output=True, text=True)
        calls = int(open(counter).read())
        return p, calls

    def test_spotlight_transitioning_is_retried_until_it_turns_off(self):
        p, calls = self.run_with(fail_times=2)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertEqual(calls, 3)
        self.assertIn("attempt 1/4", p.stdout)
        self.assertIn("Indexing disabled", p.stdout)
        self.assertNotIn("::warning", p.stdout)

    def test_spotlight_never_turning_off_warns_and_continues_after_the_bound(self):
        p, calls = self.run_with(fail_times=99, tries=4)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertEqual(calls, 4)
        self.assertIn("::warning title=Spotlight", p.stdout)

    def test_first_try_succeeds(self):
        p, calls = self.run_with(fail_times=0)
        self.assertEqual((p.returncode, calls), (0, 1))


if __name__ == "__main__":
    unittest.main()
