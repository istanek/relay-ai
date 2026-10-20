#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Run this script on your Mac. On Windows use npm run dist."
  exit 1
fi
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo "Install Node.js 24 LTS from https://nodejs.org, then run this script again."
  exit 1
fi
arch="$(node -p 'process.arch')"
node scripts/check-ci-host.mjs --expected-platform=darwin --expected-arch="$arch"
echo "Building a Relay AI macOS $arch preview. This can take several minutes."
npm ci
node scripts/check-ci-host.mjs --expected-platform=darwin --expected-arch="$arch" --native-modules
npm run lint
npm test
npm run typecheck
npm run dist:mac -- --arch="$arch"
app="dist/mac/Relay AI.app"
if [[ "$arch" == "arm64" ]]; then app="dist/mac-arm64/Relay AI.app"; fi
native_arch="$arch"
if [[ "$arch" == "x64" ]]; then native_arch="x86_64"; fi
/usr/bin/lipo -verify_arch "$native_arch" "$app/Contents/MacOS/Relay AI"
/usr/bin/codesign --verify --deep --strict "$app"
echo "The DMG/ZIP packages and checksums are in the dist folder."
echo "These preview packages use ad-hoc signing and are not Apple-notarized."
echo "Open and test the app following docs/MACOS-PREVIEW.md."
open dist
