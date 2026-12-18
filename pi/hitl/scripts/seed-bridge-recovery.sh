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
# Re-run to move the bridge to a newer known-good image. The services start (or
# restart) once both are in place. Data only: no rebuild or redeploy of the rig.
set -euo pipefail
RIG="${1:?rig host}"; PAYLOAD="${2:?payload store path}"; IMG="${3:?golden .img.zst}"
SUM="$IMG.sha256"
[ -f "$IMG" ] && [ -f "$SUM" ] || { echo "need $IMG and $SUM" >&2; exit 1; }
want="$(cut -d' ' -f1 "$SUM")"
got="$(sha256sum "$IMG" | cut -d' ' -f1)"
[ "$want" = "$got" ] || { echo "$IMG does not match $SUM" >&2; exit 1; }

SSH=(ssh -o BatchMode=yes "${SSH_OPTS[@]:-}" "root@$RIG")
STATE=/var/lib/hitl-bridge-recovery
"${SSH[@]}" "mkdir -p $STATE/http && nix-store -r '$PAYLOAD' \
  --option extra-substituters https://fugstudio.cachix.org \
  --option extra-trusted-public-keys fugstudio.cachix.org-1:aMsAK2MbgNI3DjPERtXcAP0SBu65/8PkzAXHRr/68pc= \
  --add-root $STATE/payload --indirect >/dev/null && ls $STATE/payload/bootcode.bin"
# The image goes in under a temporary name and is renamed into place with its sum,
# so the server never offers a half-copied image.
scp -o BatchMode=yes "${SSH_OPTS[@]:-}" "$IMG" "root@$RIG:$STATE/http/.golden.img.zst.part"
"${SSH[@]}" "cd $STATE/http && echo '$want  golden.img.zst' >.golden.sha256.part \
  && echo '$want  .golden.img.zst.part' | sha256sum -c --quiet \
  && mv .golden.img.zst.part golden.img.zst && mv .golden.sha256.part golden.img.zst.sha256 \
  && chmod 0644 golden.img.zst golden.img.zst.sha256 \
  && systemctl restart hitl-bridge-netboot hitl-bridge-recovery-http \
  && systemctl is-active hitl-bridge-netboot hitl-bridge-recovery-http"
echo "seeded $RIG: payload $PAYLOAD, golden $(basename "$IMG") ($want)"
