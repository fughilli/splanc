#!/bin/sh
# Fetch the C6 netstack flash bundle (AGPL: never commit it) into $HITL_BUNDLE_DIR (default ./bundles).
#   fetch_bundle.sh <pr-number|main>   prints the path of the .tar
# PR: the `esp32c6-flashbundle` artifact of the latest test.yaml run that has it (successful ones first) on that PR's head (fughilli/splanc). CI keeps it 3 days and only
#     heads built since the upload step landed have one: an older head fails with the reason.
# <run-id>: the artifact of that test.yaml run (e.g. the main run matching your checkout).
# main: the latest firmware release asset esp32c6-netstack-*.tar.
set -e
REPO=${SPLANC_UPSTREAM:-fughilli/splanc}
out=${HITL_BUNDLE_DIR:-bundles}/${1:?usage: fetch_bundle.sh <pr-number|main>}
rm -rf "$out"; mkdir -p "$out"
if [ "$1" = main ]; then
  tag=$(gh release list -R "$REPO" --limit 50 --json tagName -q '[.[]|select(.tagName|startswith("firmware-v"))][0].tagName')
  gh release download "$tag" -R "$REPO" -p 'esp32c6-netstack-*.tar' -D "$out" >&2
else
  case $1 in
    *[!0-9]*|'') echo "usage: fetch_bundle.sh <pr-number|run-id|main>" >&2; exit 1 ;;
  esac
  if [ ${#1} -gt 8 ]; then runs=$1; else
    sha=$(gh pr view "$1" -R "$REPO" --json headRefOid -q .headRefOid)
    # newest first, successful runs before failed ones: the bundle is built (and uploaded) before the jobs that can fail
    runs=$(gh run list -R "$REPO" -w test.yaml -c "$sha" --json databaseId,conclusion -q 'sort_by(.conclusion!="success")|.[].databaseId')
    [ -n "$runs" ] || { echo "no test.yaml run for PR $1 ($sha)" >&2; exit 1; }
  fi
  for run in $runs; do
    gh run download "$run" -R "$REPO" -n esp32c6-flashbundle -D "$out" 2>/dev/null && break
    run=
  done
  [ -n "$run" ] || { echo "no esp32c6-flashbundle artifact on the head's test.yaml runs (CI keeps it 3 days; heads from before the upload step have none)" >&2; exit 1; }
fi
# a PR that adds variants (workshop) ships several tars: the netstack one is the default
ls "$out"/esp32c6_netstack_flashbundle.tar 2>/dev/null || ls "$out"/*.tar
