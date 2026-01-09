#!/bin/bash

# SF Park Deploy Script
# Usage: ./deploy.sh <destination_path>

set -e

if [ -z "$1" ]; then
    echo "Error: Destination path required"
    echo "Usage: $0 <destination_path>"
    exit 1
fi

DEST="$1"

echo "Deploying SF Park to: $DEST"

# Create destination directory if it doesn't exist
mkdir -p "$DEST"

# Copy static website files
cp -r index.html "$DEST/"
cp -r src "$DEST/"
cp -r styles.css "$DEST/"

# Copy any additional assets if they exist
if [ -d "assets" ]; then
    cp -r assets "$DEST/"
fi

if [ -d "images" ]; then
    cp -r images "$DEST/"
fi

echo "Deployment complete!"
echo "Site is ready at: $DEST"
