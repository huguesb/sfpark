#!/bin/bash
# VPS installation script for sfpark
#
# Runs in bwrap sandbox with:
#   /deploy    = unpacked archive (read-only)
#   $APP_DIR   = /opt/apps/sfpark/<variant> (read-write)
#
# Environment: APP, VARIANT, APP_DIR
#
# Note: nginx.conf uses $APP_DIR paths which are replaced with the actual
# path by webapp-deploy-receiver after the sandbox exits.

set -euo pipefail

echo "=== Installing sfpark on VPS ($VARIANT) ==="

# Create directories
mkdir -p "$APP_DIR"/www "$APP_DIR"/generated

# Copy static web assets
# NB: rsync without preserving metadata, to avoid Etag invalidation
rsync -r --checksum --delete /deploy/www/ "$APP_DIR"/www/
chmod -R ga+r "$APP_DIR/www"

# Generate nginx config using sandbox paths
# webapp-deploy-receiver will fix $APP_DIR/ -> actual path after sandbox exits
#
# Brotli support: nginx must have ngx_brotli module installed
# Install on Debian/Ubuntu: apt install libnginx-mod-http-brotli-static
# If brotli_static is not available, it's silently ignored and gzip_static is used
cat > $APP_DIR/nginx.conf <<EOF
# SF Park nginx config
# Included by vhost via: include /opt/apps/*/*/nginx.conf;

location = /sfpark {
    return 301 /sfpark/;
}

location = /sfpark/data.json {
    alias $APP_DIR/generated/data.json;
    # Prefer brotli, fallback to gzip (brotli ~20% smaller)
    # brotli_static on;  # TODO: enable once .br files are deployed
    gzip_static on;
    add_header Cache-Control "no-cache";
    etag on;
    gzip on;
    gzip_types application/json;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location = /sfpark/data-basemap.json {
    alias $APP_DIR/generated/data-basemap.json;
    # Prefer brotli, fallback to gzip (brotli ~20% smaller)
    # brotli_static on;  # TODO: enable once .br files are deployed
    gzip_static on;
    add_header Cache-Control "public, max-age=604800";  # 7 days - OSM data is stable
    etag on;
    gzip on;
    gzip_types application/json;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location /sfpark/ {
    alias $APP_DIR/www/;
    # brotli_static on;  # TODO: enable once .br files are deployed
    gzip_static on;
    add_header Cache-Control "no-cache";
    etag on;
    gzip on;
    gzip_types application/json text/css application/javascript;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}
EOF

echo "=== Done ==="
