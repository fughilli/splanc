"""Remote probes that infer the build-affecting SBC_* flags a RUNNING rig was built with.

Passed to sbc_application(running_caps_cmd = ...). sbc-deploy runs the probe on the
board over ssh ONLY when the running system predates the /etc/sbc/build-profile
record (nix/build-profile.nix), i.e. on the first deploy after that record landed.
From then on the record itself is authoritative. The probe prints KEY=VALUE lines in
the SAME normalized form the record uses, reading only closure-generated files
(systemd units, /etc/static links, NM's ensureProfiles output), and prints a key
only when the evidence for it is unambiguous.

This file holds plain string constants only: //pi/hitl/tests:test_running_caps
exec()s it in Python and runs each probe against fixture trees, with
$SBC_PROBE_ROOT prefixed to every path (unset on a real board).
"""

# Pi rigs (//pi/hitl:hitl, :hitl_pi3, :update). Evidence, from nix/hitl-app.nix:
#   SBC_AP_DONGLE        hitl-manager runs `--wifi-iface ap0` (else wlan0).
#   SBC_SERIALIZE_FLASH  hitl-manager mounts the /run/hitl-flash lock dir.
#   SBC_AP_LENIENT=0     the dhcp-broadcast dnsmasq drop-in is installed. Its absence
#                        is NOT reported as 1: images older than the knob lack it too.
#   SBC_AP_PMF           the hitl-ap NM profile carries pmf=2.
HITL_PI_RUNNING_CAPS = " ".join([
    'r="${SBC_PROBE_ROOT:-}";',
    'u="$r/etc/systemd/system/hitl-manager.service";',
    '[ -r "$u" ] || exit 0;',
    'if grep -q -- "--wifi-iface ap0" "$u"; then echo SBC_AP_DONGLE=1; else echo SBC_AP_DONGLE=0; fi;',
    'if grep -q -- "/run/hitl-flash:" "$u"; then echo SBC_SERIALIZE_FLASH=1; else echo SBC_SERIALIZE_FLASH=0; fi;',
    'if [ -e "$r/etc/NetworkManager/dnsmasq-shared.d/hitl-broadcast-dhcp.conf" ]; then echo SBC_AP_LENIENT=0; fi;',
    'c="$r/run/NetworkManager/system-connections/hitl-ap.nmconnection";',
    'if [ -r "$c" ]; then if grep -q "^pmf=2" "$c"; then echo SBC_AP_PMF=1; else echo SBC_AP_PMF=0; fi; fi',
])

# amd-rig (//pi/hitl:hitl_sdr). Evidence, from nix/hitl-amd-ap.nix (both knobs were
# born with the file, so a missing directive does mean the default/opt-out):
#   SBC_AP_REKEY    wpa_group_rekey=<s> in the hostapd conf amd-ap.service runs (else 0).
#   SBC_AP_LENIENT  dhcp-broadcast in the dnsmasq conf amd-ap-dnsmasq.service runs.
HITL_SDR_RUNNING_CAPS = " ".join([
    'r="${SBC_PROBE_ROOT:-}";',
    'h=$(grep -o "/nix/store/[^ ]*amd-ap-hostapd[.]conf" "$r/etc/systemd/system/amd-ap.service" 2>/dev/null | head -n1);',
    'd=$(grep -o "/nix/store/[^ ]*amd-ap-dnsmasq[.]conf" "$r/etc/systemd/system/amd-ap-dnsmasq.service" 2>/dev/null | head -n1);',
    'if [ -n "$h" ] && [ -r "$r$h" ]; then v=$(sed -n "s/^wpa_group_rekey=//p" "$r$h"); echo "SBC_AP_REKEY=${v:-0}"; fi;',
    'if [ -n "$d" ] && [ -r "$r$d" ]; then if grep -qx dhcp-broadcast "$r$d"; then echo SBC_AP_LENIENT=0; else echo SBC_AP_LENIENT=1; fi; fi',
])
