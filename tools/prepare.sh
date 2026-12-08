#!/usr/bin/env bash
# Fetch every third-party piece the APK bundles, then pack them into the
# Android project. Works on Linux, macOS and CI (needs bash, curl, tar, xz,
# node and npm).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="$ROOT/tools/cache"
WORK="$ROOT/tools/.work"

NODE_VERSION="${NODE_VERSION:-24.22.1}"
UNKERNEL_VERSION="${UNKERNEL_VERSION:-0.3.0-261202-b033dc7}"
# xterm 4.19 is the last build without optional chaining / nullish coalescing,
# so it still parses in old system WebViews (Android 10 devices ship Chrome 79).
XTERM_VERSION="${XTERM_VERSION:-4.19.0}"
XTERM_FIT_VERSION="${XTERM_FIT_VERSION:-0.5.0}"
GH="${GH:-https://github.com}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
DEBIAN_SHA256="3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450"

NODE_URL="$GH/lanyi233/node-android-build/releases/download/node-android-arm64-24/node-android-arm64-$NODE_VERSION.tar.xz"
RELEASE_URL="$GH/pithings/unkernel/releases/download/v$UNKERNEL_VERSION"

mkdir -p "$CACHE/vendor" "$WORK"
cd "$WORK"

if [ ! -f "$CACHE/libnode.so" ]; then
  echo "== node $NODE_VERSION (arm64)"
  curl -fL --retry 3 -o node.tar.xz "$NODE_URL"
  rm -rf "nodejs-v$NODE_VERSION-android-arm64"
  tar -xJf node.tar.xz "nodejs-v$NODE_VERSION-android-arm64/bin/node"
  cp "nodejs-v$NODE_VERSION-android-arm64/bin/node" "$CACHE/libnode.so"
fi

if [ ! -f "$CACHE/unkernel/dist/cli.mjs" ]; then
  echo "== unkernel $UNKERNEL_VERSION"
  npm pack --silent --registry "$NPM_REGISTRY" "unkernel@$UNKERNEL_VERSION" >/dev/null
  rm -rf package unkernel
  tar -xzf unkernel-*.tgz
  mv package "$CACHE/unkernel"
fi

if [ ! -f "$CACHE/debian.erofs" ]; then
  echo "== debian image"
  curl -fL --retry 3 -o "$CACHE/debian.erofs" "$RELEASE_URL/debian.erofs"
  echo "$DEBIAN_SHA256  $CACHE/debian.erofs" | sha256sum -c -
fi

if [ ! -f "$CACHE/vendor/xterm.js" ]; then
  echo "== xterm $XTERM_VERSION"
  rm -rf xterm
  mkdir -p xterm
  (cd xterm && npm pack --silent --registry "$NPM_REGISTRY" "xterm@$XTERM_VERSION" "xterm-addon-fit@$XTERM_FIT_VERSION" >/dev/null)
  tar -xzf "xterm/xterm-$XTERM_VERSION.tgz" -C xterm
  mkdir -p xterm/fit
  tar -xzf "xterm/xterm-addon-fit-$XTERM_FIT_VERSION.tgz" -C xterm/fit
  cp xterm/package/lib/xterm.js xterm/package/css/xterm.css "$CACHE/vendor/"
  cp xterm/fit/package/lib/xterm-addon-fit.js "$CACHE/vendor/addon-fit.js"
fi

node "$ROOT/tools/pack.mjs"
echo "== done: app/src/main/assets/node and app/src/main/jniLibs/arm64-v8a"
