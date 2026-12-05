#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK}"
jdk="${JAVA_HOME:?Set JAVA_HOME to JDK 17 or newer}/bin"
platform="$sdk/platforms/android-35/android.jar"
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
mkdir -p dist/android .local/android
export JAVA_HOME
output=$(mktemp -d "$PWD/.local/android/build.XXXXXXXX")
trap 'rm -rf "$output"' EXIT
mkdir "$output/classes" "$output/dex"
sources=()
while IFS= read -r -d '' file; do sources+=("$file"); done < <(find android/src -name '*.java' -print0)
"$jdk/javac" --release 17 -classpath "$platform" -d "$output/classes" "${sources[@]}"
"$jdk/jar" cf "$output/classes.jar" -C "$output/classes" .
"$tools/d8" --min-api 26 --lib "$platform" --output "$output/dex" "$output/classes.jar"
"$tools/aapt2" link -o "$output/unsigned.apk" -I "$platform" --manifest android/AndroidManifest.xml
(cd "$output/dex" && zip -q ../unsigned.apk classes.dex)
"$tools/zipalign" -f 4 "$output/unsigned.apk" "$output/aligned.apk"
if [[ ! -f .local/android/demo.p12 ]]; then
  "$jdk/keytool" -genkeypair -storetype PKCS12 -keystore .local/android/demo.p12 -storepass android \
    -keypass android -alias cueledger-lab -dname 'CN=CueLedger Lab' -keyalg RSA -keysize 2048 -validity 3650
fi
"$tools/apksigner" sign --ks .local/android/demo.p12 --ks-pass pass:android --out "$output/signed.apk" "$output/aligned.apk"
"$tools/apksigner" verify "$output/signed.apk"
mv "$output/signed.apk" dist/android/cueledger.apk
printf 'Built %s\n' "$PWD/dist/android/cueledger.apk"
