#!/bin/sh
# Install a pinned pyrite `sim` for the optional sim lane (.github/workflows/hitl-sim.yaml),
# checked against its published sha256, and sign it in without a browser.
#
#   install_sim.sh <bin-dir>
#
# Downloads the same file https://simantic.com/install fetches (through Simantic's
# get-release service, which hands out a short-lived signed URL; no account needed to
# download), but at the version and checksum pinned below instead of `latest`, and
# never runs a downloaded script. To move to a new sim: `sim versions`, or the
# installer's manifest, gives the version and its sim-linux-x64 sha256.
#
# Sign-in: sim reads ~/.sim_id (EMAIL= and API_KEY= lines, what `sim auth` writes; the
# backend checks the key against the email). With SIMANTIC_EMAIL and SIMANTIC_TOKEN
# both set, this writes that file, mode 0600. Neither value is ever printed.
set -eu

SIM_VERSION=0.11.10
SIM_SHA256_LINUX_X64=510c24ac34b789927cd4a71c10a4c46ec20af899f24293a3ce7af160d90bff02
API_BASE=https://drjdhqfvrttolueolzif.supabase.co/functions/v1

bin_dir=${1:?usage: install_sim.sh <bin-dir>}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo "install_sim.sh: sim $SIM_VERSION is pinned for Linux x86_64 only" >&2; exit 1 ;;
esac

path="pyrite/$SIM_VERSION/sim-$SIM_VERSION-linux-x64"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --proto '=https' --tlsv1.2 -fsS "$API_BASE/get-release?path=$path" -o "$tmp/signed.json"
url=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["url"])' "$tmp/signed.json")
case "$url" in https://*) ;; *) echo "install_sim.sh: get-release gave no https URL" >&2; exit 1 ;; esac
curl --proto '=https' --tlsv1.2 -fsSL "$url" -o "$tmp/sim"
got=$(sha256sum "$tmp/sim" | cut -d' ' -f1)
if [ "$got" != "$SIM_SHA256_LINUX_X64" ]; then
  echo "install_sim.sh: sha256 mismatch for sim $SIM_VERSION (got $got)" >&2
  exit 1
fi
mkdir -p "$bin_dir"
install -m 0755 "$tmp/sim" "$bin_dir/sim"
echo "installed sim $SIM_VERSION (sha256 verified) to $bin_dir/sim"

if [ -n "${SIMANTIC_EMAIL:-}" ] && [ -n "${SIMANTIC_TOKEN:-}" ]; then
  (umask 077 && printf 'EMAIL=%s\nAPI_KEY=%s\n' "$SIMANTIC_EMAIL" "$SIMANTIC_TOKEN" > "$HOME/.sim_id")
  echo "wrote ~/.sim_id from SIMANTIC_EMAIL and SIMANTIC_TOKEN"
fi
