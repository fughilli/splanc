#!/usr/bin/env bash
# The release's checks of the C6 updater (the loader the app writes onto lamps in use, #1989,
# docs/design/ota.md), shared by release.yaml and every PR's firmware job, so that a change of
# the app's or the updater's build shows up in its PR and not at the tag.
#
#   updater_release_check.sh fetch           the published loader before this one, exactly as
#                                            published, into _return/ (never rebuilt)
#   updater_release_check.sh build [flags]   the updater in the bundle just built is built like
#                                            the app and like the published pair; flags: extra
#                                            options of that build (its disk cache)
#   updater_release_check.sh package <dir>   the three packages of a release, signed with the
#                                            TEST key, packed and read back into <dir>
#
# From the repository's root, after `bazel build -c opt
# //firmware/player_app:esp32c6_ota_flashbundle //firmware/ota:ota_sign`.
set -euo pipefail

NEW=bazel-bin/firmware/player_app/esp32c6_ota_flashbundle.tar
TMP="${RUNNER_TEMP:-$(mktemp -d)}"

pin() { python3 -c 'import json,sys; print(json.load(open("firmware/ota/loader_return.json"))[sys.argv[1]])' "$1"; }
old() { echo "_return/$(pin bundle)"; }

fetch() {
  mkdir -p _return
  curl -fsSL --retry 5 --retry-all-errors -o "$(old)" \
    "https://github.com/${GITHUB_REPOSITORY}/releases/download/firmware-v$(pin version)/$(pin bundle)"
}

build() {
  # Asked through the bundle: on their own, the programs are looked up for the runner,
  # not for the C6, and Bazel refuses.
  link() {
    bazel aquery -c opt "${@:3}" --include_param_files --output=jsonproto \
      "mnemonic('CppLink', outputs('.*/firmware/$1', deps(//firmware/player_app:esp32c6_ota_flashbundle)))" \
      > "$TMP/$2"
  }
  link loader/loader_netstack loader-link.json "$@"
  link player_app/player_app_netstack app-link.json "$@"
  local sdk
  sdk=$(echo "$(bazel info output_base)"/external/*nix_pkg~arduino_esp32/sdk/esp32c6)
  python3 tools/loader_build_check.py \
    --loader "$NEW@esp32c6_loader.bin" --app "$NEW@esp32c6_netstack.bin" \
    --ref "$(old)@esp32c6_loader.bin" --ref "$(old)@esp32c6_netstack.bin" \
    --loader-link "$TMP/loader-link.json" --app-link "$TMP/app-link.json" \
    --sdkconfig "$sdk/sdkconfig" \
    --sdkconfig-h "qio_qspi=$sdk/qio_qspi/include/sdkconfig.h" \
    --sdkconfig-h "dio_qspi=$sdk/dio_qspi/include/sdkconfig.h"
}

package() {
  # The version the updater was built with (a PR's checkout has no tags: 0.0.1).
  local version
  version=$(PYTHONPATH=tools python3 - "$NEW" <<'PY'
import struct
import sys

import ota_release as r

members, manifest = r.read_bundle(sys.argv[1])
v = struct.unpack_from("<4sHBBII", r.loader_of(manifest, members), r.MARKER_OFFSET)[4]
print(f"{v // 1000000}.{v // 1000 % 1000}.{v % 1000}")
PY
  )
  OTA_SIGNING_KEY=$(grep -v '^#' firmware/ota/keys/test.key | tr -d '\n') \
    python3 tools/ota_release.py --bundle "$NEW" --version "$version" \
    --signer bazel-bin/firmware/ota/ota_sign --pubkey firmware/ota/keys/test.pub \
    --loader-return-bundle "$(old)" --out-dir "$1" --test-packages
}

case "${1:-}" in
  fetch) fetch ;;
  build) build "${@:2}" ;;
  package) package "${2:?an output folder}" ;;
  *)
    echo "usage: $0 fetch | build [bazel flags] | package <dir>" >&2
    exit 2
    ;;
esac
