#!/usr/bin/env bash
# Scratch diagnosis probe for thumbjar#78: not for merge.
#
# Boots the `thumbjar` simulator `thumbjar setup ios` created, with the software keyboard and the keyboard
# preferences of one language, and attaches Simulator.app to it. Setup creates the simulator and installs
# Appium and the XCUITest driver; it boots nothing and sets no keyboard, so this does only what setup leaves
# out. It is probe/ios-reliability's ios-boot.sh with that script's `arm` and its keyboard poll removed, and
# the language handling of the proof branch's ios-setup.sh put in their place: the Japanese leg enables
# Romaji and Kana and sets the device's language and locale to Japanese.
#
# Before it boots it erases the device, so every leg's walk is cold on a fresh simulator.
#
# Usage: .github/scripts/ios-boot.sh <out> <en|ja>. Writes THUMBJAR_IOS_UDID and THUMBJAR_IOS_VERSION to
# $GITHUB_ENV, the names src/ios/capabilities.ts reads.
set -euo pipefail
# Bound every device command: simctl and the Simulator launch can hang on a broken runner.
# Boot and bootstatus get 900 s because the first boot on hosted macOS runners has taken up to 330 s.
bounded() { /usr/bin/perl -e 'my $seconds = shift; alarm $seconds; exec @ARGV; die "exec: $!";' "$@"; }
xcrun() { bounded 300 /usr/bin/xcrun "$@"; }
xcrun_boot() { bounded 900 /usr/bin/xcrun "$@"; }
defaults() { bounded 30 /usr/bin/defaults "$@"; }
plutil() { bounded 30 /usr/bin/plutil "$@"; }
out=$1
mkdir -p "$out"
lang=${2:-en}

english='en_US@sw=QWERTY;hw=Automatic'
romaji='ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
kana='ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'
keyboards=("$english")
if [ "$lang" = ja ]; then
  keyboards=("$romaji" "$kana" "$english")
fi

# The simulator `thumbjar setup ios` created, under whichever runtime it put it.
sim=$(xcrun simctl list devices -j | jq -r '[.devices|to_entries[]|.key as $rt|.value[]|select(.name=="thumbjar")|{udid,rt:$rt}][0] // empty')
[ -n "$sim" ] || {
  echo "No simulator named thumbjar: run thumbjar setup ios first" >&2
  exit 1
}
udid=$(echo "$sim" | jq -r .udid)
rt=$(echo "$sim" | jq -r .rt)
ver=$(xcrun simctl list runtimes -j | jq -r --arg rt "$rt" '.runtimes[]|select(.identifier==$rt)|.version')
echo "SIM runtime=$rt version=$ver udid=$udid lang=$lang" | tee "$out/sim.txt"
echo "THUMBJAR_IOS_UDID=$udid" >> "$GITHUB_ENV"
echo "THUMBJAR_IOS_VERSION=$ver" >> "$GITHUB_ENV"

# A cold walk needs a simulator with nothing the earlier legs left on it.
xcrun simctl shutdown "$udid" 2> /dev/null || true
xcrun simctl erase "$udid"
echo "ERASED at $(date +%s)" | tee -a "$out/sim.txt"

# No hardware keyboard: the Simulator app reads this when it attaches.
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
defaults write com.apple.iphonesimulator DevicePreferences -dict-add "$udid" '<dict><key>ConnectHardwareKeyboard</key><false/></dict>'
defaults read com.apple.iphonesimulator | tee -a "$out/sim.txt"

xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
sp() { xcrun simctl spawn "$udid" "$@"; }
for k in UIKeyboardDidShowInternationalInfoIntroduction KeyboardAutocorrection KeyboardPrediction KeyboardAutocapitalization KeyboardCheckSpelling DidShowContinuousPathIntroduction KeyboardDidShowProductivityTutorial; do
  sp defaults write com.apple.Preferences "$k" -bool true
  sp defaults write com.apple.keyboard.preferences "$k" -bool true
done
sp defaults write com.apple.Preferences KeyboardContinuousPathEnabled -bool false
# Write the list through the running preferences daemon too: it flushes its own copy over the file at shutdown.
sp defaults write -g AppleKeyboards -array "${keyboards[@]}"
sp defaults write -g AppleKeyboardsExpanded -int 1

# Update the device plists while its preference daemon is stopped. Appium's configureLocalization uses these
# same domains and also seeds the active keyboard.
xcrun simctl shutdown "$udid"
prefs="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Preferences"
global="$prefs/.GlobalPreferences.plist"
keyboard_prefs="$prefs/com.apple.Preferences.plist"
set_pref() {
  local plist=$1 key=$2
  shift 2
  if [ ! -f "$plist" ]; then
    plutil -create xml1 "$plist"
  fi
  if plutil -extract "$key" xml1 -o /dev/null "$plist" 2> /dev/null; then
    plutil -replace "$key" "$@" "$plist"
  else
    plutil -insert "$key" "$@" "$plist"
  fi
}
enabled=$(jq -cn '$ARGS.positional' --args "${keyboards[@]}")
set_pref "$global" AppleKeyboards -json "$enabled"
set_pref "$global" AppleKeyboardsExpanded -integer 1
if [ "$lang" = ja ]; then
  set_pref "$global" AppleLanguages -json '["ja","en"]'
  set_pref "$global" AppleLocale -string ja_JP
fi
set_pref "$keyboard_prefs" KeyboardsCurrentAndNext -json "$enabled"
set_pref "$keyboard_prefs" KeyboardLastUsed -string "${keyboards[0]}"
# `split("@")`, not the proof branch's `split(";")`: these entries separate the layout with `@`, and on the
# Mac (proof7.sh) the `;` form produced one bucket for every entry.
last_used=$(jq -cn --args '$ARGS.positional | map({key: split("@")[0], value: .}) | from_entries' "${keyboards[@]}")
set_pref "$keyboard_prefs" KeyboardLastUsedForLanguage -json "$last_used"

xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
# Appium restarts a booted device unless this exact Simulator.app is running.
sim_app="$(bounded 10 /usr/bin/xcode-select -p)/Applications/Simulator.app"
bounded 30 /usr/bin/open -a "$sim_app" --args -CurrentDeviceUDID "$udid"
for ((attempt = 1; attempt <= 60; attempt++)); do
  if pgrep -f "$sim_app" > /dev/null; then break; fi
  sleep 1
done
pgrep -fl "$sim_app" | tee -a "$out/sim.txt" || {
  echo "Simulator.app did not start within 60 s: $sim_app" >&2
  exit 1
}
for ((attempt = 1; attempt <= 30; attempt++)); do
  if actual=$(sp defaults export -g - 2>/dev/null | plutil -extract AppleKeyboards json -o - - 2>/dev/null); then
    break
  fi
  sleep 1
done
if [ -z "$actual" ]; then
  echo "The simulator's cfprefsd did not load AppleKeyboards within 30 s after boot" >&2
  sp defaults export -g - 2>&1 | head -40 >&2
  exit 1
fi
echo "AppleKeyboards after boot: $actual" | tee -a "$out/sim.txt"
if [ "$lang" = ja ] && ! jq -e --arg romaji "$romaji" --arg kana "$kana" '
  map(split(";")[0]) |
  (index($romaji | split(";")[0]) != null and index($kana | split(";")[0]) != null)
' <<< "$actual" > /dev/null; then
  echo "Japanese keyboards missing after boot. Expected $romaji and $kana in $global, found $actual" >&2
  exit 1
fi
sp defaults read com.apple.Preferences | tee "$out/preferences.txt" > /dev/null
echo "SIM booted at $(date +%s)" | tee -a "$out/sim.txt"
