/**
 * BasemapRenderer - Renders roads and labels from vector tiles
 *
 * Ultra-minimal basemap: just roads (light gray lines) and optionally street labels.
 * No buildings, water, parks, or other features - let the data shine through.
 */

// Road class styling (from OpenMapTiles schema)
const ROAD_STYLES = {
    // Major roads - thicker, slightly darker
    motorway: { width: 4, color: '#c0c0c0', minZoom: 5 },
    trunk: { width: 3.5, color: '#c8c8c8', minZoom: 7 },
    primary: { width: 3, color: '#d0d0d0', minZoom: 9 },
    secondary: { width: 2.5, color: '#d8d8d8', minZoom: 10 },
    tertiary: { width: 2, color: '#e0e0e0', minZoom: 11 },

    // Minor roads - thinner
    residential: { width: 1.5, color: '#e8e8e8', minZoom: 12 },
    living_street: { width: 1.5, color: '#e8e8e8', minZoom: 13 },
    service: { width: 1, color: '#ececec', minZoom: 14 },
    unclassified: { width: 1.5, color: '#e8e8e8', minZoom: 12 },

    // Paths (very subtle)
    path: { width: 0.5, color: '#f0f0f0', minZoom: 15 },
    footway: { width: 0.5, color: '#f0f0f0', minZoom: 15 },
    cycleway: { width: 0.5, color: '#f0f0f0', minZoom: 15 },
    pedestrian: { width: 1, color: '#ececec', minZoom: 14 },

    // Default for unknown types
    default: { width: 1, color: '#e8e8e8', minZoom: 12 }
};

// Label styling
const LABEL_STYLE = {
    font: '11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    color: '#666',
    haloColor: '#fff',
    haloWidth: 2,
    minZoom: 14
};

const TILE_SIZE = 256;

export class BasemapRenderer {
    constructor() {
        // Pre-compute label collision rects for this frame
        this._labelRects = [];
    }

    /**
     * Render basemap for current viewport
     * @param {CanvasRenderingContext2D} ctx Canvas context
     * @param {ViewportController} viewport Viewport controller
     * @param {TileManager} tileManager Tile manager
     */
    render(ctx, viewport, tileManager) {
        const visibleTiles = viewport.getVisibleTiles();
        const { minX, maxX, minY, maxY, z } = visibleTiles;

        // Clear label rects for this frame
        this._labelRects = [];

        // Collect all roads from visible tiles
        const roads = [];
        const labels = [];

        for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
                const tile = tileManager.getTile(z, x, y);
                if (!tile || !tile.layers) continue;

                // Get transportation layer (roads)
                const transportLayer = tile.layers.transportation || tile.layers.road;
                if (transportLayer) {
                    for (const feature of transportLayer.features) {
                        if (feature.type !== 2) continue; // Only lines

                        const roadClass = feature.properties.class || 'default';
                        const style = ROAD_STYLES[roadClass] || ROAD_STYLES.default;

                        if (z < style.minZoom) continue;

                        // Transform geometry to screen coordinates
                        for (const ring of feature.geometry) {
                            const screenCoords = ring.map(pt => {
                                const lng = this._tilePxToLng(x, pt.x, z);
                                const lat = this._tilePxToLat(y, pt.y, z);
                                return viewport.latLngToPixel(lat, lng);
                            });

                            roads.push({
                                coords: screenCoords,
                                style,
                                z: this._getRoadZ(roadClass)
                            });
                        }
                    }
                }

                // Get transportation_name layer (road labels)
                const nameLayer = tile.layers.transportation_name;
                if (nameLayer && z >= LABEL_STYLE.minZoom) {
                    for (const feature of nameLayer.features) {
                        const name = feature.properties.name;
                        if (!name) continue;

                        // Get center point of the line
                        for (const ring of feature.geometry) {
                            if (ring.length < 2) continue;

                            // Use midpoint of first segment
                            const midIdx = Math.floor(ring.length / 2);
                            const pt = ring[midIdx];

                            const lng = this._tilePxToLng(x, pt.x, z);
                            const lat = this._tilePxToLat(y, pt.y, z);
                            const screenPt = viewport.latLngToPixel(lat, lng);

                            // Calculate angle from segment
                            let angle = 0;
                            if (midIdx > 0) {
                                const prevPt = ring[midIdx - 1];
                                const prevLng = this._tilePxToLng(x, prevPt.x, z);
                                const prevLat = this._tilePxToLat(y, prevPt.y, z);
                                const prevScreen = viewport.latLngToPixel(prevLat, prevLng);

                                angle = Math.atan2(
                                    screenPt.y - prevScreen.y,
                                    screenPt.x - prevScreen.x
                                );

                                // Keep text readable (not upside-down)
                                if (angle > Math.PI / 2) angle -= Math.PI;
                                if (angle < -Math.PI / 2) angle += Math.PI;
                            }

                            labels.push({
                                text: name,
                                x: screenPt.x,
                                y: screenPt.y,
                                angle
                            });
                        }
                    }
                }
            }
        }

        // Sort roads by z-order (draw minor roads first, major roads on top)
        roads.sort((a, b) => a.z - b.z);

        // Draw roads
        this._drawRoads(ctx, roads, z);

        // Draw labels (with collision detection)
        this._drawLabels(ctx, labels);
    }

    /**
     * Draw road lines
     * @private
     */
    _drawRoads(ctx, roads, zoom) {
        // Scale line widths based on zoom
        const zoomScale = Math.pow(1.2, zoom - 13);

        for (const road of roads) {
            const { coords, style } = road;
            if (coords.length < 2) continue;

            ctx.beginPath();
            ctx.moveTo(coords[0].x, coords[0].y);

            for (let i = 1; i < coords.length; i++) {
                ctx.lineTo(coords[i].x, coords[i].y);
            }

            ctx.strokeStyle = style.color;
            ctx.lineWidth = style.width * zoomScale;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke();
        }
    }

    /**
     * Draw labels with collision detection
     * @private
     */
    _drawLabels(ctx, labels) {
        ctx.font = LABEL_STYLE.font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (const label of labels) {
            const { text, x, y, angle } = label;

            // Measure text for collision detection
            const metrics = ctx.measureText(text);
            const width = metrics.width + 10; // Padding
            const height = 16;

            // Check for collisions with existing labels
            const rect = {
                x: x - width / 2,
                y: y - height / 2,
                width,
                height
            };

            if (this._collidesWithExisting(rect)) continue;
            this._labelRects.push(rect);

            // Skip if off-screen
            if (x < -width || x > ctx.canvas.width + width) continue;
            if (y < -height || y > ctx.canvas.height + height) continue;

            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(angle);

            // Draw halo (white outline)
            ctx.strokeStyle = LABEL_STYLE.haloColor;
            ctx.lineWidth = LABEL_STYLE.haloWidth * 2;
            ctx.lineJoin = 'round';
            ctx.strokeText(text, 0, 0);

            // Draw text
            ctx.fillStyle = LABEL_STYLE.color;
            ctx.fillText(text, 0, 0);

            ctx.restore();
        }
    }

    /**
     * Check if rectangle collides with existing labels
     * @private
     */
    _collidesWithExisting(rect) {
        for (const existing of this._labelRects) {
            if (rect.x < existing.x + existing.width &&
                rect.x + rect.width > existing.x &&
                rect.y < existing.y + existing.height &&
                rect.y + rect.height > existing.y) {
                return true;
            }
        }
        return false;
    }

    /**
     * Convert tile pixel X to longitude
     * @private
     */
    _tilePxToLng(tileX, px, z) {
        const n = Math.pow(2, z);
        return (tileX + px) / n * 360 - 180;
    }

    /**
     * Convert tile pixel Y to latitude
     * @private
     */
    _tilePxToLat(tileY, py, z) {
        const n = Math.pow(2, z);
        const y = tileY + py;
        const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n)));
        return latRad * 180 / Math.PI;
    }

    /**
     * Get z-order for road class (higher = drawn on top)
     * @private
     */
    _getRoadZ(roadClass) {
        const order = {
            path: 0,
            footway: 0,
            cycleway: 0,
            service: 1,
            living_street: 2,
            residential: 2,
            unclassified: 2,
            pedestrian: 3,
            tertiary: 4,
            secondary: 5,
            primary: 6,
            trunk: 7,
            motorway: 8
        };
        return order[roadClass] ?? 1;
    }
}
