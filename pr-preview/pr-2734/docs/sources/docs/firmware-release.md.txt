# Firmware releases: draft, board tests, then published by hand

A `firmware-vX.Y.Z` tag builds and signs the firmware and puts the files on a **draft**
release. Nobody but people with write access sees a draft: the app, the agent, bridges
and splanc.io go on offering the previous release. The signed files are tested on boards
exactly as they lie on the draft. Then the owner publishes it.

```text
owner approves the preview
  -> tag firmware-vX.Y.Z
       job firmware   build, sign, put the files on the draft
       job max        put the signed MAX image on the same draft
  -> board tests with the draft's files
  -> the owner publishes the draft by hand
```

**If a board test fails,** the draft is never published. A tag doesn't move, so the fix
gets the next version number.

## Before the tag

- The preview the owner approves says that signed board tests follow, and that the
  release goes out only after them.
- Board time for the tests is booked and the test scripts have had their dry run, so that
  little time passes between tag and publication.

## The files

`tools/firmware_release.py` does the work (`GH_TOKEN` with write access; stdlib only).

- **`stage`** (the two jobs) makes the draft if there is none and uploads the files. It
  never publishes, replaces or deletes. A file that is already there must be
  byte-identical, else the job fails and uploads nothing. It also fails if the release is
  already published, or if two drafts claim the tag.
- **`fetch --tag firmware-vX.Y.Z --out DIR`** downloads every file, checks it against
  GitHub's checksum and writes `DIR/SHA256SUMS`. Test with these files and keep
  `SHA256SUMS` with the test record.
- **`check --tag firmware-vX.Y.Z --sums DIR/SHA256SUMS`** says whether the release still
  holds exactly the tested files. Run it right before publishing, and once after.

**If an upload broke off,** GitHub keeps an unfinished file and `stage` refuses with
"incomplete". Delete that one file on the draft by hand and run the job again.

**A re-run of a job** is safe at any time. If a job broke off halfway and the re-run
builds different bytes, it refuses. As long as nothing from the draft has been tested,
delete the draft by hand and run both jobs again.

## Publishing

Only the owner publishes, on GitHub: open the draft, tick **Set as the latest release**,
press **Publish release**. The tick matters: `update_firmware` asks GitHub for the latest
release and expects a firmware release there. No workflow, timer or script publishes a
firmware release; `//tools:firmware_release_test` fails if a workflow starts to.

Publishing starts the workflow **Site deploy**. It starts the deploy of splanc.io, which
serves the agent bundle of the newest release, and waits until the site serves this one
(usually 2 to 5 minutes). If that run is red, `npx` and the bridges still get the version
before. Run it again under **Actions → Site deploy → Run workflow**.

## What a draft can't show

- A Splanc MAX downloads its image itself from the release's public address, which exists
  only after publishing. Its image can be checked on the draft but not pulled from it.
- The firmware names the address of its agent bundle. That address also works only after
  publishing.
