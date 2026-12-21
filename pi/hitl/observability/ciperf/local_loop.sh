#!/usr/bin/env bash
# Agent container only: publish the resgov build profiles (/home/claude/resgov/profiles)
# as ciperf-local*.json on the ciperf-data release, for the "Local (agent) Bazel builds"
# dashboard panels. A long-lived publisher (not a wait): it re-publishes when the profile
# index changes, checking every CIPERF_INTERVAL_S. Start it detached, once per container:
#   setsid nohup pi/hitl/observability/ciperf/local_loop.sh >/home/claude/ciperf-local.log 2>&1 &
# It exits at once if another copy runs. Stop it: kill "$(cat /home/claude/ciperf-local.pid)".
# Env: CIPERF_TOKEN_FILE (default /workspace/credentials/github_api_token.txt),
#      CIPERF_INTERVAL_S (default 1800).
set -u
here="$(cd "$(dirname "$0")" && pwd)"
token="${CIPERF_TOKEN_FILE:-/workspace/credentials/github_api_token.txt}"
interval="${CIPERF_INTERVAL_S:-1800}"
idx=/home/claude/resgov/profiles/index.json
pidf=/home/claude/ciperf-local.pid
if [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; then
  echo "already running (pid $(cat "$pidf"))"
  exit 0
fi
echo $$ >"$pidf"
last=""
while true; do
  m=$(stat -c %Y "$idx" 2>/dev/null || echo none)
  if [ "$m" != "$last" ]; then
    echo "$(date -u +%FT%TZ) publishing"
    python3 "$here/publish.py" local --upload --token-file "$token" && last="$m"
  fi
  sleep "$interval"
done
