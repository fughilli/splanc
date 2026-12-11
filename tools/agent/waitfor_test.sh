#!/usr/bin/env bash
# Tests for tools/agent/waitfor.
set -u
W=${WAITFOR:-$(dirname "$0")/waitfor}
T=${TEST_TMPDIR:-$(mktemp -d)}
fails=0
expect(){ local want=$1 name=$2; shift 2; "$@" >"$T/out" 2>&1; local rc=$?
  if [ "$rc" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: rc=$rc want $want"; cat "$T/out"; fails=$((fails+1)); fi; }

expect 64 "timeout is required"       "$W" --ok true --fail never
expect 64 "fail is required"          "$W" --timeout 5s --ok true
expect 64 "pgrep -f refused"          "$W" --timeout 5s --ok true --fail '! pgrep -f job'
expect 64 "over 12h refused"          "$W" --timeout 13h --ok true --fail never
expect 0  "ok condition"              "$W" --timeout 5s --every 1s --ok true --fail never
expect 1  "fail condition"            "$W" --timeout 5s --every 1s --ok false --fail true
expect 2  "timeout"                   "$W" --timeout 2s --every 1s --ok false --fail never
expect 0  "quoting survives"          "$W" --timeout 5s --every 1s --ok 'grep -q "a b" <<<"x a b"' --fail never
sleep 1 & expect 0 "pid exit"         "$W" --timeout 10s --every 1s --pid $!
sleep 1 & expect 1 "producer died"    "$W" --timeout 10s --every 1s --ok false --fail never --while-pid $!
( sleep 1; touch "$T/done" ) & p=$!
expect 0 "producer finished the job"  "$W" --timeout 10s --every 1s --ok "test -e '$T/done'" --fail never --while-pid $p
"$W" --timeout 2s --every 1s --ok false --fail never --label lbl 2>&1 | tail -1 | grep -q '^waitfor\[lbl\]: TIMEOUT' \
  && echo "ok   final line names the outcome" || { echo "FAIL final line"; fails=$((fails+1)); }
[ "$fails" = 0 ] && echo PASS || { echo "$fails failure(s)"; exit 1; }
