#!/usr/bin/env bash
# Scratch cancel probe: not for merge.
#
# Boots the `thumbjar` simulator `thumbjar setup ios` created, with the software keyboard and the English
# keyboard preferences, and attaches Simulator.app to it. Setup creates the simulator and installs Appium and
# the XCUITest driver; it boots nothing and sets no keyboard, so this does only what setup leaves out.
#
# It also starts keyboards-poll.sh as soon as it knows the udid, before the simulator is booted or anything
# is written, so <out>/keyboards.jsonl has a pre-boot baseline and every later change to AppleKeyboards and
# AddingEmojiKeybordHandled. The workflow stops that poll after the probe session.
#
# The `settled` arm is the only one that changes what this script writes. On `now` and `settle` the keyboard
# list is written after the boot and holds en_US alone, as it always has. On `settled` the list iOS settles
# on by itself (en_US plus emoji, with AddingEmojiKeybordHandled) is written straight into the shut-down
# device's .GlobalPreferences.plist before the first boot, and the post-boot write writes that same settled
# list, so at no point does the device hold a list iOS would want to extend. Every write this script makes to
# AppleKeyboards is recorded, with the time it was made, in <out>/keyboards-written.jsonl.
#
# Usage: .github/scripts/ios-boot.sh <out> [arm]. Writes THUMBJAR_IOS_UDID and THUMBJAR_IOS_VERSION to
# $GITHUB_ENV, the names src/ios/capabilities.ts reads.
set -euo pipefail
# Bound every device command: simctl and the Simulator launch can hang on a broken runner.
# Boot and bootstatus get 900 s because the first boot on hosted macOS runners has taken up to 330 s.
bounded() { /usr/bin/perl -e 'my $seconds = shift; alarm $seconds; exec @ARGV; die "exec: $!";' "$@"; }
xcrun() { bounded 300 /usr/bin/xcrun "$@"; }
xcrun_boot() { bounded 900 /usr/bin/xcrun "$@"; }
defaults() { bounded 30 /usr/bin/defaults "$@"; }
out=$1; mkdir -p "$out"
arm=${2:-now}
here=$(cd "$(dirname "$0")" && pwd)
# The keyboard list each arm wants. `settled` is the list iOS settles on by itself after a boot.
if [ "$arm" = settled ]; then
  keyboards=('en_US@sw=QWERTY;hw=Automatic' 'emoji@sw=Emoji')
else
  keyboards=('en_US@sw=QWERTY;hw=Automatic')
fi
now_ms() { bounded 10 /usr/bin/perl -MTime::HiRes -e 'printf "%.0f", Time::HiRes::time() * 1000'; }
# One line of <out>/keyboards-written.jsonl: what this script wrote to AppleKeyboards, where, and when.
wrote() {
  jq -cn --argjson at "$(now_ms)" --arg arm "$arm" --arg stage "$1" --argjson handled "$2" \
    '{at: $at, arm: $arm, stage: $stage, AppleKeyboards: $ARGS.positional, AddingEmojiKeybordHandled: $handled}' \
    --args "${keyboards[@]}" >> "$out/keyboards-written.jsonl"
}
# The simulator `thumbjar setup ios` created, under whichever runtime it put it.
sim=$(xcrun simctl list devices -j | jq -r '[.devices|to_entries[]|.key as $rt|.value[]|select(.name=="thumbjar")|{udid,rt:$rt}][0] // empty')
[ -n "$sim" ] || { echo "No simulator named thumbjar: run thumbjar setup ios first" >&2; exit 1; }
udid=$(echo "$sim" | jq -r .udid)
rt=$(echo "$sim" | jq -r .rt)
ver=$(xcrun simctl list runtimes -j | jq -r --arg rt "$rt" '.runtimes[]|select(.identifier==$rt)|.version')
echo "SIM runtime=$rt version=$ver udid=$udid" | tee "$out/sim.txt"
echo "THUMBJAR_IOS_UDID=$udid" >> "$GITHUB_ENV"
echo "THUMBJAR_IOS_VERSION=$ver" >> "$GITHUB_ENV"
# Started before the boot and before any write, so the first line in keyboards.jsonl is the state this leg
# inherited. The workflow stops it after the probe session.
nohup bash "$here/keyboards-poll.sh" "$udid" "$out" > "$out/keyboards-poll.log" 2>&1 &
echo "$!" > "$out/keyboards-poll.pid"
echo "KEYBOARD POLL pid=$(cat "$out/keyboards-poll.pid") at=$(now_ms)" | tee -a "$out/sim.txt"
# No hardware keyboard: the Simulator app reads this when it attaches.
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
defaults write com.apple.iphonesimulator DevicePreferences -dict-add "$udid" '<dict><key>ConnectHardwareKeyboard</key><false/></dict>'
defaults read com.apple.iphonesimulator | tee -a "$out/sim.txt"
# The `settled` arm's one write the other arms do not make: the settled list goes into the shut-down
# device's own preferences, so the boot below starts from a list iOS has nothing to add to.
if [ "$arm" = settled ]; then
  prefs="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Preferences"
  mkdir -p "$prefs"
  defaults write "$prefs/.GlobalPreferences" AppleKeyboards -array "${keyboards[@]}"
  defaults write "$prefs/.GlobalPreferences" AddingEmojiKeybordHandled -bool true
  wrote pre-boot true
fi
xcrun_boot simctl boot "$udid"
xcrun_boot simctl bootstatus "$udid" -b > /dev/null
sp() { xcrun simctl spawn "$udid" "$@"; }
sp defaults write -g AppleKeyboards -array "${keyboards[@]}"
if [ "$arm" = settled ]; then
  sp defaults write -g AddingEmojiKeybordHandled -bool true
  wrote post-boot true
else
  wrote post-boot null
fi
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
