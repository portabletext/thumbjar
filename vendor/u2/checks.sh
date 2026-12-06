# Checks build.sh runs on the built APK and upstream's u2.jar. Sourced by build.sh, and by checks.test.sh, which runs
# them against failing readers. Each check lists or extracts into a file with a command whose status it checks on its
# own, so a reader that fails, even after printing something, fails the check instead of passing it with what it
# printed.

fail() {
  echo "build.sh: $*" >&2
  exit 1
}

# list_entries <archive> <file>: writes the archive's entry names, sorted, to the file.
list_entries() {
  local unsorted
  unsorted=$(mktemp) || fail "could not create a temporary file"
  unzip -Z1 "$1" >"$unsorted" || fail "could not list the entries of $1"
  sort "$unsorted" >"$2" || fail "could not sort the entries of $1"
  rm -f "$unsorted"
}

# extract_dex <archive> <file>: writes the archive's classes*.dex files, concatenated, to the file.
extract_dex() {
  unzip -p "$1" 'classes*.dex' >"$2" || fail "could not extract the classes*.dex files of $1"
}

# dex_contains <archive> <string>: returns 0 if the archive's classes*.dex files contain the string, 1 if they do not,
# and fails if they cannot be read or searched.
dex_contains() {
  local dex status=0
  dex=$(mktemp) || fail "could not create a temporary file"
  extract_dex "$1" "$dex"
  grep -qaF -- "$2" "$dex" || status=$?
  rm -f "$dex"
  case $status in
    0 | 1) return "$status" ;;
    *) fail "could not search the classes*.dex files of $1 for $2 (grep exited $status)" ;;
  esac
}

# check_same_entries <upstream jar> <built apk>: both archives hold the same entries.
check_same_entries() {
  local upstream built entries status=0
  upstream=$(mktemp) || fail "could not create a temporary file"
  built=$(mktemp) || fail "could not create a temporary file"
  list_entries "$1" "$upstream"
  list_entries "$2" "$built"
  entries=$(diff "$upstream" "$built") || status=$?
  rm -f "$upstream" "$built"
  case $status in
    0) ;;
    1) fail "the built APK's entries differ from upstream's u2.jar (< upstream, > built):
$entries" ;;
    *) fail "could not compare the entries of $1 and $2 (diff exited $status)" ;;
  esac
}

# check_dex_has <archive> <string> <message>: the archive's classes*.dex files contain the string, else fails with
# the message.
check_dex_has() {
  local status=0
  dex_contains "$1" "$2" || status=$?
  [[ $status -eq 0 ]] || fail "$3"
}

# check_dex_lacks <archive> <string> <message>: the archive's classes*.dex files do not contain the string, else
# fails with the message.
check_dex_lacks() {
  local status=0
  dex_contains "$1" "$2" || status=$?
  [[ $status -eq 1 ]] || fail "$3"
}
