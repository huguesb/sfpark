#!/bin/bash
# VPS installation script for sfpark
# Runs as root on VPS after artifacts are synced to /opt/apps/sfpark/
#
# All artifacts stay in /opt/apps/sfpark/:
#   - sfpark-gen binary
#   - sfpark-gen.service (symlinked to /etc/systemd/system/)
#   - sfpark-gen.timer (symlinked to /etc/systemd/system/)
#   - nginx.conf (included by vhost via: include /opt/apps/*/nginx.conf;)
#   - Static assets (index.html, styles.css, src/)
#
# Web content goes to /srv/www/app.betakappaphi.com/sfpark/

set -euo pipefail

APP_DIR="/opt/apps/sfpark"
WEB_DIR="/srv/www/app.betakappaphi.com/sfpark"

echo "=== Installing sfpark ==="

# Ensure binary is executable
chmod 755 "$APP_DIR/sfpark-gen"

# Create web directory
echo "Creating web directory..."
mkdir -p "$WEB_DIR"

# Copy static assets
echo "Copying static assets..."
cp "$APP_DIR/index.html" "$WEB_DIR/"
cp "$APP_DIR/styles.css" "$WEB_DIR/"
mkdir -p "$WEB_DIR/src"
cp "$APP_DIR"/src/*.js "$WEB_DIR/src/"

# Set ownership for web content (http user needs write access for generated data)
chown -R http:http "$WEB_DIR"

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
if [[ -f "$WEB_DIR/data.json.gz" ]]; then
    echo "✓ Data generated successfully"
    ls -lh "$WEB_DIR"/data*.json*
else
    echo "✗ Data generation failed"
    exit 1
fi

echo "=== Installation complete ==="
echo "Timer status:"
systemctl status sfpark-gen.timer --no-pager || true
