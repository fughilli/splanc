#!/usr/bin/env bash
# One deploy key per rig host (PR-47, RISK-14), moved over without locking a host out.
#
#   rig-keys.sh new HOST          make HOST's key: pi/secrets/deploy_key.HOST (this machine only)
#   rig-keys.sh status HOST       which root keys HOST accepts (fingerprints)
#   rig-keys.sh add HOST          HOST also accepts its own key; nothing is removed
#   rig-keys.sh check HOST        prove HOST's sshd lets its own key in, and refuses a stranger's
#   rig-keys.sh drop-shared HOST  remove every other key from /root/.ssh/authorized_keys
#   rig-keys.sh undo HOST         put back the authorized_keys from before the last change
#
# Order per host: new, add, check, deploy with SBC_DEPLOY_PUBKEY_FILE=…/deploy_key.HOST.pub
# (the system's own key list comes from there, /etc/ssh/authorized_keys.d/root), check,
# drop-shared, check.
#
# `check` logs in to the host's own sshd over its loopback (127.0.0.1 through a first
# login). The tailnet name is no proof: Tailscale SSH answers there and asks for no key.
# Private keys never leave this machine and are never printed.
set -euo pipefail

WS="${BUILD_WORKSPACE_DIRECTORY:-$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)}"
DIR="${RIG_KEYS_DIR:-$WS/pi/secrets}"
LOGIN="${RIG_KEYS_LOGIN:-root}"                     # overridden by the test's own sshd
PORT="${RIG_KEYS_PORT:-22}"
AUTH="${RIG_KEYS_AUTH:-/root/.ssh/authorized_keys}" # the list this script edits
SYSTEM_AUTH="${RIG_KEYS_SYSTEM_AUTH:-/etc/ssh/authorized_keys.d/root}" # the system config's

die() { echo "rig-keys: $*" >&2; exit 1; }
[ $# -eq 2 ] || { sed -n '2,19p' "$0"; exit 2; }
CMD=$1 HOST=$2
[[ "$HOST" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || die "not a host name: $HOST"
KEY="$DIR/deploy_key.${HOST%%.*}"

OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes -p "$PORT")
first_login=("${OPTS[@]}")
[ -f "$DIR/deploy_key" ] && first_login+=(-i "$DIR/deploy_key")
[ -f "$KEY" ] && first_login+=(-i "$KEY")
on_host() { ssh "${first_login[@]}" "$LOGIN@$HOST" "$@"; }

# Log in to the host's own sshd with one key only. The host key was not seen on
# 127.0.0.1 before, so it is not checked; the hop to the host itself is.
with_key() {
  local proxy
  printf -v proxy '%q ' ssh "${first_login[@]}" -W "127.0.0.1:$PORT" "$LOGIN@$HOST"
  ssh -v -F /dev/null -o BatchMode=yes -o ConnectTimeout=20 -o IdentitiesOnly=yes -o IdentityAgent=none \
    -o PreferredAuthentications=publickey -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o ProxyCommand="$proxy" -i "$1" -p "$PORT" "$LOGIN@127.0.0.1" true 2>&1
}

# check [again]: "again" skips the stranger's key, whose refusals sshd counts against
# 127.0.0.1 (PerSourcePenalties) until it stops answering there for a while.
check() {
  [ -f "$KEY" ] || die "no key for $HOST here ($KEY): run 'new' first"
  local tmp out
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" RETURN
  out=$(with_key "$KEY") && grep -q 'using "publickey"' <<<"$out" ||
    { grep -E 'Permission denied|refused|timed out|Could not' <<<"$out" >&2 || true
      echo "rig-keys: $HOST does NOT accept its own key" >&2; return 1; }
  [ "${1:-}" != again ] || { echo "$HOST: its own key still works"; return 0; }
  ssh-keygen -q -t ed25519 -N "" -f "$tmp/stranger"
  out=$(with_key "$tmp/stranger") &&
    { echo "rig-keys: $HOST let an unknown key in: this check proves nothing there" >&2; return 1; }
  grep -q 'Permission denied' <<<"$out" ||
    { echo "rig-keys: the unknown key was not refused but failed otherwise; not proven" >&2; return 1; }
  echo "$HOST: its own key works, an unknown key is refused"
}

case "$CMD" in
  new)
    [ ! -e "$KEY" ] || die "$KEY exists; not replacing it"
    mkdir -p "$DIR"
    (umask 077 && ssh-keygen -q -t ed25519 -N "" -C "deploy-${HOST%%.*}" -f "$KEY")
    ssh-keygen -lf "$KEY.pub"
    ;;
  status)
    on_host "for f in '$AUTH' '$SYSTEM_AUTH'; do [ -s \"\$f\" ] && echo \"\$f\" && ssh-keygen -lf \"\$f\"; done; true"
    [ -f "$KEY.pub" ] && echo "its own key: $(ssh-keygen -lf "$KEY.pub")"
    ;;
  add)
    [ -f "$KEY.pub" ] || die "no key for $HOST here: run 'new' first"
    # Written beside the file and moved over it, so the list is never half written.
    on_host "set -eu; f='$AUTH'; umask 077; mkdir -p \"\$(dirname \"\$f\")\"; touch \"\$f\"
      k=\$(cat); grep -qxF \"\$k\" \"\$f\" && { echo already there; exit 0; }
      cp -p \"\$f\" \"\$f.before\"; { cat \"\$f\"; echo; echo \"\$k\"; } | sed '/^\$/d' > \"\$f.new\"; mv \"\$f.new\" \"\$f\"; echo added" <"$KEY.pub"
    ;;
  check) check ;;
  drop-shared)
    check || die "not removing anything"
    on_host "set -eu; f='$AUTH'; umask 077; k=\$(cat); grep -qxF \"\$k\" \"\$f\" || { echo 'its own key is not in this list; not removing anything' >&2; exit 1; }
      cp -p \"\$f\" \"\$f.before\"; echo \"\$k\" > \"\$f.new\"; mv \"\$f.new\" \"\$f\"" <"$KEY.pub"
    if ! check again; then
      on_host "mv '$AUTH.before' '$AUTH'" && die "put the old list back"
      die "could not put the old list back: use the host's other way in"
    fi
    others=$(on_host "cat '$SYSTEM_AUTH' 2>/dev/null || true" | awk 'NF {print $1, $2}' | grep -vxF "$(awk '{print $1, $2}' "$KEY.pub")" || true)
    [ -z "$others" ] || echo "NOTE: $HOST's system config still lists $(($(wc -l <<<"$others"))) other key(s): deploy it with SBC_DEPLOY_PUBKEY_FILE=$KEY.pub"
    ;;
  undo) on_host "f='$AUTH'; [ -f \"\$f.before\" ] || { echo 'nothing to undo' >&2; exit 1; }; mv \"\$f.before\" \"\$f\"; echo restored" ;;
  *) die "unknown command: $CMD" ;;
esac
