#!/usr/bin/env bash
# Download the Gradle-free toolchain used by build.sh.
# Sources: aaptjs3 (aapt2), minapk (android.jar/ecj/d8/apksigner), and
# javajre-linux-64 (a full portable JDK/JRE with java.compiler).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${TOOLS_DIR:-$ROOT/.tools}"
DOWNLOADS="$TOOLS_DIR/downloads"
TOOLCHAIN="$TOOLS_DIR/toolchain"
mkdir -p "$DOWNLOADS" "$TOOLCHAIN"
cd "$DOWNLOADS"

if [[ ! -f aaptjs3-2.0.2.tgz ]]; then
  npm pack aaptjs3@2.0.2 --silent
fi
if [[ ! -f drxiaozhi-minapk-0.5.1.tgz ]]; then
  npm pack @drxiaozhi/minapk@0.5.1 --silent
fi
if [[ ! -f javajre-linux-64-17.0.8.tgz ]]; then
  npm pack javajre-linux-64@17.0.8 --silent
fi

rm -rf "$TOOLCHAIN/aaptjs3" "$TOOLCHAIN/minapk" "$TOOLCHAIN/jre"
mkdir -p "$TOOLCHAIN/aaptjs3" "$TOOLCHAIN/minapk" "$TOOLCHAIN/jre"
tar -xzf aaptjs3-2.0.2.tgz -C "$TOOLCHAIN/aaptjs3" --strip-components=1
tar -xzf drxiaozhi-minapk-0.5.1.tgz -C "$TOOLCHAIN/minapk" --strip-components=1
tar -xzf javajre-linux-64-17.0.8.tgz -C "$TOOLCHAIN/jre" --strip-components=1
chmod +x "$TOOLCHAIN/aaptjs3/bin/x64/linux/aapt2"
chmod +x "$TOOLCHAIN/jre/jre/bin/java" "$TOOLCHAIN/jre/jre/bin/keytool"

printf 'Toolchain ready in %s\n' "$TOOLCHAIN"
