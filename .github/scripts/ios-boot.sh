#!/usr/bin/env bash
# Scratch cancel probe: not for merge.
#
# Boots the `thumbjar` simulator `thumbjar setup ios` created, with the software keyboard and the English
# keyboard preferences, and attaches Simulator.app to it. Setup creates the simulator and installs Appium and
# the XCUITest driver; it boots nothing and sets no keyboard, so this does only what setup leaves out.
#
# Usage: .github/scripts/ios-boot.sh <out>. Writes THUMBJAR_IOS_UDID and THUMBJAR_IOS_VERSION to $GITHUB_ENV,
# the names src/ios/capabilities.ts reads.
set -euo pipefail
# Bound every device command: simctl and the Simulator launch can hang on a broken runner.
# Boot and bootstatus get 900 s because the first boot on hosted macOS runners has taken up to 330 s.
bounded() { /usr/bin/perl -e 'my $seconds = shift; alarm $seconds; exec @ARGV; die "exec: $!";' "$@"; }
xcrun() { bounded 300 /usr/bin/xcrun "$@"; }
xcrun_boot() { bounded 900 /usr/bin/xcrun "$@"; }
defaults() { bounded 30 /usr/bin/defaults "$@"; }
out=$1; mkdir -p "$out"
# The simulator `thumbjar setup ios` created, under whichever runtime it put it.
sim=$(xcrun simctl list devices -j | jq -r '[.devices|to_entries[]|.key as $rt|.value[]|select(.name=="thumbjar")|{udid,rt:$rt}][0] // empty')
[ -n "$sim" ] || { echo "No simulator named thumbjar: run thumbjar setup ios first" >&2; exit 1; }
udid=$(echo "$sim" | jq -r .udid)
rt=$(echo "$sim" | jq -r .rt)
ver=$(xcrun simctl list runtimes -j | jq -r --arg rt "$rt" '.runtimes[]|select(.identifier==$rt)|.version')
echo "SIM runtime=$rt version=$ver udid=$udid" | tee "$out/sim.txt"
echo "THUMBJAR_IOS_UDID=$udid" >> "$GITHUB_ENV"
echo "THUMBJAR_IOS_VERSION=$ver" >> "$GITHUB_ENV"
# No hardware keyboard: the Simulator app reads this when it attaches.
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
defaults write com.apple.iphonesimulator DevicePreferences -dict-add "$udid" '<dict><key>ConnectHardwareKeyboard</key><false/></dict>'
defaults read com.apple.iphonesimulator | tee -a "$out/sim.txt"
xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
sp() { xcrun simctl spawn "$udid" "$@"; }
sp defaults write -g AppleKeyboards -array 'en_US@sw=QWERTY;hw=Automatic'
sp defaults write -g AppleKeyboardsExpanded -int 1
for k in KeyboardAutocorrection KeyboardPrediction KeyboardAutocapitalization KeyboardCheckSpelling DidShowContinuousPathIntroduction KeyboardDidShowProductivityTutorial; do
  sp defaults write com.apple.Preferences "$k" -bool true
  sp defaults write com.apple.keyboard.preferences "$k" -bool true
done
sp defaults write com.apple.Preferences KeyboardContinuousPathEnabled -bool false
sp defaults read -g AppleKeyboards | tee -a "$out/sim.txt"
sp defaults read com.apple.Preferences | tee "$out/preferences.txt" > /dev/null
# Reboot so keyboard daemons pick the preferences up.
xcrun simctl shutdown "$udid"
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
echo "SIM booted at $(date +%s)" | tee -a "$out/sim.txt"
