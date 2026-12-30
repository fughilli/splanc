#!/usr/bin/env bash
# Seed the HITL bridge DUT's recovery netboot onto hitl-rig-1
# (nix/hitl-bridge-netboot.nix; docs/design/hitl-bridge-unit.md §4.4):
#
#   pi/hitl/scripts/seed-bridge-recovery.sh <rig> <payload store path> <golden.img.zst>
#
#   <payload>  the store path of pi/bridge/image#hitl-recovery-pi3 (CI pushes it to
#              the fugstudio Cachix; the rig fetches it from there and GC-roots it)
#   <golden>   a splanc-bridge-pi3-hitl-*.img.zst with its .sha256 beside it (the
#              pi-bridge-image workflow's image-pi3-hitl artifact)
#
# Environment:
#   SSH_KEY      the rig's deploy key (default: pi/secrets/deploy_key in this checkout,
#                like the other seed scripts; unset and absent: ssh's own defaults)
#   GOLDEN_REV   the commit the golden image was built from (default: parsed from the
#                artifact's name, ...-0.0.0-dev.g<rev>.img.zst)
#
# Re-run to move the bridge to a newer known-good image. The services start (or
# restart) once both are in place. Data only: no rebuild or redeploy of the rig.
# Next to the image it writes golden.meta.json (rev, image, sha256, payload, when),
# which bridge_recovery_freshness compares with the bridge's deployed commit.
set -euo pipefail
RIG="${1:?rig host}"; PAYLOAD="${2:?payload store path}"; IMG="${3:?golden .img.zst}"
SUM="$IMG.sha256"
[ -f "$IMG" ] && [ -f "$SUM" ] || { echo "need $IMG and $SUM" >&2; exit 1; }
want="$(cut -d' ' -f1 "$SUM")"
# macOS has shasum, not sha256sum.
if command -v sha256sum >/dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
got="$("${sum[@]}" "$IMG" | cut -d' ' -f1)"
[ "$want" = "$got" ] || { echo "$IMG does not match $SUM" >&2; exit 1; }

name="$(basename "$IMG")"
rev="${GOLDEN_REV:-}"
if [ -z "$rev" ] && [[ "$name" =~ \.g([0-9a-f]{7,40})\.img\.zst$ ]]; then
  rev="${BASH_REMATCH[1]}"
fi
[ -n "$rev" ] || { echo "can't tell which commit $name is from: set GOLDEN_REV" >&2; exit 1; }

if [ -z "${SSH_KEY:-}" ]; then
  ws="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel 2>/dev/null || true)}"
  for k in "$ws/pi/secrets/deploy_key" "$ws/pi/secrets/deploy_key.${RIG%%.*}"; do
    [ -n "$ws" ] && [ -f "$k" ] && SSH_KEY="$k"
  done
fi
OPTS=(-o BatchMode=yes)
if [ -n "${SSH_KEY:-}" ]; then
  [ -f "$SSH_KEY" ] || { echo "SSH_KEY=$SSH_KEY: no such file" >&2; exit 1; }
  OPTS+=(-i "$SSH_KEY" -o IdentitiesOnly=yes)
fi
SSH=(ssh "${OPTS[@]}" "root@$RIG")

STATE=/var/lib/hitl-bridge-recovery
"${SSH[@]}" "mkdir -p $STATE/http && nix-store -r '$PAYLOAD' \
  --option extra-substituters https://fugstudio.cachix.org \
  --option extra-trusted-public-keys fugstudio.cachix.org-1:aMsAK2MbgNI3DjPERtXcAP0SBu65/8PkzAXHRr/68pc= \
  --add-root $STATE/payload --indirect >/dev/null && ls $STATE/payload/bootcode.bin"
# The image goes in under a temporary name and is renamed into place with its sum,
# so the server never offers a half-copied image.
scp "${OPTS[@]}" "$IMG" "root@$RIG:$STATE/http/.golden.img.zst.part"
meta="$(printf '{"rev": "%s", "image": "%s", "sha256": "%s", "payload": "%s", "seeded_at": %s}' \
  "$rev" "$name" "$want" "$PAYLOAD" "$(date +%s)")"
"${SSH[@]}" "cd $STATE/http && echo '$want  golden.img.zst' >.golden.sha256.part \
  && echo '$meta' >.golden.meta.json.part \
  && echo '$want  .golden.img.zst.part' | sha256sum -c --quiet \
  && mv .golden.img.zst.part golden.img.zst && mv .golden.sha256.part golden.img.zst.sha256 \
  && mv .golden.meta.json.part golden.meta.json \
  && chmod 0644 golden.img.zst golden.img.zst.sha256 golden.meta.json \
  && systemctl restart hitl-bridge-netboot hitl-bridge-recovery-http \
  && systemctl is-active hitl-bridge-netboot hitl-bridge-recovery-http"
echo "seeded $RIG: payload $PAYLOAD, golden $name ($want, rev $rev)"
