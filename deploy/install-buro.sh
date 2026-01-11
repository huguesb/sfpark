#!/bin/bash
# Buro installation script for sfpark
#
# Runs in bwrap sandbox with:
#   /deploy   = unpacked archive (read-only)
#   $APP_DIR  = /opt/apps/<APP>/<VARIANT> (read-write)
#
# Environment: APP, VARIANT, APP_DIR

set -euo pipefail

echo "=== Installing sfpark on buro ($VARIANT) ==="

# Copy binaries and scripts to app directory
cp \
  /deploy/sfpark-gen \
  /deploy/refresh-data.sh \
  "$APP_DIR/"

chmod +x "$APP_DIR"/sfpark-gen "$APP_DIR"/refresh-data.sh

# Create data directory marker (actual dir is outside sandbox)
mkdir -p "$APP_DIR"/generated "$APP_DIR/.systemd"

cat > "$APP_DIR/.systemd/sfpark-gen.service" <<EOF
[Unit]
Description=SF Park Data Refresh
After=network-online.target

[Service]
Type=oneshot
ExecStart=$APP_DIR/refresh-data.sh
StandardOutput=journal
StandardError=journal
EOF

cat > "$APP_DIR/.systemd/sfpark-gen.timer" <<EOF
[Unit]
Description=SF Park Data Refresh Timer

[Timer]
OnCalendar=hourly
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=default.target
EOF

echo "=== Done ==="
