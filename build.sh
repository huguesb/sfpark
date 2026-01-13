#!/bin/bash
# Build script for sfpark
#
# Builds all artifacts into ./dist/ for deployment via wdc.
#
# The dist directory contains:
#   www/           - Static web assets (JS bundle, CSS, index.html)
#   sfpark-gen     - Data generator binary (for buro)
#   *.sh           - Install scripts
#   *.service      - systemd units (for buro)
#   *.timer
#   nginx.conf     - nginx config fragment (for vps)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="$SCRIPT_DIR/dist"

echo "=== Building sfpark ==="

# Clean and create dist directory
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR/www"

# Build Go binary
echo "Building sfpark-gen..."
# Get version from jj (preferred) or git as fallback
if command -v jj &>/dev/null && jj root &>/dev/null 2>&1; then
    # Use jj change id (stable across rebases) + short commit for uniqueness
    # --ignore-working-copy avoids snapshot errors on read-only filesystems
    VCS_REV=$(jj log -r @ --no-graph --ignore-working-copy -T 'change_id.short() ++ " " ++ commit_id.short()' 2>/dev/null) || \
    VCS_REV=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
else
    VCS_REV=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
fi
CGO_ENABLED=0 go build -ldflags="-s -w -X 'main.VCSRevision=$VCS_REV'" -o "$DIST_DIR/sfpark-gen" ./cmd/sfpark-gen

# Install JS dependencies (rbush for spatial indexing)
echo "Installing JS dependencies..."
cd "$SCRIPT_DIR" && bun install --frozen-lockfile

# Bundle JavaScript with Bun (single file, minified)
echo "Bundling JavaScript..."
bun build "$SCRIPT_DIR/src/main.js" \
    --outdir "$DIST_DIR/www" \
    --minify

# Add content hash to bundle name for cache busting
HASH=$(sha256sum "$DIST_DIR/www/main.js" | cut -c1-8)
BUNDLE_NAME="app-${HASH}.js"
mv "$DIST_DIR/www/main.js" "$DIST_DIR/www/$BUNDLE_NAME"
echo "Generated bundle: $BUNDLE_NAME"

# Copy and update index.html with bundle reference
sed 's|<script type="module" src="src/main.js[^"]*"></script>|<script src="'"$BUNDLE_NAME"'"></script>|' \
    "$SCRIPT_DIR/index.html" > "$DIST_DIR/www/index.html"

# Copy CSS
cp "$SCRIPT_DIR/styles.css" "$DIST_DIR/www/"

# Copy deploy scripts (nginx.conf is generated during install)
cp "$SCRIPT_DIR"/deploy/*.sh "$DIST_DIR/"

echo "=== Build complete ==="
ls -la "$DIST_DIR"
ls -la "$DIST_DIR/www"
