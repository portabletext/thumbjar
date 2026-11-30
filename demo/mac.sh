#!/usr/bin/env bash
# One command from a fresh Apple Silicon Mac to thumbjar typing into a demo page on Gboard, in a visible
# Android emulator. See demo/MAC.md.
#
#   demo/mac.sh [pte|slate|plain] [en|ja]     defaults: pte en
#   demo/mac.sh --check                        steps 1-3 only: report what is missing, change nothing
#
# Safe to run again: every step checks first and only does what is missing. It never installs Homebrew
# packages; it prints the command instead. Written for the bash 3.2 that macOS ships.
set -Eeuo pipefail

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
  printf '    MISSING: %s\n' "$1" >&2
  shift
  local line
  for line in "$@"; do
    printf '      %s\n' "$line" >&2
  done
  if [ "$CHECK" = 1 ]; then
    BLOCKERS=$((BLOCKERS + 1))
  else
    printf '\nStopped at step %d (%s). Fix the above and run the same command again.\n' "$STEP" "$STEP_TITLE" >&2
    exit 1
  fi
}

on_error() {
  local status=$?
  # With set -E the trap also fires in $(...) subshells; only the main shell reports.
  if [ "$BASH_SUBSHELL" != 0 ]; then exit "$status"; fi
  printf '\nFAILED at step %d (%s): line %s exited with %d.\n' "$STEP" "$STEP_TITLE" "$1" "$status" >&2
  printf 'Run the same command again once fixed; finished steps are skipped.\n' >&2
  exit "$status"
}
trap 'on_error $LINENO' ERR

# Runs a command for at most $1 seconds. macOS has no `timeout`.
with_timeout() {
  local seconds=$1
  shift
  "$@" &
  local pid=$!
  # The watcher's output goes to /dev/null: inside $(...) its sleep would otherwise hold the pipe open.
  (
    sleep "$seconds"
    kill "$pid"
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
  printf 'Demo: %s page, %s keyboard.\n' "$PAGE" "$KB"
fi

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
  ok "Java $(java_major "$JAVA_HOME/bin/java") (JAVA_HOME=$JAVA_HOME)"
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
  say "WARNING: only ${FREE_GB} GB free in $HOME; the image and emulator data need about 15 GB."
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
  say 'NOTE: the next command answers "y" to every licence prompt, which accepts the Google Android SDK'
  say 'licences on your behalf without showing their text. To read and answer them one by one instead,'
  say "run \"$SDKMANAGER --sdk_root=$SDK --licenses\" yourself before this script."
  # `yes || true` because `yes` dies of SIGPIPE when sdkmanager closes the pipe, which pipefail reports.
  { yes || true; } | "$SDKMANAGER" --sdk_root="$SDK" --licenses >/dev/null
  ok 'licences accepted'
  say "Installing: ${MISSING[*]} (the system image is about 1.5 GB)"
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
    say 'WARNING: emulator 37.2.13 crashed in thumbjar'"'"'s CI; if the emulator dies mid-run, that is why.'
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

mkdir -p "$OUT"
adb start-server >/dev/null 2>&1 || true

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
EMULATOR_PID=''
if [ -n "${ANDROID_SERIAL:-}" ]; then
  STATE=$(devices | awk -v s="$ANDROID_SERIAL" '$1 == s { print $2 }' | head -1)
  case "$STATE" in
    device | offline) ok "using ANDROID_SERIAL=$ANDROID_SERIAL ($STATE)" ;;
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
    if [ "$KB" = ja ]; then
      say 'NOTE: for ja a freshly booted emulator is safest (thumbjar waits for this boot'"'"'s dictionary load).'
      say "If preparation fails on the dictionary, close the emulator window and run again."
    fi
  else
    say "Starting the emulator window (log: $OUT/emulator.log)"
    # Visible window. -no-snapshot: a cold boot every time, as in CI, so Gboard's Japanese dictionary loads
    # in this boot where thumbjar looks for it. -noaudio avoids macOS's microphone prompt.
    nohup emulator -avd "$AVD" -gpu swiftshader_indirect -no-snapshot -noaudio -no-boot-anim \
      >"$OUT/emulator.log" 2>&1 &
    EMULATOR_PID=$!
  fi
fi

say "Waiting for Android to boot (up to $BOOT_SECONDS s)"
START=$(date +%s)
emulator_died() {
  printf '\n    The emulator exited during boot. Last lines of %s:\n' "$OUT/emulator.log" >&2
  tail -20 "$OUT/emulator.log" >&2 || true
  printf '\nStopped at step %d (%s).\n' "$STEP" "$STEP_TITLE" >&2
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
      "See $OUT/emulator.log. The emulator is left running; run the same command again to wait more."
  fi
  sleep 5
done
ok "$ANDROID_SERIAL booted after $(($(date +%s) - START)) s"
# As in CI (disable-animations), for steadier timing of taps and screenshots.
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  with_timeout 10 adb shell settings put global "$scale" 0 || say "could not set $scale (continuing)"
done

# ---------------------------------------------------------------------------------------------------
step 'Build thumbjar and the demo pages'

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

# ---------------------------------------------------------------------------------------------------
step "Run: $PAGE page, $KB keyboard, on $ANDROID_SERIAL"

# Keep the emulator log; move the previous run's files aside so this run's output stands alone.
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
[ -z "$PREVIOUS" ] || say "previous run's output moved to $PREVIOUS"

if [ "$KB" = ja ]; then
  say 'NOTE: Gboard downloads its Japanese dictionary now. On macOS that download may need a proxy for'
  say 'QUIC (docs/host.md); if preparation fails on the dictionary, see demo/MAC.md.'
fi
say 'Watch the emulator window: thumbjar prepares Chrome and Gboard, then types each scenario.'
TEST=tests/$PAGE.$KB.test.ts
RUN_STATUS=0
node ../bin/thumbjar.js run "$TEST" --keyboard "$KB" --page-dir page --config vitest.config.ts \
  --project device --out-dir out || RUN_STATUS=$?

# ---------------------------------------------------------------------------------------------------
step 'Results'

say "Verdict:      $OUT/verdict.json"
say "Screenshots:  $OUT/*.png (final.png is the screen at the end)"
say "Logs:         $OUT/phases.log, $OUT/vitest.log, $OUT/diagnose.txt"
say "Emulator:     still running ($ANDROID_SERIAL); close its window when done."
if [ "$RUN_STATUS" = 0 ]; then
  printf '\nDone: thumbjar run passed.\n'
else
  REASON=$(grep -h 'PREP FAILED' "$OUT/phases.log" 2>/dev/null | tail -1 || true)
  printf '\nthumbjar run exited with %d.%s\n' "$RUN_STATUS" "${REASON:+ $REASON}" >&2
  printf 'Test failures are findings, not script errors: verdict.json says which scenario diverged.\n' >&2
  exit "$RUN_STATUS"
fi
