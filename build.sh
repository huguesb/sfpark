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

mkdir -p "$STAGING_DIR/www"

# Install JS dependencies (rbush for spatial indexing)
echo "Installing JS dependencies..."
cd "$SCRIPT_DIR" && bun install --frozen-lockfile

# Bundle JavaScript with Bun (single file, minified)
echo "Bundling JavaScript..."
bun build "$SCRIPT_DIR/src/main.js" \
    --outdir "$STAGING_DIR/www" \
    --minify

# Add content hash to bundle name for cache busting
HASH=$(sha256sum "$STAGING_DIR/www/main.js" | cut -c1-8)
BUNDLE_NAME="app-${HASH}.js"
mv "$STAGING_DIR/www/main.js" "$STAGING_DIR/www/$BUNDLE_NAME"
echo "Generated bundle: $BUNDLE_NAME"

# Copy and update index.html with bundle reference
sed 's|<script type="module" src="src/main.js[^"]*"></script>|<script src="'"$BUNDLE_NAME"'"></script>|' \
    "$SCRIPT_DIR/index.html" > "$STAGING_DIR/www/index.html"

# Copy install scripts
echo "Copying to $STAGING_DIR..."
cp "$SCRIPT_DIR"/deploy/*.sh "$STAGING_DIR/"

# Copy systemd units (for buro)
cp "$SCRIPT_DIR/deploy/sfpark-gen.service" "$STAGING_DIR/"
cp "$SCRIPT_DIR/deploy/sfpark-gen.timer" "$STAGING_DIR/"

# Copy nginx config (for vps)
cp "$SCRIPT_DIR/deploy/nginx.conf" "$STAGING_DIR/"

# Copy CSS (for vps)
cp "$SCRIPT_DIR/styles.css" "$STAGING_DIR/www/"

# Copy binary (for buro)
cp "$SCRIPT_DIR/sfpark-gen" "$STAGING_DIR/"

echo "=== Build complete ==="
ls -la "$STAGING_DIR"
ls -la "$STAGING_DIR/www"
