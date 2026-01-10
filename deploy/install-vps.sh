#!/bin/bash
# VPS installation script for sfpark
#
# Run from: /var/lib/builder/deploy/sfpark (after rsync from build)
#
# Installs:
#   /opt/apps/sfpark/nginx.conf    - Included by vhost
#   /opt/apps/sfpark/www/          - Static web assets
#   /opt/apps/sfpark/tiles/        - Created for rsync target

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="/opt/apps/sfpark"

echo "=== Installing sfpark on VPS ==="

# Create directories
mkdir -p "$APP_DIR/www" "$APP_DIR/tiles"

# Rsync static web assets
rsync -av --delete "$DEPLOY_DIR/www/" "$APP_DIR/www/"

# Copy nginx config
cp "$DEPLOY_DIR/nginx.conf" "$APP_DIR/"

echo "✓ Done"
