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

echo "[$(date)] Starting sfpark-gen ($VARIANT)..."

"$APP_DIR/sfpark-gen" -output "$APP_DIR/generated/data" -timeout 120s

echo "[$(date)] Syncing to VPS..."

rsync -avz --checksum --delete \
    "$APP_DIR/generated/" \
    "builder@$VPS_HOST:/opt/apps/sfpark/$VARIANT/generated/"

echo "[$(date)] Done"
