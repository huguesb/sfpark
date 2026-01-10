#!/bin/bash
# VPS installation script for sfpark
# Runs as root on VPS after artifacts are synced to /opt/apps/sfpark/
#
# All artifacts stay in /opt/apps/sfpark/:
#   - sfpark-gen binary
#   - sfpark-gen.service (symlinked to /etc/systemd/system/)
#   - sfpark-gen.timer (symlinked to /etc/systemd/system/)
#   - nginx.conf (included by vhost via: include /opt/apps/*/nginx.conf;)
#
# Data output goes to /srv/www/app.betakappaphi.com/sfpark/

set -euo pipefail

APP_DIR="/opt/apps/sfpark"
DATA_DIR="/srv/www/app.betakappaphi.com/sfpark"

echo "=== Installing sfpark ==="

# Ensure binary is executable
chmod 755 "$APP_DIR/sfpark-gen"

# Create data directory
echo "Creating data directory..."
mkdir -p "$DATA_DIR"
chown http:http "$DATA_DIR"

# Symlink systemd units (keeps originals in APP_DIR for easy updates)
echo "Linking systemd units..."
ln -sf "$APP_DIR/sfpark-gen.service" /etc/systemd/system/sfpark-gen.service
ln -sf "$APP_DIR/sfpark-gen.timer" /etc/systemd/system/sfpark-gen.timer

# Reload systemd
systemctl daemon-reload

# Enable and start timer
echo "Enabling sfpark-gen timer..."
systemctl enable sfpark-gen.timer
systemctl start sfpark-gen.timer

# Generate initial data (run synchronously to ensure data exists)
echo "Generating initial data..."
systemctl start sfpark-gen.service

# Verify data was created
if [[ -f "$DATA_DIR/data.json.gz" ]]; then
    echo "✓ Data generated successfully"
    ls -lh "$DATA_DIR"/data*.json*
else
    echo "✗ Data generation failed"
    exit 1
fi

echo "=== Installation complete ==="
echo "Timer status:"
systemctl status sfpark-gen.timer --no-pager || true
