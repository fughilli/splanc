#!/usr/bin/env bash
# Board check for the mesh group broker (job 2 step 1; .github/workflows/hitl.yaml job
# mesh_group_check, label `hitl-mesh-group-check`, PR class: coordinator 2027-01-02). Not part of any gate.
#
# Run A: three short three-C6 mesh tests through ONE broker group (one booking): the
#   middle one is made to crash mid-test (serve --force-crash), so its group must get a
#   full reset and the next test must still pass on it.
# Run B: the same three tests, each booking its own group as today, one after another
#   (one mesh hold at a time).
# Both runs: no retries, so each verdict is the test's own. The broker's hand-over times
# and both runs' wall and reserve-wait minutes go to $OUT/summary.json.
set -uo pipefail
OUT=${OUT:-$RUNNER_TEMP/mesh-group-check}
mkdir -p "$OUT"
TESTS=(
  //pi/hitl/harness:mesh_agent_tools
  //pi/hitl/harness:mesh_ble_relay
  //pi/hitl/harness:mesh_scene
)
CRASH=//pi/hitl/harness:mesh_ble_relay
export HITL_PRIORITY=pr-ci HITL_BACKOFF=0
# rig 4: ac58's #2772 P4 hold (one agent mesh hold per rig, main 16:30Z).
export HITL_EXCLUDE_HOSTS=${HITL_EXCLUDE_HOSTS:-hitl-rig-3,hitl-rig-4}
export HITL_DEADLINE=$(($(date +%s) + 150 * 60))

run_set() { # $1 = label, rest = extra bazel flags
  local label=$1
  shift
  local t0
  t0=$(date +%s)
  bazel test "${TESTS[@]}" -c opt \
    --experimental_worker_for_repo_fetching=off --loading_phase_threads=1 \
    --disk_cache="$HOME/.cache/bazel-disk" --test_output=all \
    --flaky_test_attempts=1 --test_timeout=-1,-1,-1,7200 \
    --test_env=HITL_PRIORITY --test_env=HITL_BACKOFF --test_env=HITL_DEADLINE \
    --test_env=HITL_HOLD_MAX --test_env=HITL_SERVERS --test_env=HITL_WIFI_SSID \
    --test_env=HITL_WIFI_PASS --test_env=HITL_OWNER --test_env=HITL_SERIAL_LOG_DIR \
    --test_env=HITL_EXCLUDE_HOSTS --test_env=GITHUB_SHA \
    --build_event_json_file="$OUT/bep-$label.json" "$@" >"$OUT/bazel-$label.log" 2>&1
  local rc=$?
  echo "$label $rc $t0 $(date +%s)" >>"$OUT/runs.txt"
  for t in "${TESTS[@]}"; do
    p=${t#//}
    p=${p/://}
    cp -f "bazel-testlogs/$p/test.log" "$OUT/$label-$(basename "$p").log" 2>/dev/null || true
  done
  return 0
}

# Build first, so neither run's wall time includes the build.
bazel build "${TESTS[@]}" -c opt --experimental_worker_for_repo_fetching=off \
  --loading_phase_threads=1 --disk_cache="$HOME/.cache/bazel-disk" >"$OUT/build.log" 2>&1 || {
  tail -n 40 "$OUT/build.log"
  exit 1
}

# --- Run A: one group -------------------------------------------------------------------
sock="$RUNNER_TEMP/mesh-broker.sock"
expect="$OUT/expect.txt"
# Longest first is the broker's order: this makes it agent_tools, ble_relay (crash), scene.
printf '%s 300\n%s 200\n%s 100\n' "${TESTS[0]}" "${TESTS[1]}" "${TESTS[2]}" >"$expect"
(cd pi/hitl/harness && exec python3 mesh_group_broker.py serve --socket "$sock" --groups 1 \
  --exact --priority pr-ci --expect "$expect" --rebook-min 25 --max-hold-min 30 \
  --force-crash "$CRASH=60") >"$OUT/broker.log" 2>&1 &
bpid=$!
for _ in $(seq 1 30); do [ -S "$sock" ] && break; sleep 1; done
[ -S "$sock" ] || { cat "$OUT/broker.log"; exit 1; }
export HITL_MESH_BROKER="$sock"
run_set grouped --test_env=HITL_MESH_BROKER --sandbox_writable_path="$RUNNER_TEMP" \
  --local_test_jobs=3 --jobs=3
(cd pi/hitl/harness && python3 mesh_group_broker.py status --socket "$sock") >"$OUT/broker-status.json" || true
(cd pi/hitl/harness && python3 mesh_group_broker.py stop --socket "$sock") >/dev/null 2>&1 || kill "$bpid"
timeout 300 tail --pid="$bpid" -f /dev/null || kill -9 "$bpid"
unset HITL_MESH_BROKER

# --- Run B: each test books its own group, one at a time --------------------------------
run_set separate --local_test_jobs=1 --jobs=1

python3 pi/hitl/ci/mesh_group_check_summary.py "$OUT" | tee "$OUT/summary.txt"
