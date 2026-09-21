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
echo "Building RTX Spark AI test packages for Apple Silicon and Intel."
npm ci
npm test
npm run typecheck
npm run dist:mac
echo "The DMG/ZIP packages and checksums are in the dist folder."
echo "These preview packages use ad-hoc signing and are not Apple-notarized."
open dist
