#!/usr/bin/env bash
# Seed the Tailscale auth key onto a HITL rig and bring it up. Needed after a
# reflash (which wipes /var/lib, including /var/lib/tailscale/authkey). The key
# and deploy SSH key both live gitignored under pi/secrets/.
#
#   bazel run //pi/hitl:seed_tailscale_authkey [-- host]   # default hitl-rig.local
set -euo pipefail

HOST="${1:-hitl-rig.local}"
# Under `bazel run`, secrets live in the operator's checkout ($BUILD_WORKSPACE_DIRECTORY);
# run directly and we fall back to the repo root relative to this script.
WS="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)}"
SECRETS="$WS/pi/secrets"
KEY="$SECRETS/tailscale-authkey"
# The host's own key (rig-keys.sh) when it has one, and the shared one until every host does.
KEYS=()
for k in "$WS/pi/secrets/deploy_key.${HOST%%.*}" "$WS/pi/secrets/deploy_key"; do
  [ -f "$k" ] && KEYS+=(-i "$k")
done

[ -f "$KEY" ]        || { echo "missing $KEY (mint one and save it here)" >&2; exit 1; }
[ ${#KEYS[@]} -gt 0 ] || { echo "missing $SECRETS/deploy_key (run: bazel run //pi/hitl:hitl.keys -- init)" >&2; exit 1; }

SSH=(ssh "${KEYS[@]}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new)

echo "seeding tailscale authkey -> root@$HOST:/var/lib/tailscale/authkey"
"${SSH[@]}" "root@$HOST" 'install -d -m700 /var/lib/tailscale'
scp "${KEYS[@]}" -o IdentitiesOnly=yes "$KEY" "root@$HOST:/var/lib/tailscale/authkey"
"${SSH[@]}" "root@$HOST" '
  chmod 600 /var/lib/tailscale/authkey
  # Autoconnect if not already logged in; harmless no-op if already up.
  systemctl restart tailscaled-autoconnect.service 2>/dev/null || \
    tailscale up --auth-key "file:/var/lib/tailscale/authkey" --ssh --hostname=hitl-rig
  tailscale status | head -1'
echo "done."
