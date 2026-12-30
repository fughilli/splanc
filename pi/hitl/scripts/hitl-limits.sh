#!/usr/bin/env bash
# hitl-limits.sh — show or change a rig's reservation concurrency limits LIVE, with
# no daemon restart (hitl-reserve PUT /admin/limits). Scale-up admits queued work at
# once; scale-down never stops a running reservation (admission just pauses until
# usage is under the new cap). Changes persist on the rig (/var/lib/hitl/limits.json)
# and win over the nix defaults (hitl.maxConcurrent*) until --reset.
#
#   hitl-limits.sh hitl-rig-4                                   # show limits + usage
#   hitl-limits.sh hitl-rig-4 --set max=6,esp32p4-c6=2 --reason "P4s bookable"
#   hitl-limits.sh hitl-rig-4 --set esp32c6=3                   # one class; 0 removes a cap
#   hitl-limits.sh hitl-rig-4 --reset                           # back to the nix defaults
#   hitl-limits.sh all                                          # show every rig
#
# The admin token is read from the rig over ssh (root, /var/lib/hitl/admin-token;
# the daemon creates it on first start) unless $HITL_ADMIN_TOKEN is set. ssh uses
# the host's own pi/secrets/deploy_key.HOST and the shared pi/secrets/deploy_key when
# present, else your default ssh identity.
set -euo pipefail

RIGS_ALL=(hitl-rig-1 hitl-rig-2 hitl-rig-3 hitl-rig-4 hitl-rig-5 hitl-rig-mac-2)
PORT="${HITL_PORT:-8087}"
HOST=""; SET=""; RESET=0; REASON=""; REPLACE=false
while [ $# -gt 0 ]; do
  case "$1" in
    --set) SET="$2"; shift 2;;
    --reset) RESET=1; shift;;
    --reason) REASON="$2"; shift 2;;
    --replace) REPLACE=true; shift;;
    -h|--help) sed -n '2,17p' "$0"; exit 0;;
    --*) echo "unknown flag: $1" >&2; exit 2;;
    *) HOST="$1"; shift;;
  esac
done
[ -n "$HOST" ] || { sed -n '2,17p' "$0" >&2; exit 2; }

SHOW_PY='
import json, sys
rig = sys.argv[1]
l = json.load(sys.stdin)
u = l["usage"]
def cap(n):
    return "unlimited" if n == 0 else str(n)
src = l["source"]
if l.get("set_at"):
    src += ", set %s by %s" % (l["set_at"][:16], l.get("set_by", ""))
if l.get("reason"):
    src += " (%s)" % l["reason"]
print("%s: host cap %s, %d units active, %d queued  [%s]" % (rig, cap(l["max_concurrent"]), u["active_units"], u["queued"], src))
for c in sorted(set(l["per_class"]) | set(u["units_by_class"])):
    print("  %-16s cap %-3s active %d/%d units" % (c, l["per_class"].get(c, "-"), u["active_by_class"].get(c, 0), u["units_by_class"].get(c, 0)))
d = l.get("defaults") or {}
if l["source"] == "admin":
    print("  (nix defaults: host %s, per class %s; --reset returns to them)" % (cap(d.get("max_concurrent", 0)), d.get("per_class")))
sg = l.get("suggested")
if sg:  # hitl-reserve #36: advisory only, never applied
    print("  suggested host cap %s (%s; target %s): %s" % (sg["max_concurrent"], sg["mode"], sg["target"], (sg.get("reasons") or [""])[0]))
    for s in sg.get("signals") or []:
        if s["status"] in ("stress", "watch"):
            print("    %-12s %s: %s" % (s["name"], s["status"], s["detail"]))
'
show() { # $1 = rig
  local body
  body=$(curl -fsS -m 10 "http://$1:$PORT/limits" 2>/dev/null) || return 1
  printf '%s' "$body" | python3 -c "$SHOW_PY" "$1"
}

if [ "$HOST" = all ]; then
  for r in "${RIGS_ALL[@]}"; do show "$r" || echo "$r: unreachable"; done
  exit 0
fi
if [ -z "$SET" ] && [ "$RESET" = 0 ]; then show "$HOST"; exit 0; fi

TOKEN="${HITL_ADMIN_TOKEN:-}"
if [ -z "$TOKEN" ]; then
  WS="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel 2>/dev/null || pwd)}"
  SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
  for k in "$WS/pi/secrets/deploy_key.${HOST%%.*}" "$WS/pi/secrets/deploy_key"; do
    [ -f "$k" ] && SSH+=(-i "$k" -o IdentitiesOnly=yes)
  done
  TOKEN="$("${SSH[@]}" "root@$HOST" 'cat /var/lib/hitl/admin-token')"
fi
[ -n "$TOKEN" ] || { echo "no admin token for $HOST" >&2; exit 1; }

if [ "$RESET" = 1 ]; then
  METHOD=DELETE; BODY=""
else
  METHOD=PUT
  BODY="$(python3 - "$SET" "$REASON" "$REPLACE" <<'PY'
import json, sys
spec, reason, replace = sys.argv[1], sys.argv[2], sys.argv[3] == "true"
req = {"per_class": {}}
for kv in filter(None, (x.strip() for x in spec.split(","))):
    k, _, v = kv.partition("=")
    if not v.strip().isdigit():
        sys.exit(f"--set {kv!r}: want KEY=N (N >= 0)")
    if k.strip() in ("max", "host", "max_concurrent"):
        req["max_concurrent"] = int(v)
    else:
        req["per_class"][k.strip()] = int(v)
if not req["per_class"]:
    del req["per_class"]
if reason:
    req["reason"] = reason
if replace:
    req["replace"] = True
print(json.dumps(req))
PY
)"
fi
curl -fsS -m 30 -X "$METHOD" -H "Authorization: Bearer $TOKEN" -H "X-HITL-Actor: ${USER:-hitl-limits}" \
  -H 'Content-Type: application/json' ${BODY:+--data "$BODY"} "http://$HOST:$PORT/admin/limits" >/dev/null
show "$HOST"
