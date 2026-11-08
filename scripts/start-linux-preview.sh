#!/usr/bin/env bash
# Keep profile selection separate from settings: config.env is loaded by Relay.
# Usage: start-linux-preview.sh APPIMAGE PROFILE DEFAULT_WORKSPACE [Electron flags]
set -euo pipefail
if [ "$#" -lt 3 ]; then
  echo 'Usage: start-linux-preview.sh APPIMAGE PROFILE DEFAULT_WORKSPACE [Electron flags]' >&2
  exit 2
fi
relay_image="$1"
relay_profile="$2"
relay_workspace="$3"
shift 3
for relay_path in "$relay_image" "$relay_profile" "$relay_workspace"; do
  case "$relay_path" in /*) ;; *) echo 'Preview paths must be absolute.' >&2; exit 2 ;; esac
done
if [ ! -x "$relay_image" ]; then
  echo 'Relay AppImage is missing or not executable.' >&2
  exit 1
fi
mkdir -p "$relay_profile" "$relay_workspace"
export SPARK_CHAT_PROFILE="$relay_profile" SPARK_CHAT_DB="$relay_profile/spark-chat.db"
export SPARK_CHAT_CONFIG_FILE="$relay_profile/config.env" SPARK_AGENT_HOME="$relay_profile/agent"
# Preserve the preview's original workspace until the user saves a different one.
# Never source config.env: its values are data, not shell commands.
if [ ! -f "$SPARK_CHAT_CONFIG_FILE" ] || ! grep -Eq '^[[:space:]]*AGENT_WORKSPACE[[:space:]]*=' "$SPARK_CHAT_CONFIG_FILE"; then
  export AGENT_WORKSPACE="$relay_workspace"
fi
# Do not export LLM_ENDPOINTS, model settings, discovery or TypeSafe defaults.
# Environment overrides win over saved settings in the desktop loader.
exec "$relay_image" "$@"
