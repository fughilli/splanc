#!/usr/bin/env bash
# Push dashboards/*.json to Grafana (.github/workflows/grafana-dashboards.yaml).
# check_sync.py runs this script on every PR that changes a dashboard, against a stand-in.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
if [ -z "${GRAFANA_URL:-}" ] || [ -z "${GRAFANA_TOKEN:-}" ]; then
  # Loud, not silent: a green no-op here meant dashboards (e.g. hitl-fleet)
  # never reached Grafana while every run looked fine.
  echo "::warning title=Grafana dashboards NOT synced::GRAFANA_URL/GRAFANA_TOKEN unset in the 'Grafana' environment; dashboards were not pushed."
  exit 0
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
shopt -s nullglob
for f in pi/hitl/observability/dashboards/*.json; do
  echo "==> syncing $f"
  # Keep a dashboard in the folder it already lives in: posting with the
  # default folder MOVES it, and a dashboard whose own permissions only
  # grant access through its folder then locks this service account out
  # (fx_bench dashboards, 2026-10-26). New dashboards go to the fx_bench
  # folder for fxbench-*, else GRAFANA_FOLDER_UID (empty = General).
  uid=$(jq -r '.uid // empty' "$f")
  folder="${GRAFANA_FOLDER_UID:-}"
  case "$(basename "$f")" in fxbench-*) folder="fxbench" ;; esac
  if [ -n "$uid" ]; then
    existing=$(curl -s -H "Authorization: Bearer ${GRAFANA_TOKEN}" \
      "${GRAFANA_URL%/}/api/dashboards/uid/${uid}" | jq -r '.meta.folderUid // empty' 2>/dev/null || true)
    if [ -n "$existing" ]; then folder="$existing"; fi
  fi
  echo "folder: ${folder:-General}"
  # Wrap the dashboard model into the /api/dashboards/db payload:
  #   - id:null so Grafana keys on the model's uid (create-or-update),
  #   - overwrite:true so a repeat push updates in place,
  #   - folderUid as resolved above.
  #   - __GITHUB_REPOSITORY__ becomes this repo (owner/name), for dashboards
  #     that read release assets (hitl-capacity), so no JSON names the owner.
  # In a file, not an argument: Linux limits one argument to 128 KiB, and
  # ram-attribution.json is over that ("Argument list too long").
  sed "s#__GITHUB_REPOSITORY__#${GITHUB_REPOSITORY}#g" "$f" | jq \
    --arg folder "$folder" \
    '{dashboard: (.id = null), overwrite: true, folderUid: $folder, message: "synced from repo by CI"}' \
    > "$tmp/payload.json"
  code=$(curl -s -o "$tmp/resp.json" -w '%{http_code}' \
    -H "Authorization: Bearer ${GRAFANA_TOKEN}" \
    -H "Content-Type: application/json" \
    -X POST "${GRAFANA_URL%/}/api/dashboards/db" \
    --data-binary "@$tmp/payload.json")
  echo "HTTP $code"; cat "$tmp/resp.json"; echo
  if [ "$code" != "200" ]; then
    echo "dashboard sync for $f failed (HTTP $code)" >&2
    exit 1
  fi
done
echo "All dashboards synced."
