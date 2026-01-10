#!/bin/bash
# Build script for sfpark
#
# Usage: ./build.sh <staging-dir>
#
# Populates staging dir with everything needed for deployment.
# Contents are rsynced to /var/lib/builder/deploy/sfpark on both buro and vps.

set -euo pipefail

if [[ $# -ne 1 ]]; then
    echo "Usage: $0 <staging-dir>"
    exit 1
fi

STAGING_DIR="$1"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== Building sfpark ==="

# Build Go binary
echo "Building sfpark-gen..."
CGO_ENABLED=0 go build -ldflags="-s -w" -o "$SCRIPT_DIR/sfpark-gen" ./cmd/sfpark-gen

mkdir -p "$STAGING_DIR/www/src"

# Copy install scripts
echo "Copying to $STAGING_DIR..."
cp "$SCRIPT_DIR"/deploy/*.sh "$STAGING_DIR/"

# Copy systemd units (for buro)
cp "$SCRIPT_DIR/deploy/sfpark-gen.service" "$STAGING_DIR/"
cp "$SCRIPT_DIR/deploy/sfpark-gen.timer" "$STAGING_DIR/"

# Copy nginx config (for vps)
cp "$SCRIPT_DIR/deploy/nginx.conf" "$STAGING_DIR/"

# Copy static web assets (for vps)
cp "$SCRIPT_DIR/index.html" "$SCRIPT_DIR/styles.css" "$STAGING_DIR/www/"
cp "$SCRIPT_DIR/src/"*.js "$STAGING_DIR/www/src/"

# Copy binary (for buro)
cp "$SCRIPT_DIR/sfpark-gen" "$STAGING_DIR/"

echo "=== Build complete ==="
ls -laR "$STAGING_DIR"
