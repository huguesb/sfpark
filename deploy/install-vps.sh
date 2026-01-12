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
# Brotli: Client requests .br files directly, nginx serves with Content-Encoding: br.
# Browser auto-decompresses. Legacy .json endpoints kept for backwards compatibility.
cat > $APP_DIR/nginx.conf <<EOF
# SF Park nginx config
# Included by vhost via: include /opt/apps/*/*/nginx.conf;

location = /sfpark {
    return 301 /sfpark/;
}

location = /sfpark/data.json {
    alias $APP_DIR/generated/data.json;
    gzip_static on;
    add_header Cache-Control "no-cache";
    etag on;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location = /sfpark/data.json.br {
    alias $APP_DIR/generated/data.json.br;
    add_header Content-Encoding br always;
    add_header Content-Type application/json always;
    add_header Cache-Control "no-cache";
    etag on;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location = /sfpark/data-basemap.json {
    alias $APP_DIR/generated/data-basemap.json;
    gzip_static on;
    add_header Cache-Control "no-cache";
    etag on;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location = /sfpark/data-basemap.json.br {
    alias $APP_DIR/generated/data-basemap.json.br;
    add_header Content-Encoding br always;
    add_header Content-Type application/json always;
    add_header Cache-Control "no-cache";
    etag on;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}

location /sfpark/ {
    alias $APP_DIR/www/;
    gzip_static on;
    add_header Cache-Control "no-cache";
    etag on;
    add_header Access-Control-Allow-Origin "*";
    add_header Access-Control-Allow-Methods "GET, OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type, If-None-Match";
}
EOF

echo "=== Done ==="
