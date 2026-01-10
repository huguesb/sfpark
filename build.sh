#!/bin/bash
# Build script for sfpark-gen CLI tool
# Runs on buro.alx as builder user (has GOPATH, GOCACHE set)
#
# Produces (in dist/, rsynced to /opt/apps/sfpark/ on VPS):
#   sfpark-gen           - CLI binary
#   install.sh           - VPS installation script
#   nginx.conf           - nginx location config (included by vhost)
#   sfpark-gen.service   - systemd oneshot service
#   sfpark-gen.timer     - systemd hourly timer
#   index.html           - Static web assets
#   styles.css
#   src/*.js

set -euo pipefail

echo "=== Building sfpark-gen ==="

# Build Go binary
echo "Building Go binary..."
CGO_ENABLED=0 go build -ldflags="-s -w" -o sfpark-gen ./cmd/sfpark-gen

# Create dist directory
mkdir -p dist/src

# Copy artifacts
echo "Copying artifacts to dist/..."
cp sfpark-gen dist/
cp deploy/install.sh dist/
cp deploy/nginx.conf dist/
cp deploy/sfpark-gen.service dist/
cp deploy/sfpark-gen.timer dist/

# Copy static web assets
echo "Copying static assets..."
cp index.html dist/
cp styles.css dist/
cp src/*.js dist/src/

# Make scripts executable
chmod +x dist/sfpark-gen dist/install.sh

echo "=== Build complete ==="
ls -laR dist/
