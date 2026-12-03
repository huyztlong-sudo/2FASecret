#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="$ROOT/julybee-android"
TOOLS_DIR="${TOOLS_DIR:-$ROOT/.tools}"

# Prefer the reproducible toolchain created by bootstrap-tools.sh, while also
# accepting the equivalent paths used while preparing this project.
if [[ -x "$TOOLS_DIR/toolchain/jre/jre/bin/java" ]]; then
  JAVA_HOME="$TOOLS_DIR/toolchain/jre/jre"
  AAPT2="$TOOLS_DIR/toolchain/aaptjs3/bin/x64/linux/aapt2"
  ANDROID_JAR="$TOOLS_DIR/toolchain/minapk/tools/android.jar"
  ECJ_JAR="$TOOLS_DIR/toolchain/minapk/tools/ecj-3.45.0.jar"
  D8_JAR="$TOOLS_DIR/toolchain/minapk/tools/d8.jar"
  APKSIGNER_JAR="$TOOLS_DIR/toolchain/minapk/tools/apksigner.jar"
else
  if [[ -n "${JAVA_HOME:-}" ]]; then
    :
  elif [[ -x "$TOOLS_DIR/javajre-pkg/package/jre/bin/java" ]]; then
    JAVA_HOME="$TOOLS_DIR/javajre-pkg/package/jre"
  else
    JAVA_HOME="$TOOLS_DIR/jre/jre"
  fi
  AAPT2="${AAPT2:-$TOOLS_DIR/aaptjs3-pkg/package/bin/x64/linux/aapt2}"
  ANDROID_JAR="${ANDROID_JAR:-$TOOLS_DIR/minapk-pkg/package/tools/android.jar}"
  ECJ_JAR="${ECJ_JAR:-$TOOLS_DIR/minapk-pkg/package/tools/ecj-3.45.0.jar}"
  D8_JAR="${D8_JAR:-$TOOLS_DIR/minapk-pkg/package/tools/d8.jar}"
  APKSIGNER_JAR="${APKSIGNER_JAR:-$TOOLS_DIR/minapk-pkg/package/tools/apksigner.jar}"
fi

JAVA="$JAVA_HOME/bin/java"
KEYTOOL="$JAVA_HOME/bin/keytool"
BUILD="$PROJECT/build"
RELEASE="$ROOT/release"
KEYSTORE="${JULYBEE_KEYSTORE:-$TOOLS_DIR/signing/julybee-release.p12}"
KEY_ALIAS="${JULYBEE_KEY_ALIAS:-julybee}"
KEY_PASSWORD="${JULYBEE_KEY_PASSWORD:-julybee-local-build}"

for required in "$JAVA" "$KEYTOOL" "$AAPT2" "$ANDROID_JAR" "$ECJ_JAR" "$D8_JAR" "$APKSIGNER_JAR"; do
  if [[ ! -e "$required" ]]; then
    printf 'Missing build dependency: %s\nRun julybee-android/bootstrap-tools.sh first.\n' "$required" >&2
    exit 1
  fi
done

rm -rf "$BUILD"
mkdir -p "$BUILD/res" "$BUILD/classes" "$BUILD/dex" "$BUILD/gen" "$RELEASE" "$(dirname "$KEYSTORE")"

printf '[1/7] Compiling resources...\n'
"$AAPT2" compile --dir "$PROJECT/app/src/main/res" -o "$BUILD/res/compiled.zip"

printf '[2/7] Linking Android manifest and resources...\n'
"$AAPT2" link \
  --manifest "$PROJECT/app/src/main/AndroidManifest.xml" \
  -I "$ANDROID_JAR" \
  --min-sdk-version 26 \
  --target-sdk-version 36 \
  --version-code 1 \
  --version-name 1.0.0 \
  --auto-add-overlay \
  --java "$BUILD/gen" \
  --custom-package net.julybee.webapp \
  -o "$BUILD/base.apk" \
  "$BUILD/res/compiled.zip"

printf '[3/7] Compiling Java...\n'
"$JAVA" -jar "$ECJ_JAR" \
  -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$ANDROID_JAR" \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD/classes" \
  "$PROJECT/app/src/main/java/net/julybee/webapp/MainActivity.java" \
  "$BUILD/gen/net/julybee/webapp/R.java"

mapfile -d '' CLASS_FILES < <(find "$BUILD/classes" -name '*.class' -print0)
printf '[4/7] Converting %d class files to DEX...\n' "${#CLASS_FILES[@]}"
"$JAVA" -cp "$D8_JAR" com.android.tools.r8.D8 \
  --release \
  --min-api 26 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD/dex" \
  "${CLASS_FILES[@]}"

printf '[5/7] Packaging and aligning APK...\n'
cp "$BUILD/base.apk" "$BUILD/julybee-unsigned.apk"
(
  cd "$BUILD/dex"
  zip -q -X -u "$BUILD/julybee-unsigned.apk" classes.dex
)
python3 "$PROJECT/tools/zipalign.py" \
  "$BUILD/julybee-unsigned.apk" \
  "$BUILD/julybee-aligned.apk"

if [[ ! -f "$KEYSTORE" ]]; then
  printf 'Creating local release signing key...\n'
  "$KEYTOOL" -genkeypair \
    -keystore "$KEYSTORE" \
    -storetype PKCS12 \
    -storepass "$KEY_PASSWORD" \
    -keypass "$KEY_PASSWORD" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=JulyBee, O=JulyBee, C=VN"
fi

printf '[6/7] Signing APK...\n'
"$JAVA" -jar "$APKSIGNER_JAR" sign \
  --ks "$KEYSTORE" \
  --ks-type PKCS12 \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASSWORD" \
  --key-pass "pass:$KEY_PASSWORD" \
  --v1-signing-enabled false \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --v4-signing-enabled false \
  --out "$RELEASE/JulyBee.apk" \
  "$BUILD/julybee-aligned.apk"

printf '[7/7] Verifying APK...\n'
"$JAVA" -jar "$APKSIGNER_JAR" verify --verbose --print-certs "$RELEASE/JulyBee.apk"
"$AAPT2" dump badging "$RELEASE/JulyBee.apk" | sed -n '1,12p'
sha256sum "$RELEASE/JulyBee.apk"
ls -lh "$RELEASE/JulyBee.apk"
printf 'Done: %s\n' "$RELEASE/JulyBee.apk"
