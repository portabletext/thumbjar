#!/usr/bin/env bash
# Boot an iPhone simulator with the software keyboard and language preferences.
#
# Usage: .github/scripts/ios-setup.sh <en|ja> <out>. Writes UDID and IOS_VERSION to $GITHUB_ENV.
set -euo pipefail
# Bound every device command: simctl and the Simulator launch can hang on a broken runner.
# Boot and bootstatus get 900 s because the first boot on hosted macOS runners has taken up to 330 s.
bounded() { /usr/bin/perl -e 'my $seconds = shift; alarm $seconds; exec @ARGV; die "exec: $!";' "$@"; }
xcrun() { bounded 300 /usr/bin/xcrun "$@"; }
xcrun_boot() { bounded 900 /usr/bin/xcrun "$@"; }
defaults() { bounded 30 /usr/bin/defaults "$@"; }
lang=$1; out=$2; mkdir -p "$out"
rt=$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[]|select(.platform=="iOS")]|sort_by(.version|split(".")|map(tonumber))|last|.identifier')
ver=$(xcrun simctl list runtimes available -j | jq -r --arg rt "$rt" '.runtimes[]|select(.identifier==$rt)|.version')
udid=$(xcrun simctl list devices available -j | jq -r --arg rt "$rt" '[.devices[$rt][]|select(.name|test("^iPhone"))][0].udid // empty')
[ -n "$udid" ] || { echo "No available iPhone simulator" >&2; exit 1; }
name=$(xcrun simctl list devices available -j | jq -r --arg rt "$rt" --arg u "$udid" '.devices[$rt][]|select(.udid==$u)|.name')
echo "SIM runtime=$rt version=$ver device=$name udid=$udid" | tee "$out/sim.txt"
echo "UDID=$udid" >> "${GITHUB_ENV:-/dev/null}"
echo "IOS_VERSION=$ver" >> "${GITHUB_ENV:-/dev/null}"
# No hardware keyboard: the Simulator app reads this when it attaches.
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
defaults write com.apple.iphonesimulator DevicePreferences -dict-add "$udid" '<dict><key>ConnectHardwareKeyboard</key><false/></dict>'
defaults read com.apple.iphonesimulator | tee -a "$out/sim.txt"
xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
sp() { xcrun simctl spawn "$udid" "$@"; }
english='en_US@sw=QWERTY;hw=Automatic'
romaji='ja_JP-Romaji@sw=QWERTY-Japanese;hw=Automatic'
kana='ja_JP-Kana@sw=Kana-Japanese;hw=Automatic'
keyboards=("$english")
if [ "$lang" = ja ]; then
  keyboards=("$romaji" "$kana" "$english")
fi
for k in UIKeyboardDidShowInternationalInfoIntroduction KeyboardAutocorrection KeyboardPrediction KeyboardAutocapitalization KeyboardCheckSpelling DidShowContinuousPathIntroduction KeyboardDidShowProductivityTutorial; do
  sp defaults write com.apple.Preferences "$k" -bool true
  sp defaults write com.apple.keyboard.preferences "$k" -bool true
done
sp defaults write com.apple.Preferences KeyboardContinuousPathEnabled -bool false
# Write the list through the running preferences daemon too: it flushes its own copy over the file at shutdown.
sp defaults write -g AppleKeyboards -array "${keyboards[@]}"
sp defaults write -g AppleKeyboardsExpanded -int 1
# Update the device plists while its preference daemon is stopped. Appium's
# configureLocalization uses these same domains and also seeds the active keyboard.
# https://github.com/appium/appium-ios-simulator/blob/7f0e5d4535fdab30351cda5eef363c76118357b9/lib/extensions/settings.ts#L200-L283
xcrun simctl shutdown "$udid"
prefs="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Preferences"
global="$prefs/.GlobalPreferences.plist"
keyboard_prefs="$prefs/com.apple.Preferences.plist"
plutil() { bounded 30 /usr/bin/plutil "$@"; }
set_pref() {
  local plist=$1 key=$2
  shift 2
  if [ ! -f "$plist" ]; then
    plutil -create xml1 "$plist"
  fi
  if plutil -extract "$key" xml1 -o /dev/null "$plist" 2>/dev/null; then
    plutil -replace "$key" "$@" "$plist"
  else
    plutil -insert "$key" "$@" "$plist"
  fi
}
enabled=$(jq -cn '$ARGS.positional' --args "${keyboards[@]}")
set_pref "$global" AppleKeyboards -json "$enabled"
set_pref "$global" AppleKeyboardsExpanded -integer 1
if [ "$lang" = ja ] && [ "${LANG_MODE:-set}" = set ]; then
  set_pref "$global" AppleLanguages -json '["ja","en"]'
  set_pref "$global" AppleLocale -string ja_JP
fi
set_pref "$keyboard_prefs" KeyboardsCurrentAndNext -json "$enabled"
set_pref "$keyboard_prefs" KeyboardLastUsed -string "${keyboards[0]}"
last_used=$(jq -cn --args '$ARGS.positional | map({key: split("@")[0], value: .}) | from_entries' "${keyboards[@]}")
set_pref "$keyboard_prefs" KeyboardLastUsedForLanguage -json "$last_used"
plutil -convert xml1 -o "$out/global-before-boot.plist" "$global"
ls -la "$prefs" > "$out/prefs-ls-before.txt"
boot_start=$(date +%s)

xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
# Appium restarts a booted device unless this exact Simulator.app is running.
sim_app="$(bounded 10 /usr/bin/xcode-select -p)/Applications/Simulator.app"
bounded 30 /usr/bin/open -a "$sim_app" --args -CurrentDeviceUDID "$udid"
for ((attempt = 1; attempt <= 60; attempt++)); do
  if pgrep -f "$sim_app" > /dev/null; then break; fi
  sleep 1
done
pgrep -fl "$sim_app" | tee -a "$out/sim.txt" || { echo "Simulator.app did not start within 60 s: $sim_app" >&2; exit 1; }
echo "second boot seconds: $(( $(date +%s) - boot_start ))" | tee -a "$out/sim.txt"
plutil -convert xml1 -o "$out/global-after-boot.plist" "$global" || true
ls -la "$prefs" > "$out/prefs-ls-after.txt"
echo "old read (json): $(plutil -extract AppleKeyboards json -o - "$global" 2>&1)" | tee -a "$out/sim.txt"
echo "data values in global: $(grep -c "<data>" "$out/global-after-boot.plist")" | tee -a "$out/sim.txt"
# Extract the subtree as XML first: json refuses the whole file once it holds <data> values.
if ! actual=$(plutil -extract AppleKeyboards xml1 -o - "$global" | plutil -convert json -o - -); then
  echo "The simulator has no AppleKeyboards after boot" >&2
  exit 1
fi
echo "AppleKeyboards after boot: $actual" | tee -a "$out/sim.txt"
if [ "$lang" = ja ] && ! jq -e --arg romaji "$romaji" --arg kana "$kana" '
  # iOS rewrites the software layout on boot (Kana-Japanese became Kana), so compare the input mode only.
  map(split("@")[0]) |
  (index($romaji | split("@")[0]) != null and index($kana | split("@")[0]) != null)
' <<< "$actual" > /dev/null; then
  echo "Japanese keyboards missing after boot. Expected $romaji and $kana in $global, found $actual" >&2
  exit 1
fi
sp defaults read com.apple.Preferences | tee "$out/preferences.txt" > /dev/null
echo "SIM booted at $(date +%s)" | tee -a "$out/sim.txt"
