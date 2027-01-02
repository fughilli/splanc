# Agent and bridge releases: prerelease, tests, then opened

An `agent-vX.Y.Z` or `pi-bridge-vX.Y.Z` tag builds the files and puts them on a
**prerelease**. Anyone with the address can download it, so a test bridge can install
exactly those files. Nothing offers it to users: splanc.io and the flasher skip
prereleases, and bridges only look at the update channel. After the tests and the owner's
yes, one separate step opens the release.

```text
tag agent-vX.Y.Z or pi-bridge-vX.Y.Z
  -> the workflow builds, signs, makes the prerelease
  -> tests on a real bridge with these files; write down the fingerprint
  -> the owner says yes
  -> workflow "Open a release" with the tag and the fingerprint
```

Firmware works differently: a draft that the owner publishes by hand
([firmware-release.md](firmware-release.md)).

## Who gets what, and when

| Opened         | Who is offered it                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent-v*`     | Everyone who installs or updates from splanc.io, within a few minutes. A bridge flashed from our card image shows the update and waits for a click. A bridge set up with `install.sh` on Raspberry Pi OS **installs it by itself** within a day. |
| `pi-bridge-v*` | The flasher writes the new image. Bridges flashed from a card image show the system update and wait for a click.                                                                                                                                 |

So an open agent release can't be tried on a few bridges first. Test the prerelease.

## The fingerprint

One checksum over every file of the release (for a bridge: the images and the signed
system update). Read it right before the tests and put it in the test record:

```sh
GH_TOKEN=... python3 tools/release_open.py show --tag pi-bridge-vX.Y.Z
```

`show` only reads. It also checks that the release is complete: all boards, every part of
each system update present and signed with the release key. Opening needs the same
fingerprint, so a file that changed after the tests stops it.

## Opening

On GitHub: **Actions → Open a release → Run workflow**, branch `main`, with the tag and the
fingerprint. **Only check, change nothing** is ticked at first: that run says what it would do and changes
nothing. Run it again without the tick.

For an agent release, the workflow **Site deploy** follows by itself and waits until
splanc.io serves it. If that run is red, run it again by hand.

It clears the prerelease mark and, for a bridge, points the update channel of every board
at this version. It builds nothing and changes no file of a release. If it breaks off, run
it again with the same input; it goes on where it stopped.

**To take a bridge version back,** open the version before it the same way: the channel
points at the old one again. An agent release can't be taken back like this; publish a
fixed one with a higher number.

## If the tag's workflow broke off

- `agent-v*`: a second run refuses a tag that already has a release. If nothing was tested
  yet, delete the unfinished prerelease by hand and run the job again.
- `pi-bridge-v*`: a second run uploads the files again. Files that were tested before no
  longer match the fingerprint, so test again.
