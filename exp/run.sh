#!/bin/bash
# exp only: rerun both simulator tickets on the pinned sim, and read what its docs say on several chips.
set -u
d=$(mktemp -d); tar -xf exp/simprobe_flashbundle.tar -C "$d"; ls "$d"
$HITL_PYRITE_ESPTOOL --chip esp32c6 merge-bin --pad-to-size 4MB -o "$d/merged.bin" 0x0 $d/esp32c6_bootloader.bin 0x8000 $d/partitions_default.bin 0xe000 $d/boot_app0.bin 0x10000 $d/esp32c6.bin >/dev/null || exit 1
sha256sum "$PYRITE_SIM"; $PYRITE_SIM --version
t(){ printf "$2" > "$d/k.board"; echo "=== $1"; cat "$d/k.board"
  $PYRITE_SIM ESP32-C6 check --elf "$d/merged.bin" --board "$d/k.board" > "$d/c" 2>&1; r=$?; grep -v '"event":"usage"' "$d/c" | tail -8; echo "check exit $r"
  timeout 180 $PYRITE_SIM ESP32-C6 run --elf "$d/merged.bin" --board "$d/k.board" --ascii --timeout 1.2 > "$d/o" 2>&1; echo "run exit $?"; grep -aE 'LOCK|FLASH|rror|gnor|kip|nknown|arn' "$d/o" | head -6; }
t none 'flashdev:\n    jedecId: 0x464016\n'
t keys 'flashdev:\n    jedecId: 0x464016\n    sector_erase_ns: 15ms\n    page_program_ns: 1500us\n'
t misspelt 'flashdev:\n    jedecId: 0x464016\n    no_such_key: 1\n'
t wrongname 'flashdevice:\n    sector_erase_ns: 15ms\n'
t part 'nor: SPI.GigaDevice_GD25WB256E @ spi1\n    sector_erase_ns: 15ms\n'
o=$HITL_PYRITE_LOGDIR/probe; mkdir -p "$o"
for c in "--help" "docs" "docs guide" "docs changelog" "changelog" "versions" "docs --list" "help"; do timeout 60 $PYRITE_SIM $c < /dev/null > "$o/$(echo $c | tr -cd a-z).txt" 2>&1; done
find ~ "$RUNNER_TEMP" -name '*.md' -path '*sim*' -newer exp/run.sh 2>/dev/null | head; wc -l "$o"/*
mkdir -p "$o/d"; cp -r ~/.sim/docs/. "$o/d/"
