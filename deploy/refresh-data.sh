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

DATA_FILE="$APP_DIR/generated/data.json"
BASEMAP_FILE="$APP_DIR/generated/data-basemap.json"
BASEMAP_MAX_AGE_DAYS=7

echo "[$(date)] Starting sfpark-gen ($VARIANT)..."

# Get expected versions from sfpark-gen
EXPECTED_VERSIONS=$("$APP_DIR/sfpark-gen" -version)
EXPECTED_DATA_VERSION=$(echo "$EXPECTED_VERSIONS" | jq -r '.data')
EXPECTED_BASEMAP_VERSION=$(echo "$EXPECTED_VERSIONS" | jq -r '.basemap')

# Get current versions from existing files (0 if file missing or no version field)
CURRENT_DATA_VERSION=0
CURRENT_BASEMAP_VERSION=0

if [[ -f "$DATA_FILE" ]]; then
    CURRENT_DATA_VERSION=$(jq -r '.v // 0' "$DATA_FILE" 2>/dev/null || echo 0)
fi

if [[ -f "$BASEMAP_FILE" ]]; then
    CURRENT_BASEMAP_VERSION=$(jq -r '.v // 0' "$BASEMAP_FILE" 2>/dev/null || echo 0)
fi

# Save previous checksum for change detection
OLD_HASH=""
if [[ -f "$DATA_FILE" ]]; then
    OLD_HASH=$(sha256sum "$DATA_FILE" | cut -d' ' -f1)
fi

# Determine if basemap needs refresh (version mismatch OR older than 7 days)
NEED_BASEMAP=false
if [[ "$CURRENT_BASEMAP_VERSION" != "$EXPECTED_BASEMAP_VERSION" ]]; then
    echo "[$(date)] Basemap version mismatch (have v$CURRENT_BASEMAP_VERSION, want v$EXPECTED_BASEMAP_VERSION)"
    NEED_BASEMAP=true
elif [[ $(find "$BASEMAP_FILE" -mtime +$BASEMAP_MAX_AGE_DAYS 2>/dev/null) ]]; then
    echo "[$(date)] Basemap older than $BASEMAP_MAX_AGE_DAYS days, refreshing..."
    NEED_BASEMAP=true
fi

# Always generate main data (SF gov/SFMTA data may change frequently)
# Basemap only regenerated when version changes or stale
GEN_FLAGS="-output $APP_DIR/generated/data -timeout 180s"

if [[ "$NEED_BASEMAP" == "true" ]]; then
    echo "[$(date)] Generating data and basemap (parallel)..."
    "$APP_DIR/sfpark-gen" $GEN_FLAGS -basemap
else
    echo "[$(date)] Generating data..."
    "$APP_DIR/sfpark-gen" $GEN_FLAGS
fi

# Check if data changed
NEW_HASH=""
if [[ -f "$DATA_FILE" ]]; then
    NEW_HASH=$(sha256sum "$DATA_FILE" | cut -d' ' -f1)
fi

# Skip sync only if: main data unchanged AND basemap wasn't refreshed
if [[ "$OLD_HASH" == "$NEW_HASH" && -n "$NEW_HASH" && "$NEED_BASEMAP" != "true" ]]; then
    echo "[$(date)] Data unchanged (hash: ${NEW_HASH:0:8}...), skipping sync"
    exit 0
fi

echo "[$(date)] Data changed, syncing to VPS..."

# Use -r (not -a) to avoid preserving metadata, which would reset nginx etags
# --checksum ensures we only transfer changed content
# -i shows itemized changes: >f means file transferred, c=checksum, s=size, t=time
rsync -rz --checksum --delete -vi \
    "$APP_DIR/generated/" \
    "builder@$VPS_HOST:/opt/apps/sfpark/$VARIANT/generated/"

echo "[$(date)] Done"
