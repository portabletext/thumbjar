# Checks build.sh runs on the built APK and upstream's u2.jar. Sourced by build.sh, and by the unit tests in
# src/device/u2-jar.test.ts, which run them against failing readers.

fail() {
  echo "build.sh: $*" >&2
  exit 1
}

# check_same_entries <upstream jar> <built apk>: both archives hold the same entries.
check_same_entries() {
  local entries
  if ! entries=$(diff <(unzip -Z1 "$1" | sort) <(unzip -Z1 "$2" | sort)); then
    fail "the built APK's entries differ from upstream's u2.jar (< upstream, > built):
$entries"
  fi
}

# check_dex_has <archive> <string> <message>: the archive's classes*.dex files contain the string, else fails with
# the message.
check_dex_has() {
  unzip -p "$1" 'classes*.dex' | grep -caF "$2" >/dev/null || fail "$3"
}

# check_dex_lacks <archive> <string> <message>: the archive's classes*.dex files do not contain the string, else
# fails with the message.
check_dex_lacks() {
  ! unzip -p "$1" 'classes*.dex' | grep -caF "$2" >/dev/null || fail "$3"
}
