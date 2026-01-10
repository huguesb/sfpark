#!/bin/bash
# Buro installation script for sfpark
#
# Run from: /var/lib/builder/deploy/sfpark (after rsync from build)
#
# Installs:
#   /opt/apps/sfpark/sfpark-gen       - Tile generator binary
#   /opt/apps/sfpark/refresh-data.sh - Rsync helper
#   /var/lib/builder/sfpark/          - Runtime data
#   systemd timer running as builder

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="/opt/apps/sfpark"
DATA_DIR="/var/lib/builder/sfpark"
VPS_HOST="app.betakappaphi.com"

echo "=== Installing sfpark on buro ==="

mkdir -p "$APP_DIR"
mkdir -p "$DATA_DIR/generated"

cp \
  "$DEPLOY_DIR/sfpark-gen" \
  "$DEPLOY_DIR/refresh-data.sh" \
  "$APP_DIR/"

sudo cp \
  "$DEPLOY_DIR/sfpark-gen.service" \
  "$DEPLOY_DIR/sfpark-gen.timer" \
  /etc/systemd/system/

sudo systemctl daemon-reload
sudo systemctl enable --now sfpark-gen.timer

echo "Kicking off data generation (background)..."
sudo systemctl start --no-block sfpark-gen.service
