#!/usr/bin/env bash
# The tests on a release's files are in the binaries bazel runs. A module left out of the crate
# or a renamed test would run nothing and still pass.
#   release_files_listed.sh <mesh_ffi_test> <release_files_test>
set -euo pipefail

listed() { # <binary> <test>...
  local bin=$1 have
  shift
  have=$("$bin" --list)
  for t in "$@"; do
    grep -qxF "$t: test" <<<"$have" || {
      echo "FAIL: $t is not in $bin"
      exit 1
    }
  done
}

listed "$1" \
  mesh_release_files::an_updated_lamp_is_still_in_its_mesh \
  mesh_release_files::a_damaged_mesh_record_does_not_stop_the_start
listed "$2" \
  a_start_on_the_files_keeps_everything \
  a_start_goes_on_with_a_damaged_file
