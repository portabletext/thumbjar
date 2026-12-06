#!/usr/bin/env bash
set -euo pipefail

probe_dir="$(cd "$(dirname "$0")" && pwd)"
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT

git clone --quiet --depth 1 --branch 0.4.1 \
  https://github.com/openatx/android-uiautomator-server-jar "$build_dir/u2"
cd "$build_dir/u2"
test "$(git rev-parse HEAD)" = 1ebbe916835be9be298e619ffb859ddf157d09d1
git apply "$probe_dir/u2-events.patch"
bash ./gradlew --no-daemon assembleDebug
cp app/build/outputs/apk/debug/app-debug.apk "$1"
