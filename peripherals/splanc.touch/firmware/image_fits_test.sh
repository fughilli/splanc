#!/bin/sh
# splanc.touch images: the bootloader fits its 1 KB BOOT section, the app fits APPCODE after
# it (15 KB), and the end-of-line image is the two at their addresses (app at 0x400).
set -eu
boot=$(wc -c < "$1"); app=$(wc -c < "$2"); eol=$(wc -c < "$3")
echo "bootloader $boot B (max 1024), app $app B (max 15360), eol $eol B"
test "$boot" -gt 0 && test "$boot" -le 1024
test "$app" -gt 0 && test "$app" -le 15360
test "$eol" -eq $((1024 + app))
head -c "$boot" "$3" | cmp - "$1"
tail -c "$app" "$3" | cmp - "$2"
