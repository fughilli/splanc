#!/usr/bin/env bash
# Agent container only: publish the merge-train queue, landing ETAs and backtest
# (publish.py queue) to the landing-data release every LANDING_INTERVAL_S. The queue
# files (mergeq.txt, mergetrain.*) and the rigs' daemons are only reachable from here.
# A long-lived publisher, not a wait. Start it detached, once per container:
#   setsid nohup pi/hitl/observability/landing/local_loop.sh >/home/claude/landing-local.log 2>&1 &
# It exits at once if another copy runs. Stop it: kill "$(cat /home/claude/landing-local.pid)".
# Env: LANDING_TOKEN_FILE (default /workspace/credentials/github_api_token.txt),
#      LANDING_GRAFANA_TOKEN_FILE (default /workspace/credentials/grafana_local.token),
#      LANDING_INTERVAL_S (default 600).
set -u
here="$(cd "$(dirname "$0")" && pwd)"
token="${LANDING_TOKEN_FILE:-/workspace/credentials/github_api_token.txt}"
gtoken="${LANDING_GRAFANA_TOKEN_FILE:-/workspace/credentials/grafana_local.token}"
interval="${LANDING_INTERVAL_S:-600}"
pidf=/home/claude/landing-local.pid
if [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; then
  echo "already running (pid $(cat "$pidf"))"
  exit 0
fi
echo $$ >"$pidf"
while true; do
  echo "$(date -u +%FT%TZ) publishing"
  timeout 900 python3 "$here/publish.py" queue --upload --token-file "$token" --grafana-token-file "$gtoken" ||
    echo "$(date -u +%FT%TZ) publish failed (rc=$?)"
  sleep "$interval"
done
