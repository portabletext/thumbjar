#!/usr/bin/env bash
# One command from a fresh Apple Silicon Mac to thumbjar typing into a demo page on Gboard, in a visible
# Android emulator. See demo/MAC.md.
#
#   demo/mac.sh [pte|slate|plain] [en|ja]     defaults: pte en
#   demo/mac.sh --check                        steps 1-3 only: report what is missing, change nothing
#
# Safe to run again: every step checks first and only does what is missing. It never installs Homebrew
# packages; it prints the command instead. Written for the bash 3.2 that macOS ships.
#
# A demo run shows one line per phase and per scenario; all other output goes to demo/out/run.log.
set -Eeuo pipefail
# An interactive CDPATH makes `cd` print the directory, which would end up in REPO below.
unset CDPATH

usage() {
  sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
}

PAGE=pte
KB=en
CHECK=0
for arg in "$@"; do
  case "$arg" in
    pte | slate | plain) PAGE=$arg ;;
    en | ja) KB=$arg ;;
    --check) CHECK=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

REPO=$(cd "$(dirname "$0")/.." && pwd)
DEMO=$REPO/demo
OUT=$DEMO/out
AVD=thumbjar
API=36
IMAGE="system-images;android-$API;google_apis_playstore;arm64-v8a"
BOOT_SECONDS=360

# The audience's view. A demo run (not --check) keeps the terminal on fd 3 and sends stdout and stderr,
# so every line below that is not written to fd 3, to $LOG. SCREEN=1 once that is set up.
SCREEN=0
TTY=0
COLOR=0
LOG=''
PHASE=''
PENDING=0
paint() {
  if [ "$COLOR" = 1 ]; then printf '\033[%sm%s\033[0m' "$1" "$2"; else printf '%s' "$2"; fi
}
# Starts phase $1. On a terminal it shows as "…" until phase_done or screen_failed replaces it.
phase() {
  PHASE=$1
  [ "$SCREEN" = 1 ] && [ "$TTY" = 1 ] || return 0
  printf '  %s %-18s%s' "$(paint 2 '·')" "$PHASE" "$(paint 2 '…')" >&3
  PENDING=1
}
clear_pending() {
  [ "$PENDING" = 1 ] || return 0
  printf '\r\033[K' >&3
  PENDING=0
}
phase_done() {
  [ "$SCREEN" = 1 ] || return 0
  clear_pending
  printf '  %s %-18s%s\n' "$(paint 32 '✓')" "$PHASE" "$1" >&3
}
# ✗ for the phase in progress with reason $1, then the end of the log. The caller then explains with
# `tell`, after this, so the tail does not repeat the explanation.
screen_failed() {
  [ "$SCREEN" = 1 ] || return 0
  clear_pending
  printf '  %s %-18s%s\n\n' "$(paint 31 '✗')" "$PHASE" "$(paint 31 "$1")" >&3
  printf '  %s\n' "$(paint 2 "Last lines of $LOG:")" >&3
  tail -n 30 "$LOG" | sed 's/^/    /' >&3 || true
  printf '\n' >&3
}
# printf to stderr, and on a demo run to the terminal too.
tell() {
  # shellcheck disable=SC2059 # the format is the caller's
  printf "$@" >&2
  # shellcheck disable=SC2059
  if [ "$SCREEN" = 1 ]; then printf "$@" >&3; fi
}
# A warning the person at the Mac should see: on the terminal too, under the phase in progress.
note() {
  say "$@"
  [ "$SCREEN" = 1 ] || return 0
  clear_pending
  printf '    %s\n' "$(paint 33 "$*")" >&3
  phase "$PHASE"
}

# The emulator this script started, closed at the end. EMULATOR_LEFT says why a running one is not.
EMULATOR_PID=''
EMULATOR_LEFT=''
RUN_PID=''
STOPPED_BY=''
CLEANUP_FAILED=0
# Waits up to $2 seconds for process $1 to exit; fails if it is still running.
exited_within() {
  local tries=$(($2 * 5))
  while kill -0 "$1" 2>/dev/null; do
    [ "$tries" -gt 0 ] || return 1
    tries=$((tries - 1))
    sleep 0.2
  done
}
# Sends process $1 TERM, then KILL if it is still running after $2 seconds. Fails if it survives that.
terminate() {
  kill -TERM "$1" 2>/dev/null
  exited_within "$1" "$2" && return 0
  say "pid $1 is still running after TERM; sending KILL"
  kill -KILL "$1" 2>/dev/null
  exited_within "$1" 2
}
# ✗ for $1, a process this script started (pid $2) that would not stop. The exit status is then nonzero.
still_running() {
  CLEANUP_FAILED=1
  say "$1 (pid $2) is still running"
  [ "$SCREEN" = 1 ] || return 0
  clear_pending
  printf '  %s %-18s%s\n' "$(paint 31 '✗')" "$1" "$(paint 31 "still running (pid $2)")" >&3
}
close_emulator() {
  if [ -n "$EMULATOR_PID" ]; then
    phase Emulator
    if kill -0 "$EMULATOR_PID" 2>/dev/null; then
      say "Closing the emulator (pid $EMULATOR_PID${ANDROID_SERIAL:+, $ANDROID_SERIAL})"
      # Without a serial (it never showed up on adb) there is no console to ask.
      if [ -n "${ANDROID_SERIAL:-}" ]; then with_timeout 5 adb -s "$ANDROID_SERIAL" emu kill; fi
      if ! exited_within "$EMULATOR_PID" 10 && ! terminate "$EMULATOR_PID" 5; then
        still_running Emulator "$EMULATOR_PID"
        return
      fi
    fi
    phase_done closed
  elif [ -n "$EMULATOR_LEFT" ]; then
    phase Emulator
    phase_done "left running: $EMULATOR_LEFT"
  fi
}
# The EXIT trap of a demo run; Ctrl-C and TERM end up here too. Stops `thumbjar run` if it is still
# running, ends the screen, then closes the emulator this script started.
finish() {
  local status=$? run_left=''
  # A no-op handler rather than '' (ignore): children inherit an ignored signal, and with_timeout and
  # terminate below must still be able to stop them with TERM.
  trap : INT TERM
  trap - ERR
  set +e
  if [ -n "$RUN_PID" ] && kill -0 "$RUN_PID" 2>/dev/null; then
    say "Stopping thumbjar run (pid $RUN_PID)"
    # thumbjar stops its tests and the page server on INT; TERM does the same, in case INT was lost.
    kill -INT "$RUN_PID"
    exited_within "$RUN_PID" 20 || terminate "$RUN_PID" 10 || run_left=$RUN_PID
    show_screen
  fi
  if [ -n "$STOPPED_BY" ]; then
    say "Stopped by $STOPPED_BY."
    # On a terminal this also clears the ^C and a scenario line the reporter had not finished.
    if [ "$TTY" = 1 ]; then printf '\r\033[K' >&3; fi
    PENDING=0
    printf '  %s %-18s%s\n' "$(paint 31 '✗')" "$PHASE" "$(paint 31 "stopped by $STOPPED_BY")" >&3
  elif [ "$PENDING" = 1 ]; then
    clear_pending
  fi
  [ -z "$run_left" ] || still_running 'thumbjar run' "$run_left"
  close_emulator
  if [ "$status" = 0 ] && [ "$CLEANUP_FAILED" = 1 ]; then status=1; fi
  exit "$status"
}

STEP=0
STEP_TITLE=''
step() {
  STEP=$((STEP + 1))
  STEP_TITLE=$1
  printf '\n=== %d. %s ===\n' "$STEP" "$1"
}
say() { printf '    %s\n' "$*"; }
ok() { printf '    ok: %s\n' "$*"; }
todo() { printf '    WOULD: %s\n' "$*"; }

# Stops with a numbered reason. In --check mode a blocker is recorded and the check carries on, so one
# run lists everything that is missing.
BLOCKERS=0
blocker() {
  screen_failed "$1"
  tell '    MISSING: %s\n' "$1"
  shift
  local line
  for line in "$@"; do
    tell '      %s\n' "$line"
  done
  if [ "$CHECK" = 1 ]; then
    BLOCKERS=$((BLOCKERS + 1))
  else
    tell '\nStopped at step %d (%s). Fix the above and run the same command again.\n' "$STEP" "$STEP_TITLE"
    exit 1
  fi
}

on_error() {
  local status=$? command=$BASH_COMMAND
  # With set -E the trap also fires in $(...) subshells; only the main shell reports.
  if [ "$BASH_SUBSHELL" != 0 ]; then exit "$status"; fi
  screen_failed "\`$command\` exited with $status"
  tell '\nFAILED at step %d (%s): line %s exited with %d.\n' "$STEP" "$STEP_TITLE" "$1" "$status"
  tell 'Run the same command again once fixed; finished steps are skipped.\n'
  exit "$status"
}
trap 'on_error $LINENO' ERR

# Runs a command for at most $1 seconds: TERM then, KILL 2 s later. macOS has no `timeout`.
with_timeout() {
  local seconds=$1
  shift
  "$@" &
  local pid=$!
  # The watcher's output goes to /dev/null: inside $(...) its sleep would otherwise hold the pipe open.
  (
    sleep "$seconds"
    kill "$pid" || exit 0
    sleep 2
    kill -KILL "$pid"
  ) >/dev/null 2>&1 &
  local watcher=$!
  local status=0
  wait "$pid" || status=$?
  kill "$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  return "$status"
}

if [ "$CHECK" = 1 ]; then
  printf 'Check only: steps 1-3, nothing is installed or changed.\n'
else
  # Keep the emulator log; move the previous run's files aside so this run's output stands alone.
  mkdir -p "$OUT"
  PREVIOUS=''
  for file in "$OUT"/*; do
    [ -e "$file" ] || continue
    case "$(basename "$file")" in emulator.log | previous-*) continue ;; esac
    if [ -z "$PREVIOUS" ]; then
      PREVIOUS=$OUT/previous-$(date +%Y%m%d-%H%M%S)
      mkdir -p "$PREVIOUS"
    fi
    mv "$file" "$PREVIOUS/"
  done
  if [ -t 1 ]; then TTY=1; fi
  if [ "$TTY" = 1 ] && [ -z "${NO_COLOR+set}" ]; then COLOR=1; fi
  LOG=$OUT/run.log
  exec 3>&1 >>"$LOG" 2>&1
  SCREEN=1
  trap finish EXIT
  trap 'STOPPED_BY=Ctrl-C; exit 130' INT
  trap 'STOPPED_BY=TERM; exit 143' TERM
  case "$PAGE" in
    pte) EDITOR_NAME='Portable Text Editor' ;;
    slate) EDITOR_NAME='Slate' ;;
    *) EDITOR_NAME='plain contenteditable' ;;
  esac
  case "$KB" in
    en) KEYBOARD_NAME=English ;;
    *) KEYBOARD_NAME=Japanese ;;
  esac
  printf '%s\n\n' "$(paint 1 "thumbjar · $EDITOR_NAME · $KEYBOARD_NAME Gboard · Android emulator")" >&3
  printf 'Demo: %s page, %s keyboard.\n' "$PAGE" "$KB"
  [ -z "$PREVIOUS" ] || say "previous run's output moved to $PREVIOUS"
fi
phase 'Mac ready'

# ---------------------------------------------------------------------------------------------------
step 'Preflight: macOS on Apple Silicon, Node 24+, pnpm, Java 17+'

if [ "$(uname -s)" != Darwin ]; then
  blocker "This script is for macOS; this is $(uname -s)." \
    'On Linux follow .github/workflows/demo.yml instead.'
else
  ok "macOS $(sw_vers -productVersion 2>/dev/null || echo '?')"
fi

if [ "$(uname -m)" = arm64 ]; then
  ok 'arm64'
elif [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
  blocker 'This shell runs under Rosetta (x86_64) on an Apple Silicon Mac.' \
    'Open a native arm64 Terminal (Terminal > Get Info > untick "Open using Rosetta") and run again.'
else
  blocker "Needs Apple Silicon (arm64); this machine is $(uname -m)."
fi

if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$NODE_MAJOR" -ge 24 ]; then
    ok "Node $(node -v)"
  else
    blocker "Node $(node -v) is too old; thumbjar needs 24 or later." 'brew install node'
  fi
else
  blocker 'Node is not installed (need 24 or later).' 'brew install node'
fi

# The repository root is a pnpm workspace (pnpm-lock.yaml, no package-lock.json), so `npm ci` cannot
# install it; demo/ has its own package-lock.json and uses npm, as in CI.
# --check does not run pnpm: a Corepack shim or pnpm's own version management can download the pinned
# pnpm just to print a version.
if command -v pnpm >/dev/null 2>&1; then
  if [ "$CHECK" = 1 ]; then
    ok "pnpm: $(command -v pnpm) (not run in --check)"
  elif PNPM_VERSION=$(pnpm -v 2>&1); then
    ok "pnpm $PNPM_VERSION"
  else
    blocker "pnpm is on PATH ($(command -v pnpm)) but \`pnpm -v\` failed:" "$PNPM_VERSION" 'brew install pnpm'
  fi
else
  blocker 'pnpm is not installed (the repository root uses it).' 'brew install pnpm'
fi

# sdkmanager and avdmanager need Java 17+. macOS has a /usr/bin/java stub that fails without a JDK, so
# the version is parsed rather than trusting `command -v`. Android Studio's bundled runtime counts too.
java_major() {
  local version
  version=$("$1" -version 2>&1 | sed -n 's/.*version "\([^"]*\)".*/\1/p' | head -1) || true
  case "$version" in
    '') echo 0 ;;
    1.*) echo "$version" | cut -d. -f2 ;;
    *) echo "$version" | cut -d. -f1 | cut -d- -f1 | cut -d+ -f1 ;;
  esac
}
# The home directory a java binary reports for itself (through macOS's /usr/bin/java stub too).
java_home_of() {
  "$1" -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java\.home = //p' | head -1 || true
}
# The Android tools run the Java in JAVA_HOME, so the runtime checked here becomes JAVA_HOME, and its bin
# goes first on PATH. JAVA_OK: 1 found, 2 a problem already reported, 0 none found.
JAVA_OK=0
STUDIO_JBR='/Applications/Android Studio.app/Contents/jbr/Contents/Home'
PATH_JAVA_MAJOR=0
if command -v java >/dev/null 2>&1; then
  PATH_JAVA_MAJOR=$(java_major java)
fi
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ] && [ "$(java_major "$JAVA_HOME/bin/java")" -ge 17 ]; then
  JAVA_OK=1
elif [ -n "${JAVA_HOME:-}" ] && [ "$PATH_JAVA_MAJOR" -ge 17 ]; then
  JAVA_OK=2
  blocker "JAVA_HOME=$JAVA_HOME is not Java 17 or later, but java on PATH is Java $PATH_JAVA_MAJOR." \
    'sdkmanager and avdmanager use JAVA_HOME. Point it at Java 17 or later, for example' \
    "export JAVA_HOME=\$(/usr/libexec/java_home -v 17+)" \
    'or unset JAVA_HOME, then run again.'
elif [ "$PATH_JAVA_MAJOR" -ge 17 ]; then
  PATH_JAVA_HOME=$(java_home_of java)
  if [ -n "$PATH_JAVA_HOME" ] && [ -x "$PATH_JAVA_HOME/bin/java" ] &&
    [ "$(java_major "$PATH_JAVA_HOME/bin/java")" = "$PATH_JAVA_MAJOR" ]; then
    export JAVA_HOME=$PATH_JAVA_HOME
    JAVA_OK=1
  else
    JAVA_OK=2
    blocker "java on PATH is Java $PATH_JAVA_MAJOR, but its home directory could not be determined." \
      "Set JAVA_HOME to it, for example export JAVA_HOME=\$(/usr/libexec/java_home -v 17+), then run again."
  fi
elif [ -x "$STUDIO_JBR/bin/java" ] && [ "$(java_major "$STUDIO_JBR/bin/java")" -ge 17 ]; then
  export JAVA_HOME=$STUDIO_JBR
  JAVA_OK=1
fi
if [ "$JAVA_OK" = 1 ]; then
  export PATH="$JAVA_HOME/bin:$PATH"
  JAVA_MAJOR=$(java_major "$JAVA_HOME/bin/java")
  ok "Java $JAVA_MAJOR (JAVA_HOME=$JAVA_HOME)"
elif [ "$JAVA_OK" = 0 ]; then
  blocker 'Java 17 or later is missing (sdkmanager and avdmanager need it).' \
    'brew install --cask temurin@21' \
    'Then open a new terminal so java is on PATH.'
fi

# ---------------------------------------------------------------------------------------------------
step 'Android SDK'

SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
export ANDROID_HOME=$SDK
export ANDROID_SDK_ROOT=$SDK
# thumbjar calls `adb` by name, so the SDK's tools go first on PATH.
export PATH="$SDK/platform-tools:$SDK/emulator:$PATH"
say "SDK directory: $SDK"

FREE_GB=$(df -Pk "$HOME" | awk 'NR == 2 { print int($4 / 1024 / 1024) }')
if [ "$FREE_GB" -lt 15 ]; then
  note "WARNING: only ${FREE_GB} GB free in $HOME; the image and emulator data need about 15 GB."
fi

# Android Studio's SDK Manager puts the tools in cmdline-tools/latest; Homebrew's cask puts sdkmanager on
# PATH. Both are pointed at $SDK with --sdk_root (the cask's own default root is inside Homebrew).
SDKMANAGER=''
AVDMANAGER=''
for dir in "$SDK/cmdline-tools/latest/bin" "$SDK"/cmdline-tools/*/bin; do
  if [ -x "$dir/sdkmanager" ] && [ -x "$dir/avdmanager" ]; then
    SDKMANAGER=$dir/sdkmanager
    AVDMANAGER=$dir/avdmanager
    break
  fi
done
if [ -z "$SDKMANAGER" ] && command -v sdkmanager >/dev/null 2>&1 && command -v avdmanager >/dev/null 2>&1; then
  SDKMANAGER=$(command -v sdkmanager)
  AVDMANAGER=$(command -v avdmanager)
fi
if [ -n "$SDKMANAGER" ]; then
  ok "cmdline-tools: $SDKMANAGER"
else
  blocker 'Android SDK command-line tools (sdkmanager, avdmanager) not found.' \
    'Either: brew install --cask android-commandlinetools' \
    "Or: Android Studio > Settings > Languages & Frameworks > Android SDK > SDK Tools > tick \"Android SDK Command-line Tools (latest)\" (SDK location $SDK)."
fi

# Installed packages are read from the SDK directory, so this works without Java and without network.
# MISSING_COUNT rather than ${#MISSING[@]}: an empty array counts as unset under set -u in some bash
# versions.
need() {
  MISSING+=("$1")
  MISSING_COUNT=$((MISSING_COUNT + 1))
}
missing_packages() {
  MISSING=()
  MISSING_COUNT=0
  # Homebrew's avdmanager looks for system images under its own SDK root, not $SDK, so with only the cask
  # the SDK gets its own command-line tools too, and step 3 uses those.
  [ -x "$SDK/cmdline-tools/latest/bin/avdmanager" ] || [ "$AVDMANAGER" = '' ] ||
    case "$AVDMANAGER" in "$SDK"/*) ;; *) need 'cmdline-tools;latest' ;; esac
  [ -x "$SDK/platform-tools/adb" ] || need platform-tools
  [ -x "$SDK/emulator/emulator" ] || need emulator
  [ -f "$SDK/system-images/android-$API/google_apis_playstore/arm64-v8a/system.img" ] || need "$IMAGE"
}
missing_packages

if [ "$MISSING_COUNT" = 0 ]; then
  ok "platform-tools, emulator and $IMAGE are installed"
elif [ "$CHECK" = 1 ]; then
  for package in "${MISSING[@]}"; do
    todo "install $package"
  done
  todo "accept Google's Android SDK licences (sdkmanager --licenses)"
  case " ${MISSING[*]} " in
    *system-images*) say 'The system image is the big download, about 1.5 GB.' ;;
  esac
elif [ "$JAVA_OK" = 1 ] && [ -n "$SDKMANAGER" ]; then
  mkdir -p "$SDK"
  note 'NOTE: the next command answers "y" to every licence prompt, which accepts the Google Android SDK'
  note 'licences on your behalf without showing their text. To read and answer them one by one instead,'
  note "run \"$SDKMANAGER --sdk_root=$SDK --licenses\" yourself before this script."
  # `yes || true` because `yes` dies of SIGPIPE when sdkmanager closes the pipe, which pipefail reports.
  { yes || true; } | "$SDKMANAGER" --sdk_root="$SDK" --licenses >/dev/null
  ok 'licences accepted'
  note "Installing: ${MISSING[*]} (the system image is about 1.5 GB; full output in run.log)"
  { yes || true; } | "$SDKMANAGER" --sdk_root="$SDK" "${MISSING[@]}"
  missing_packages
  if [ "$MISSING_COUNT" != 0 ]; then
    blocker "sdkmanager finished but these are still not in $SDK: ${MISSING[*]}" \
      'Scroll up for sdkmanager'"'"'s own error (network, disk space or licence).'
  fi
  ok 'installed'
  if [ -x "$SDK/cmdline-tools/latest/bin/avdmanager" ]; then
    SDKMANAGER=$SDK/cmdline-tools/latest/bin/sdkmanager
    AVDMANAGER=$SDK/cmdline-tools/latest/bin/avdmanager
  fi
fi
# CI pins emulator 37.2.12 because 37.2.13 crashed during guest process cleanup there (Linux x86_64);
# sdkmanager installs the latest, so the version is printed to tie a crash to it.
EMULATOR_VERSION=$(sed -n 's/^Pkg.Revision=//p' "$SDK/emulator/source.properties" 2>/dev/null || true)
if [ -n "$EMULATOR_VERSION" ]; then
  ok "emulator $EMULATOR_VERSION"
  [ "$EMULATOR_VERSION" != 37.2.13 ] ||
    note 'WARNING: emulator 37.2.13 crashed in thumbjar'"'"'s CI; if the emulator dies mid-run, that is why.'
fi

# ---------------------------------------------------------------------------------------------------
step "Android virtual device '$AVD'"

AVD_HOME=${ANDROID_AVD_HOME:-${ANDROID_USER_HOME:-$HOME/.android}/avd}
if [ -f "$AVD_HOME/$AVD.ini" ]; then
  ok "$AVD exists ($AVD_HOME/$AVD.avd)"
elif [ "$CHECK" = 1 ]; then
  todo "create AVD $AVD: Pixel 6, $IMAGE, 4 GB RAM, 4 cores"
elif [ -n "$AVDMANAGER" ]; then
  # "no" answers "Do you wish to create a custom hardware profile?".
  echo no | "$AVDMANAGER" create avd --name "$AVD" --package "$IMAGE" --device pixel_6
  # The same RAM, cores and heap as the demo's CI emulator.
  config=$AVD_HOME/$AVD.avd/config.ini
  # grep exits 1 when no line is kept, which is fine; 2 is a read error, and the config is left alone.
  GREP_STATUS=0
  grep -v -e '^hw.ramSize' -e '^hw.cpu.ncore' -e '^vm.heapSize' "$config" >"$config.tmp" || GREP_STATUS=$?
  if [ "$GREP_STATUS" -gt 1 ]; then
    rm -f "$config.tmp"
    blocker "Could not read $config (grep exited $GREP_STATUS); it was not changed." \
      "Check that the file is readable, or delete the AVD (avdmanager delete avd --name $AVD) and run again."
  fi
  printf 'hw.ramSize=4096\nhw.cpu.ncore=4\nvm.heapSize=512\n' >>"$config.tmp"
  mv "$config.tmp" "$config"
  ok "created $AVD"
fi
phase_done "Java ${JAVA_MAJOR:-?}, Android SDK, emulator ${EMULATOR_VERSION:-?}"

if [ "$CHECK" = 1 ]; then
  if [ "$BLOCKERS" -gt 0 ]; then
    printf '\nCheck: %d thing(s) to fix first, listed as MISSING above.\n' "$BLOCKERS"
    exit 1
  fi
  printf '\nCheck passed. demo/mac.sh would do the WOULD lines above (if any), then boot, build and run.\n'
  exit 0
fi

# ---------------------------------------------------------------------------------------------------
step 'Emulator'
phase 'Emulator'

# 3>&-: programs that outlive this script (the adb server, the emulator) must not hold the terminal's fd 3.
adb start-server >/dev/null 2>&1 3>&- || true

# "serial state" for everything adb sees, in any state (a booting emulator shows as "offline").
devices() { adb devices | awk 'NR > 1 && NF >= 2 { print $1, $2 }'; }
# The AVD name an emulator serial runs, from the emulator console; empty for anything else.
avd_name() { with_timeout 10 adb -s "$1" emu avd name 2>/dev/null | head -1 | tr -d '\r' || true; }
# Prints the serial of a running emulator of the thumbjar AVD. Only that one is used: other devices,
# such as a phone on USB or another AVD, are left alone. With $1 = note, says so for each of them.
find_avd_serial() {
  local serial state name found=''
  devices | while read -r serial state; do
    case "$serial" in
      emulator-*) name=$(avd_name "$serial") ;;
      *) name='' ;;
    esac
    if [ "$name" = "$AVD" ] && [ -z "$found" ]; then
      found=$serial
      echo "$serial"
    elif [ "${1:-}" != note ]; then
      :
    elif [ "$name" = "$AVD" ]; then
      say "ignoring $serial ($state): a second $AVD emulator, left untouched" >&2
    else
      say "ignoring $serial ($state, ${name:-not an emulator}): not the $AVD AVD, left untouched" >&2
    fi
  done
}
if [ -n "${ANDROID_SERIAL:-}" ]; then
  STATE=$(devices | awk -v s="$ANDROID_SERIAL" '$1 == s { print $2 }' | head -1)
  case "$STATE" in
    device | offline)
      ok "using ANDROID_SERIAL=$ANDROID_SERIAL ($STATE)"
      EMULATOR_LEFT="ANDROID_SERIAL=$ANDROID_SERIAL was given"
      ;;
    '')
      blocker "ANDROID_SERIAL=$ANDROID_SERIAL is not connected; \`adb devices\` does not list it." \
        'Check the serial with: adb devices' 'Or unset ANDROID_SERIAL to use or start the thumbjar emulator.'
      ;;
    *)
      blocker "ANDROID_SERIAL=$ANDROID_SERIAL is connected but in state \"$STATE\", not \"device\"." \
        'Check the serial with: adb devices' 'Or unset ANDROID_SERIAL to use or start the thumbjar emulator.'
      ;;
  esac
  export ANDROID_SERIAL
else
  ANDROID_SERIAL=$(find_avd_serial note)
  if [ -n "$ANDROID_SERIAL" ]; then
    export ANDROID_SERIAL
    ok "reusing the running $AVD emulator $ANDROID_SERIAL"
    EMULATOR_LEFT='it was already running'
    if [ "$KB" = ja ]; then
      note 'NOTE: for ja a freshly booted emulator is safest (thumbjar waits for this boot'"'"'s dictionary load).'
      note "If preparation fails on the dictionary, close that emulator and run again, so it boots fresh."
    fi
  else
    say "Starting the emulator window (log: $OUT/emulator.log)"
    # Visible window. -no-snapshot: a cold boot every time, as in CI, so Gboard's Japanese dictionary loads
    # in this boot where thumbjar looks for it. -noaudio avoids macOS's microphone prompt.
    nohup emulator -avd "$AVD" -gpu swiftshader_indirect -no-snapshot -noaudio -no-boot-anim \
      >"$OUT/emulator.log" 2>&1 3>&- &
    EMULATOR_PID=$!
  fi
fi

say "Waiting for Android to boot (up to $BOOT_SECONDS s)"
START=$(date +%s)
emulator_died() {
  EMULATOR_PID=''
  screen_failed 'the emulator exited during boot'
  tell '\n    The emulator exited during boot. Last lines of %s:\n' "$OUT/emulator.log"
  tell '%s\n' "$(tail -20 "$OUT/emulator.log" 2>/dev/null || true)"
  tell '\nStopped at step %d (%s).\n' "$STEP" "$STEP_TITLE"
  exit 1
}
boot_timeout() {
  if [ $(($(date +%s) - START)) -ge "$BOOT_SECONDS" ]; then
    blocker "$1" "See $OUT/emulator.log; \`adb devices\` shows what adb sees."
  fi
}
# The emulator just started gets its serial once it shows up on adb, found by its AVD name so that other
# connected devices are never picked.
while [ -z "${ANDROID_SERIAL:-}" ]; do
  ANDROID_SERIAL=$(find_avd_serial)
  [ -z "$ANDROID_SERIAL" ] || break
  if [ -n "$EMULATOR_PID" ] && ! kill -0 "$EMULATOR_PID" 2>/dev/null; then emulator_died; fi
  boot_timeout "The $AVD emulator did not appear on adb within $BOOT_SECONDS s."
  sleep 2
done
export ANDROID_SERIAL
# adb reads ANDROID_SERIAL, so from here on every adb command, thumbjar's included, talks to that device.
until with_timeout 10 adb wait-for-device >/dev/null 2>&1; do
  if [ -n "$EMULATOR_PID" ] && ! kill -0 "$EMULATOR_PID" 2>/dev/null; then emulator_died; fi
  boot_timeout "$ANDROID_SERIAL did not come online on adb within $BOOT_SECONDS s."
done
while :; do
  BOOTED=$(with_timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)
  [ "$BOOTED" = 1 ] && break
  if [ -n "$EMULATOR_PID" ] && ! kill -0 "$EMULATOR_PID" 2>/dev/null; then emulator_died; fi
  ELAPSED=$(($(date +%s) - START))
  if [ "$ELAPSED" -ge "$BOOT_SECONDS" ]; then
    blocker "Android did not finish booting within $BOOT_SECONDS s (sys.boot_completed never became 1)." \
      "See $OUT/emulator.log."
  fi
  sleep 5
done
BOOT_TOOK=$(($(date +%s) - START))
ok "$ANDROID_SERIAL booted after $BOOT_TOOK s"
# As in CI (disable-animations), for steadier timing of taps and screenshots.
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  with_timeout 10 adb shell settings put global "$scale" 0 || say "could not set $scale (continuing)"
done
if [ -n "$EMULATOR_PID" ]; then
  phase_done "booted in $BOOT_TOOK s"
else
  phase_done "reused $ANDROID_SERIAL"
fi

# ---------------------------------------------------------------------------------------------------
step 'Build thumbjar and the demo pages'
phase 'Build'

cd "$REPO"
say 'pnpm install (repository root)'
pnpm install --frozen-lockfile
say 'pnpm build (thumbjar itself; the demo links to it)'
pnpm build

cd "$DEMO"
# `npm ci` deletes node_modules, and with it the cached uiautomator2 jar, so it only runs when the
# lockfile changed since the last install.
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  say 'npm ci (demo/)'
  npm ci --no-audit --no-fund
else
  ok 'demo/node_modules is up to date with package-lock.json'
fi
say 'npm run build (demo pages into demo/page)'
npm run build

# thumbjar 1.x `run` always prepares against http://localhost:<port>/editor.html (src/run/run.ts): it
# checks that page loads and, for en, types its "hello" warm-up into it. demo/page has slate.html,
# pte.html and plain.html but no editor.html, so preparation would fail on a 404. As in CI, the plain
# contenteditable control stands in for it; the tests themselves open slate.html, pte.html or plain.html.
# `vite build` empties demo/page, so this copy is made after every build.
cp page/plain.html page/editor.html
ok 'page/editor.html is a copy of page/plain.html (for thumbjar run'"'"'s warm-up)'

# `node ../bin/thumbjar.js` rather than `npx thumbjar`: npx falls back to downloading the published
# thumbjar when the local link is missing, which would quietly run different code.
say 'fetch the uiautomator2 server jar (cached after the first time)'
node ../bin/thumbjar.js fetch-u2-jar
phase_done 'thumbjar and the demo pages'

# ---------------------------------------------------------------------------------------------------
step "Run: $PAGE page, $KB keyboard, on $ANDROID_SERIAL"

phase 'Keyboard'
if [ "$KB" = ja ]; then
  note 'NOTE: Gboard downloads its Japanese dictionary now. On macOS that download may need a proxy for'
  note 'QUIC (docs/host.md); if preparation fails on the dictionary, see demo/MAC.md.'
fi
say 'Watch the emulator window: thumbjar prepares Chrome and Gboard, then types each scenario.'
TEST=tests/$PAGE.$KB.test.ts
# demo/screen-reporter.ts appends the scenario lines to $SCREEN_FILE; thumbjar run itself runs in the
# background so that this shell can copy them to the terminal as they come.
SCREEN_FILE=$OUT/screen.txt
: >"$SCREEN_FILE"
RUN_STATUS=0
DEMO_SCREEN=$SCREEN_FILE DEMO_SCREEN_LIVE=$TTY DEMO_SCREEN_COLOR=$COLOR \
  node ../bin/thumbjar.js run "$TEST" --keyboard "$KB" --page-dir page --config vitest.config.ts \
  --project device --out-dir out 3>&- &
RUN_PID=$!
# The Keyboard phase is done when thumbjar logs the start of the tests (after Chrome, Gboard and the
# warm-up). Each pass copies what the reporter wrote since the last one.
SHOWN=0
show_screen() {
  local size
  size=$(wc -c <"$SCREEN_FILE" | tr -d ' ')
  if [ "$size" -gt "$SHOWN" ]; then
    # || true: head may stop tail early with SIGPIPE, which pipefail would report.
    tail -c +$((SHOWN + 1)) "$SCREEN_FILE" | head -c $((size - SHOWN)) >&3 || true
    SHOWN=$size
  fi
}
keyboard_fact() {
  local warm
  if [ "$KB" = ja ]; then
    printf 'Chrome open, Gboard in Japanese, dictionary loaded'
    return
  fi
  # From "- English Gboard warm-up, run …, attempt 1: got `Hello` and a trailing space, passed".
  warm=$(sed -n 's/^- English Gboard warm-up, .*: got `\(.*\)`.*, passed$/\1/p' \
    "$OUT/en-warmup.log" 2>/dev/null | tail -1 || true)
  printf 'Chrome open, Gboard in English%s' "${warm:+, warm-up typed \"$warm\"}"
}
keyboard_ready() {
  if [ "$PHASE" = Keyboard ] && grep -q '^PHASE [0-9:]* tests start' "$OUT/phases.log" 2>/dev/null; then
    phase_done "$(keyboard_fact)"
    PHASE=Tests
  fi
}
while kill -0 "$RUN_PID" 2>/dev/null; do
  keyboard_ready
  show_screen
  sleep 0.2
done
wait "$RUN_PID" || RUN_STATUS=$?
RUN_PID=''
keyboard_ready
show_screen
if [ "$PHASE" = Keyboard ]; then
  REASON=$(grep -h 'PREP FAILED' "$OUT/phases.log" 2>/dev/null | tail -1 || true)
  if [ -n "$REASON" ]; then
    screen_failed "${REASON#*PREP FAILED: }"
  else
    screen_failed "thumbjar run exited with $RUN_STATUS before the tests"
  fi
  tell 'thumbjar run exited with %d.%s\n' "$RUN_STATUS" "${REASON:+ $REASON}"
  if [ "$KB" = ja ]; then
    tell 'If preparation failed on the dictionary, see demo/MAC.md.\n'
  fi
  exit "$RUN_STATUS"
fi

# ---------------------------------------------------------------------------------------------------
step 'Results'

say "Verdict:      $OUT/verdict.json"
say "Screenshots:  $OUT/*.png (final.png is the screen at the end)"
say "Logs:         $OUT/phases.log, $OUT/vitest.log, $OUT/diagnose.txt"
if [ "$RUN_STATUS" = 0 ]; then
  printf '\nDone: thumbjar run passed.\n'
else
  REASON=$(grep -h 'PREP FAILED' "$OUT/phases.log" 2>/dev/null | tail -1 || true)
  printf '\nthumbjar run exited with %d.%s\n' "$RUN_STATUS" "${REASON:+ $REASON}" >&2
  printf 'Test failures are findings, not script errors: verdict.json says which scenario diverged.\n' >&2
  if [ "$SCREEN" = 1 ] && ! grep -q '✗' "$SCREEN_FILE"; then
    # No ✗ line explains the exit: Vitest did not start or finish, or something after it failed.
    screen_failed "thumbjar run exited with $RUN_STATUS"
    tell 'thumbjar run exited with %d.%s\n' "$RUN_STATUS" "${REASON:+ $REASON}"
  fi
  exit "$RUN_STATUS"
fi
