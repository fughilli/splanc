#!/bin/sh
# A fake `podman` for restart_survival_test: no containers, just enough state for
# hitl-reserved's podman runner to start, inspect (re-adopt), list and remove an
# environment. Each "container" is a file $FAKE_PODMAN_STATE/c.<name> holding its
# hitl.unit label; every call is appended to $FAKE_PODMAN_STATE/calls.log.
st="${FAKE_PODMAN_STATE:?FAKE_PODMAN_STATE unset}"
echo "$*" >>"$st/calls.log"
cmd="$1"
shift
last() { for a; do :; done; printf '%s' "$a"; }
case "$cmd" in
rm)
	rm -f "$st/c.$(last "$@")"
	;;
run)
	name="" unit=""
	while [ $# -gt 0 ]; do
		case "$1" in
		--name) name="$2" && shift ;;
		--label) case "$2" in hitl.unit=*) unit="${2#hitl.unit=}" ;; esac && shift ;;
		esac
		shift
	done
	printf '%s\n' "$unit" >"$st/c.$name"
	echo "fake-$name"
	;;
inspect)
	name="$(last "$@")"
	if [ -f "$st/c.$name" ]; then
		echo "true $(cat "$st/c.$name")"
	else
		echo "Error: no container with name or ID \"$name\" found" >&2
		exit 125
	fi
	;;
ps)
	for f in "$st"/c.*; do
		[ -e "$f" ] && echo "${f##*/c.}"
	done
	;;
esac
exit 0
