#!/usr/bin/env bash
# macOS: create the /nix APFS volume the way nix-quick-install-action@v30 does
# (nix-quick-install.sh, the darwin branch), but turn Spotlight off with a bounded retry.
#
# The action runs `mdutil -i off /nix` once, under `set -e`. On a fresh volume
# Spotlight can still be switching state, and mdutil then fails with "(401) unexpected
# indexing state. kMDConfigSearchLevelTransitioning", which kills the job (#1348's
# ios-build, 12-22). Once this script has made /nix writable, the action skips its own
# volume setup.
#
# Bounded: at most MDUTIL_TRIES attempts, MDUTIL_WAIT_S apart (default 12 x 5 s). If
# Spotlight still won't turn off, warn and continue: indexing /nix only costs time.
#
# Test seams (env): NIX_MOUNT (default /nix), SUDO (default sudo), MDUTIL (default
# mdutil), SLEEP (default sleep), SKIP_CREATE=1 (skip the volume creation).
set -euo pipefail

mount="${NIX_MOUNT:-/nix}"
sudo="${SUDO:-sudo}"
mdutil="${MDUTIL:-mdutil}"
sleep_cmd="${SLEEP:-sleep}"
tries="${MDUTIL_TRIES:-12}"
wait_s="${MDUTIL_WAIT_S:-5}"

if [ "${SKIP_CREATE:-0}" != 1 ]; then
  if [ -e "$mount" ]; then
    echo "$mount already exists: leaving it to nix-quick-install-action"
    exit 0
  fi
  disk=$(/usr/bin/stat -f "%Sd" /)
  disk=${disk%s[0-9]*}
  $sudo "$SHELL" -euo pipefail <<EOF
echo nix >> /etc/synthetic.conf
echo -e "run\\tprivate/var/run" >> /etc/synthetic.conf
/System/Library/Filesystems/apfs.fs/Contents/Resources/apfs.util -B &>/dev/null \
  || /System/Library/Filesystems/apfs.fs/Contents/Resources/apfs.util -t &>/dev/null \
  || echo "warning: failed to execute apfs.util"
diskutil apfs addVolume "$disk" APFS nix -mountpoint "$mount"
EOF
fi

off=0
for ((i = 1; i <= tries; i++)); do
  if out=$($sudo "$mdutil" -i off "$mount" 2>&1); then
    echo "$out"
    off=1
    break
  fi
  echo "mdutil -i off $mount, attempt $i/$tries: $out"
  if [ "$i" -lt "$tries" ]; then $sleep_cmd "$wait_s"; fi
done
if [ "$off" != 1 ]; then
  echo "::warning title=Spotlight on $mount::could not turn Spotlight indexing off after $tries attempts; continuing (indexing only costs time)"
fi

$sudo chown "$USER" "$mount"
