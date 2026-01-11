#!/bin/bash
# Refresh sfpark data and sync to VPS
#
# Called by systemd timer (sfpark-gen.timer or sfpark-staging-gen.timer)
# Determines variant from script location.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
VARIANT=$(basename "$SCRIPT_DIR")  # "main" or "staging"
APP_DIR="$SCRIPT_DIR"
VPS_HOST="app.betakappaphi.com"

HASH_FILE="$APP_DIR/generated/data.hash"

echo "[$(date)] Starting sfpark-gen ($VARIANT)..."

# Save previous hash if it exists
OLD_HASH=""
if [[ -f "$HASH_FILE" ]]; then
    OLD_HASH=$(cat "$HASH_FILE")
fi

"$APP_DIR/sfpark-gen" -output "$APP_DIR/generated/data" -timeout 120s

# Check if data changed
NEW_HASH=""
if [[ -f "$HASH_FILE" ]]; then
    NEW_HASH=$(cat "$HASH_FILE")
fi

if [[ "$OLD_HASH" == "$NEW_HASH" && -n "$NEW_HASH" ]]; then
    echo "[$(date)] Data unchanged (hash: ${NEW_HASH:0:8}...), skipping sync"
    exit 0
fi

echo "[$(date)] Data changed, syncing to VPS..."

# Use -r (not -a) to avoid preserving metadata, which would reset nginx etags
# --checksum ensures we only transfer changed content
rsync -rz --checksum --delete \
    "$APP_DIR/generated/" \
    "builder@$VPS_HOST:/opt/apps/sfpark/$VARIANT/generated/"

echo "[$(date)] Done"
