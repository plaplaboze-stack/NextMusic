#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK_CACHE="$HOME/.android_build"
ANDROID_JAR="$SDK_CACHE/android-34.jar"
KEYSTORE="$SDK_CACHE/debug.keystore"

if [ -d "$ROOT/web-ui/src" ] && command -v esbuild >/dev/null 2>&1; then
  (cd "$ROOT/web-ui" && esbuild src/app.tsx --bundle --minify --format=iife --jsx=automatic --alias:@="$ROOT/web-ui/src" --outfile="$ROOT/android-apk/assets/lg-real.js")
fi

cd "$ROOT/android-apk"
mkdir -p build/flat build/gen build/classes build/dex
rm -rf build/flat/* build/classes/* build/dex/* build/unsigned.apk
aapt2 compile res/mipmap-xxxhdpi/ic_launcher.png -o build/flat/
aapt2 link -o build/unsigned.apk --manifest AndroidManifest.xml -A assets -I "$ANDROID_JAR" --java build/gen build/flat/*.flat
javac -encoding UTF-8 -source 11 -target 11 -cp "$ANDROID_JAR" -d build/classes src/com/pulsemusic/host/*.java build/gen/com/pulsemusic/host/R.java
d8 --min-api 26 --lib "$ANDROID_JAR" --output build/dex $(find build/classes -name '*.class')
(cd build/dex && zip -j ../unsigned.apk classes.dex)
if command -v zipalign >/dev/null 2>&1; then
  zipalign -f -p 4 build/unsigned.apk build/aligned.apk && mv build/aligned.apk build/unsigned.apk
fi
apksigner sign --ks "$KEYSTORE" --ks-pass pass:android --out "$ROOT/NextMusic.apk" build/unsigned.apk
ls -lh "$ROOT/NextMusic.apk"
