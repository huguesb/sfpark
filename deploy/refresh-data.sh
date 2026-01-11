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
DATA_VERSION_FILE="$APP_DIR/generated/data.version"
BASEMAP_FILE="$APP_DIR/generated/data-basemap.json"
BASEMAP_VERSION_FILE="$APP_DIR/generated/data-basemap.version"
BASEMAP_MAX_AGE_DAYS=7

# Increment these when data format changes to force regeneration
# v3: merged street segments with schedules array + day index
DATA_FORMAT_VERSION="3"
BASEMAP_FORMAT_VERSION="2"

echo "[$(date)] Starting sfpark-gen ($VARIANT)..."

# Save previous hash if it exists
OLD_HASH=""
if [[ -f "$HASH_FILE" ]]; then
    OLD_HASH=$(cat "$HASH_FILE")
fi

# Check if main data format version changed
SHOULD_FORCE_REGEN=false
if [[ ! -f "$DATA_VERSION_FILE" ]] || [[ "$(cat "$DATA_VERSION_FILE")" != "$DATA_FORMAT_VERSION" ]]; then
    echo "[$(date)] Data format version changed (want v$DATA_FORMAT_VERSION), will force sync..."
    SHOULD_FORCE_REGEN=true
fi

# Generate main data (street sweeping, meters, zones)
"$APP_DIR/sfpark-gen" -output "$APP_DIR/generated/data" -timeout 120s
echo "$DATA_FORMAT_VERSION" > "$DATA_VERSION_FILE"

# Generate basemap if missing, wrong version, or older than 7 days
# OSM road data changes slowly, no need to refresh daily
SHOULD_REFRESH_BASEMAP=false
if [[ ! -f "$BASEMAP_FILE" ]]; then
    echo "[$(date)] Basemap not found, generating..."
    SHOULD_REFRESH_BASEMAP=true
elif [[ ! -f "$BASEMAP_VERSION_FILE" ]] || [[ "$(cat "$BASEMAP_VERSION_FILE")" != "$BASEMAP_FORMAT_VERSION" ]]; then
    echo "[$(date)] Basemap format version changed (want v$BASEMAP_FORMAT_VERSION), regenerating..."
    SHOULD_REFRESH_BASEMAP=true
elif [[ $(find "$BASEMAP_FILE" -mtime +$BASEMAP_MAX_AGE_DAYS 2>/dev/null) ]]; then
    echo "[$(date)] Basemap older than $BASEMAP_MAX_AGE_DAYS days, refreshing..."
    SHOULD_REFRESH_BASEMAP=true
fi

if [[ "$SHOULD_REFRESH_BASEMAP" == "true" ]]; then
    "$APP_DIR/sfpark-gen" -output "$APP_DIR/generated/data" -basemap -timeout 180s
    echo "$BASEMAP_FORMAT_VERSION" > "$BASEMAP_VERSION_FILE"
    echo "[$(date)] Basemap generated (format v$BASEMAP_FORMAT_VERSION)"
fi

# Check if data changed
NEW_HASH=""
if [[ -f "$HASH_FILE" ]]; then
    NEW_HASH=$(cat "$HASH_FILE")
fi

# Skip sync only if: main data unchanged AND basemap wasn't refreshed AND no format version change
if [[ "$OLD_HASH" == "$NEW_HASH" && -n "$NEW_HASH" && "$SHOULD_REFRESH_BASEMAP" != "true" && "$SHOULD_FORCE_REGEN" != "true" ]]; then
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
