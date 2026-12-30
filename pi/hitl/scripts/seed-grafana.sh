#!/usr/bin/env bash
# Seed the Grafana Cloud credentials onto a HITL rig and (re)start Alloy. Needed
# to wire a rig to Grafana Cloud, and again after a reflash (which wipes
# /var/lib, including /var/lib/hitl/grafana.env). The env file lives gitignored
# under pi/secrets/, alongside the deploy SSH key.
#
#   bazel run //pi/hitl:seed_grafana [-- host]   # default hitl-rig.local
#
# pi/secrets/grafana.env must define the fleet-shared creds (see
# observability/alloy.nix). It is the SAME file for every rig — the per-rig
# `rig` label (HITL_RIG) is injected by the NixOS module from the hostname, so
# it is not part of this file:
#   GRAFANA_CLOUD_PROM_URL=https://prometheus-prod-NN-REGION.grafana.net/api/prom/push
#   GRAFANA_CLOUD_PROM_USER=<numeric metrics instance id>
#   GRAFANA_CLOUD_PROM_KEY=<access-policy token, metrics:write>
set -euo pipefail

HOST="${1:-hitl-rig.local}"
# Under `bazel run`, secrets live in the operator's checkout ($BUILD_WORKSPACE_DIRECTORY);
# run directly and we fall back to the repo root relative to this script.
WS="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)}"
SECRETS="$WS/pi/secrets"
ENV_FILE="$SECRETS/grafana.env"
# The host's own key (rig-keys.sh) when it has one, and the shared one until every host does.
KEYS=()
for k in "$WS/pi/secrets/deploy_key.${HOST%%.*}" "$WS/pi/secrets/deploy_key"; do
  [ -f "$k" ] && KEYS+=(-i "$k")
done

[ -f "$ENV_FILE" ]   || { echo "missing $ENV_FILE (create it — see this script's header)" >&2; exit 1; }
[ ${#KEYS[@]} -gt 0 ] || { echo "missing $SECRETS/deploy_key (run: bazel run //pi/hitl:hitl.keys -- init)" >&2; exit 1; }

# Fail loudly if a required key is absent rather than shipping a half-config that
# makes Alloy crash-loop on the rig.
for k in GRAFANA_CLOUD_PROM_URL GRAFANA_CLOUD_PROM_USER GRAFANA_CLOUD_PROM_KEY; do
  grep -q "^${k}=" "$ENV_FILE" || { echo "$ENV_FILE is missing ${k}=" >&2; exit 1; }
done

SSH=(ssh "${KEYS[@]}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new)

echo "seeding grafana creds -> root@$HOST:/var/lib/hitl/grafana.env"
"${SSH[@]}" "root@$HOST" 'install -d -m755 /var/lib/hitl'
scp "${KEYS[@]}" -o IdentitiesOnly=yes "$ENV_FILE" "root@$HOST:/var/lib/hitl/grafana.env"
"${SSH[@]}" "root@$HOST" '
  chmod 600 /var/lib/hitl/grafana.env
  if [ "$(uname -s)" = Darwin ]; then
    # The Mac (observability/alloy-darwin.nix): a launchd daemon whose wrapper
    # idles until this file exists; kickstart it now that it does.
    launchctl kickstart -k system/org.nixos.hitl-alloy
    launchctl print system/org.nixos.hitl-alloy | grep -E "state|pid" | head -3
  else
    # Linux rigs: the unit is gated on this file via ConditionPathExists; restart
    # picks it up now that it exists (start if it was never running).
    systemctl restart hitl-alloy.service 2>/dev/null || systemctl start hitl-alloy.service
    systemctl --no-pager --lines=0 status hitl-alloy.service | head -3
  fi'
echo "done."
