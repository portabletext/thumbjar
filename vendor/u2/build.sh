#!/usr/bin/env bash
# Builds thumbjar's u2.jar: openatx/android-uiautomator-server-jar at a pinned commit with events.patch applied.
# Usage: build.sh <output u2.jar>
# Writes the jar and, next to it, NOTICES.txt: the licences and notices of everything in the jar (see notices.sh).
# Needs JDK 17 as `java` (or JAVA_HOME) and an Android SDK in ANDROID_HOME with its licences accepted. Gradle
# downloads the rest into GRADLE_USER_HOME. The clone goes in U2_WORK_DIR (default: a new temporary directory) and
# is deleted on exit.
set -euo pipefail

UPSTREAM_REPO=https://github.com/openatx/android-uiautomator-server-jar
UPSTREAM_TAG=0.4.1
UPSTREAM_COMMIT=1ebbe916835be9be298e619ffb859ddf157d09d1
# Upstream's own release of the tag, whose file shape the output must match.
UPSTREAM_JAR_URL=$UPSTREAM_REPO/releases/download/$UPSTREAM_TAG/u2.jar
UPSTREAM_JAR_SHA256=87c8ac9505970d42aa5922baa90114808fda6f47f9e5fbd4caa0f621c2c8d30d
# The wrapper at the tag fetches Gradle 7.3.3 without a checksum. From services.gradle.org's gradle-7.3.3-bin.zip.sha256.
GRADLE_DISTRIBUTION_SHA256=b586e04868a22fd817c8971330fec37e298f3242eb85c374181b12d637f80302
BUILD_TOOLS=30.0.3

vendor_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=checks.sh
source "$vendor_dir/checks.sh"
# shellcheck source=notices.sh
source "$vendor_dir/notices.sh"

[[ $# -eq 1 ]] || fail "usage: build.sh <output u2.jar>"
output=$(realpath -m "$1")
notices=$(dirname "$output")/NOTICES.txt

[[ -n ${ANDROID_HOME:-} ]] || fail "ANDROID_HOME is not set"
java_bin=${JAVA_HOME:+$JAVA_HOME/bin/}java
java_version=$("$java_bin" -version 2>&1 | head -n 1) || fail "no java at '$java_bin'"
[[ $java_version == *' version "17.'* ]] || fail "needs JDK 17, found: $java_version"
java_dir=$(dirname "$(command -v "$java_bin")")
export PATH="$java_dir:$PATH"

if [[ -n ${U2_WORK_DIR:-} ]]; then
  mkdir -p "$U2_WORK_DIR"
  work_dir=$(mktemp -d "$U2_WORK_DIR/build.XXXXXX")
else
  work_dir=$(mktemp -d)
fi
trap 'rm -rf "$work_dir" || echo "build.sh: could not delete $work_dir" >&2' EXIT
clone=$work_dir/u2

git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$UPSTREAM_TAG" "$UPSTREAM_REPO" "$clone"
commit=$(git -C "$clone" rev-parse HEAD)
[[ $commit == "$UPSTREAM_COMMIT" ]] ||
  fail "tag $UPSTREAM_TAG is at $commit, expected $UPSTREAM_COMMIT"

git -C "$clone" apply --check "$vendor_dir/events.patch" ||
  fail "events.patch does not apply to $UPSTREAM_COMMIT"
git -C "$clone" apply "$vendor_dir/events.patch"

wrapper_properties=$clone/gradle/wrapper/gradle-wrapper.properties
grep -qx 'distributionUrl=https\\://services.gradle.org/distributions/gradle-7.3.3-bin.zip' "$wrapper_properties" ||
  fail "the wrapper no longer fetches Gradle 7.3.3, update GRADLE_DISTRIBUTION_SHA256"
echo "distributionSha256Sum=$GRADLE_DISTRIBUTION_SHA256" >>"$wrapper_properties"

gradle_notices=$work_dir/notices
(cd "$clone" && bash ./gradlew --no-daemon --init-script "$vendor_dir/notices.gradle" \
  "-Pu2NoticesDir=$gradle_notices" :app:testDebugUnitTest :app:assembleDebug :app:u2Notices)

results=$clone/app/build/test-results/testDebugUnitTest/TEST-com.wetest.uia2.stub.EventRingTest.xml
[[ -f $results ]] || fail "no JUnit results for EventRingTest"
suite=$(grep -o '<testsuite [^>]*>' "$results")
if ! [[ $suite =~ tests=\"([1-9][0-9]*)\" ]]; then
  fail "EventRingTest ran no tests: $suite"
fi
[[ $suite == *'failures="0"'* && $suite == *'errors="0"'* ]] || fail "EventRingTest failed: $suite"

apk=$clone/app/build/outputs/apk/debug/app-debug.apk
[[ -f $apk ]] || fail "assembleDebug wrote no $apk"

upstream_jar=$work_dir/upstream-u2.jar
curl --fail --silent --show-error --location --retry 3 --output "$upstream_jar" "$UPSTREAM_JAR_URL"
upstream_sha256=$(sha256sum "$upstream_jar" | cut -d ' ' -f 1)
[[ $upstream_sha256 == "$UPSTREAM_JAR_SHA256" ]] ||
  fail "$UPSTREAM_JAR_URL has sha256 $upstream_sha256, expected $UPSTREAM_JAR_SHA256"

# Upstream publishes app-debug.apk renamed to u2.jar (its .github/workflows/release.yml at the tag), so the output
# must hold the same entries, signed with the same certificate from the keystore upstream commits. The patch drops
# upstream's `permission` module, whose licence is unknown and which nothing else in the server calls. That changes
# what is inside the classes*.dex files but not which entries the APK has, so the only expected difference is that
# its classes are gone.
check_same_entries "$upstream_jar" "$apk"
apksigner=$ANDROID_HOME/build-tools/$BUILD_TOOLS/apksigner
[[ -x $apksigner ]] || fail "no $apksigner"
upstream_cert=$("$apksigner" verify --print-certs "$upstream_jar" | grep 'certificate SHA-256')
built_cert=$("$apksigner" verify --print-certs "$apk" | grep 'certificate SHA-256')
[[ $built_cert == "$upstream_cert" ]] ||
  fail "the built APK is signed by '$built_cert', upstream's u2.jar by '$upstream_cert'"
for symbol in armEvents awaitEvents 'Lcom/wetest/uia2/stub/EventRing;'; do
  check_dex_has "$apk" "$symbol" "the built APK has no $symbol"
done
check_dex_has "$upstream_jar" 'Lcom/android/permission/FloatWindowManager;' \
  "upstream's u2.jar has no permission module, so the patch's removal of it needs another look"
for prefix in 'Lcom/android/permission/' 'Lcom/android/floatwindowpermission/'; do
  check_dex_lacks "$apk" "$prefix" "the built APK still has $prefix classes"
done

mkdir -p "$(dirname "$output")"
rm -f "$output" "$notices"
write_notices "$notices" "$clone" "$gradle_notices"
[[ -s $notices ]] || fail "wrote no $notices"
cp "$apk" "$output"
echo "$(sha256sum "$output" | cut -d ' ' -f 1)  $(basename "$output")"
