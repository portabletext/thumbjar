#!/usr/bin/env bash
# Scratch cancel probe: not for merge.
#
# Polls the simulator's keyboard list and writes every change to <out>/keyboards.jsonl, one JSON line per
# change with `at` in milliseconds since the epoch on this host's clock, the clock out/device.log and the
# probe's own marks are on. The first read is always written, as the baseline the later lines are changes
# from. A key that is not in the plist is recorded as null, not as an error: before iOS adds the emoji
# keyboard AddingEmojiKeybordHandled is simply absent, and before the first boot the whole plist may be.
#
# The plist is read on the host, at the device's own data directory, so the poll can start before the boot
# and keep reading across the shutdown and reboot ios-boot.sh makes.
#
# `plutil -extract <key> json` fails on a plist holding <data> values, and .GlobalPreferences holds several,
# so each key is extracted as xml1 and converted to JSON in a second step.
#
# Usage: .github/scripts/keyboards-poll.sh <udid> <out>. Runs until it is killed.

# No `-e`: a read that fails is a null in the next line, not the end of the poll.
set -uo pipefail
[ $# -eq 2 ] || {
  echo "Usage: $0 <udid> <out>" >&2
  exit 2
}
udid=$1
out=$2
plist="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Preferences/.GlobalPreferences.plist"

mkdir -p "$out"

# How often the plist is read. The reads themselves take a few milliseconds, which the loop subtracts.
POLL_MS=500

now_ms() { perl -MTime::HiRes -e 'printf "%.0f", Time::HiRes::time() * 1000'; }
sleep_ms() { perl -e 'select undef, undef, undef, $ARGV[0] / 1000' "$1"; }

# One key as JSON, or `null` when the key, the file or its directory is missing.
#
# The two steps are kept apart so the two ways they fail stay apart. Only the extract failing means the key
# is not there, and only that is a null. A value that extracts but will not convert (`plutil -convert json`
# is picky about a plist whose root is a bare scalar) is recorded as the XML it extracted, as a JSON string,
# so a present key is never reported as an absent one.
read_key() {
  local xml value
  xml=$(plutil -extract "$1" xml1 -o - "$plist" 2> /dev/null) || {
    printf 'null'
    return
  }
  value=$(printf '%s' "$xml" | plutil -convert json -o - - 2> /dev/null) || value=''
  [ -n "$value" ] || value=$(printf '%s' "$xml" | jq -Rsc .)
  printf '%s' "$value"
}

previous=''
while :; do
  at=$(now_ms)
  state=$(jq -cn \
    --argjson keyboards "$(read_key AppleKeyboards)" \
    --argjson handled "$(read_key AddingEmojiKeybordHandled)" \
    '{AppleKeyboards: $keyboards, AddingEmojiKeybordHandled: $handled}' 2> /dev/null)
  if [ -n "$state" ] && [ "$state" != "$previous" ]; then
    jq -cn --argjson at "$at" --argjson state "$state" '{at: $at} + $state' >> "$out/keyboards.jsonl"
    previous=$state
  fi
  elapsed=$(($(now_ms) - at))
  if [ "$elapsed" -lt "$POLL_MS" ]; then
    sleep_ms "$((POLL_MS - elapsed))"
  fi
done
