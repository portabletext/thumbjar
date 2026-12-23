#!/usr/bin/env bash
# Runs the checks in checks.sh against stub `unzip` and `grep` commands, including ones that fail, and against stub
# dependency lists, and prints a line per case. Exits non-zero if a check passes when it should fail or the other way
# round.
# src/device/u2-jar.test.ts runs it.
set -uo pipefail

checks=$(CDPATH= cd "$(dirname "$0")" && pwd)/checks.sh
failures=0

# expect <passes|fails> <case> <script>: runs the script in a new bash with `set -euo pipefail` and checks.sh sourced.
expect() {
  local want=$1 name=$2 script=$3 got
  if bash -c 'set -euo pipefail; source "$1"; eval "$2"' bash "$checks" "$script" >/dev/null 2>&1; then
    got=passes
  else
    got=fails
  fi
  if [[ $got == "$want" ]]; then
    echo "ok: $name"
  else
    echo "not ok: $name: the check $got, it should have $want"
    failures=$((failures + 1))
  fi
}

# A reader for two archives, `a` and `b`, with the same entries and `Lfoo;` in their dex.
reader='unzip() {
  case $1 in
    -Z1) printf "classes.dex\nAndroidManifest.xml\n" ;;
    -p) printf "dex\nLfoo;\n" ;;
  esac
}'

expect passes 'same entries' "$reader; check_same_entries a b"
expect fails 'different entries' "$reader
unzip() { if [[ \$2 == b ]]; then printf 'classes.dex\nextra\n'; else printf 'classes.dex\n'; fi; }
check_same_entries a b"
expect fails 'entries when the reader fails and prints nothing' "unzip() { return 9; }; check_same_entries a b"
expect fails 'entries when the reader prints the same entries and then fails' \
  "unzip() { printf 'classes.dex\n'; return 9; }; check_same_entries a b"

expect passes 'dex has a string' "$reader; check_dex_has a 'Lfoo;' missing"
expect fails 'dex has a string that is not there' "$reader; check_dex_has a 'Lbar;' missing"
expect fails 'dex has a string when the reader prints it and then fails' \
  "unzip() { printf 'Lfoo;\n'; return 9; }; check_dex_has a 'Lfoo;' missing"
expect fails 'dex has a string when grep errors' "$reader; grep() { return 2; }; check_dex_has a 'Lfoo;' missing"

expect passes 'dex lacks a string' "$reader; check_dex_lacks a 'Lbar;' present"
expect fails 'dex lacks a string that is there' "$reader; check_dex_lacks a 'Lfoo;' present"
expect fails 'dex lacks a string when the reader fails and prints nothing' \
  "unzip() { return 9; }; check_dex_lacks a 'Lfoo;' present"
expect fails 'dex lacks a string when the reader prints it and then fails' \
  "unzip() { printf 'Lfoo;\n'; return 9; }; check_dex_lacks a 'Lfoo;' present"
expect fails 'dex lacks a string when grep errors' "$reader; grep() { return 2; }; check_dex_lacks a 'Lbar;' present"

# A NOTICES.txt whose list has `a:a:1` and `b:b:1`, and the lists a build could resolve.
notices='notices=$(mktemp); resolved=$(mktemp)
printf "Notices\n\n== a:a:1\n\nRuntime dependencies\n--------------------\n\nThe list.\n\nb:b:1\na:a:1\n" >"$notices"'

expect passes 'dependencies the same' "$notices; printf 'a:a:1\nb:b:1\n' >\$resolved; check_dependencies \$resolved \$notices"
expect fails 'dependencies with one added and one removed' \
  "$notices; printf 'a:a:1\nc:c:2\n' >\$resolved; check_dependencies \$resolved \$notices"
expect passes 'dependencies drift names what was added and removed and NOTICES.txt' "$notices
printf 'a:a:1\nc:c:2\n' >\$resolved
message=\$(check_dependencies \$resolved \$notices 2>&1) && exit 1
[[ \$message == *'+ c:c:2'* && \$message == *'- b:b:1'* && \$message == *'update'*'NOTICES.txt'* ]]
[[ \$message != *'a:a:1'* ]]"
expect passes 'dependencies drift with only an added entry lists only that' "$notices
printf 'a:a:1\nb:b:1\nc:c:2\n' >\$resolved
message=\$(check_dependencies \$resolved \$notices 2>&1) && exit 1
[[ \$(grep -c '^[+-] ' <<<\"\$message\") == 1 && \$message == *'+ c:c:2'* ]]"
expect passes 'dependencies drift with only a removed entry lists only that' "$notices
printf 'a:a:1\n' >\$resolved
message=\$(check_dependencies \$resolved \$notices 2>&1) && exit 1
[[ \$(grep -c '^[+-] ' <<<\"\$message\") == 1 && \$message == *'- b:b:1'* ]]"
expect fails 'dependencies when the build resolved none' "$notices; : >\$resolved; check_dependencies \$resolved \$notices"
expect fails 'dependencies when NOTICES.txt has no list' \
  "$notices; printf 'Notices\n' >\$notices; printf 'a:a:1\n' >\$resolved; check_dependencies \$resolved \$notices"

exit $((failures > 0))
