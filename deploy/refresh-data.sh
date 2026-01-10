#!/bin/bash
set -euo pipefail

DATA_DIR="/var/lib/builder/sfpark"
VPS_HOST="app.betakappaphi.com"

echo "[$(date)] Starting sfpark-gen..."

/opt/apps/sfpark/sfpark-gen -output "$DATA_DIR/generated/data" -timeout 120s

echo "[$(date)] Syncing tiles to VPS..."

rsync -avz --checksum --delete \
    "$DATA_DIR/generated/" \
    "builder@$VPS_HOST:/opt/apps/sfpark/generated/"

echo "[$(date)] Done"
