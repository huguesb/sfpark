/**
 * SFParkMap - Canvas 2D map implementation
 *
 * Extends SFParkMapBase with Canvas 2D rendering.
 * Uses CSS transforms for smooth panning during interaction.
 */

import { SFParkMapBase, GREEN_COLOR, WARNING_COLORS, GRAY_COLOR, ZOOM_WEIGHTS, getZoomBucket } from './SFParkMapBase.js';

// Basemap road styles by tier (1=motorway ... 6=residential)
const ROAD_STYLES = {
    1: [4, '#999'],
    2: [3.5, '#aaa'],
    3: [3, '#bbb'],
    4: [2.5, '#ccc'],
    5: [2, '#ccc'],
    6: [1.5, '#ddd'],
};

// Basemap area colors
const PARK_FILL = '#d4edda';
const WATER_FILL = '#cce5ff';

export class SFParkMap extends SFParkMapBase {
    constructor(container, options = {}) {
        super(container, options);

        // Get 2D context
        this.ctx = this.canvas.getContext('2d');

        // Canvas-specific basemap caches
        this._landPaths = null;
        this._roadPathsByTier = null;

        // Initial sizing and render
        this._resize();
        this._scheduleRender();
    }

    // =========================================================================
    // Canvas-specific Basemap Setup
    // =========================================================================

    setBasemapData(data) {
        if (!data) {
            this._basemapRoads = [];
            this._basemapRoadTree.clear();
            this._basemapParks = [];
            this._basemapWater = [];
            this._basemapLand = null;
            this._scheduleRender();
            return;
        }

        // Process roads (with R-tree for efficient culling)
        const roads = [];
        for (const road of (data.r || [])) {
            if (!road.c || road.c.length < 4) continue;
            const bounds = this._computeBoundsQuantized(road.c);
            roads.push({ ...bounds, coords: road.c, tier: road.t || 6, name: road.n || '' });
        }
        this._basemapRoads = roads;
        this._basemapRoadTree.clear();
        this._basemapRoadTree.load(roads);

        // Process parks
        this._basemapParks = (data.p || [])
            .filter(p => p.c && p.c.length >= 6)
            .map(p => ({ ...this._computeBoundsQuantized(p.c), coords: p.c }));

        // Process water
        this._basemapWater = (data.w || [])
            .filter(w => w.c && w.c.length >= 4)
            .map(w => ({ ...this._computeBoundsQuantized(w.c), coords: w.c }));

        // Store land polygons and pre-create Path2D objects
        this._basemapLand = data.land || null;
        this._landPaths = null;

        if (Array.isArray(this._basemapLand) && this._basemapLand.length > 0) {
            this._landPaths = this._basemapLand
                .filter(coords => coords && coords.length >= 6)
                .map(coords => {
                    const path = new Path2D();
                    path.moveTo(coords[0], coords[1]);
                    for (let i = 2; i < coords.length; i += 2) {
                        path.lineTo(coords[i], coords[i + 1]);
                    }
                    path.closePath();
                    return path;
                });
        }

        // Pre-create Path2D objects for roads grouped by tier
        this._roadPathsByTier = new Map();
        for (const road of roads) {
            const tier = road.tier;
            if (!this._roadPathsByTier.has(tier)) {
                this._roadPathsByTier.set(tier, new Path2D());
            }
            const path = this._roadPathsByTier.get(tier);
            const coords = road.coords;
            path.moveTo(coords[0], coords[1]);
            for (let i = 2; i < coords.length; i += 2) {
                path.lineTo(coords[i], coords[i + 1]);
            }
        }

        const landCount = this._landPaths ? this._landPaths.length : 0;
        console.log(`Basemap loaded: ${roads.length} roads, ${this._basemapParks.length} parks, ${this._basemapWater.length} water, land: ${landCount} polygons`);
        this._scheduleRender();
    }

    // =========================================================================
    // CSS Transform for Smooth Panning
    // =========================================================================

    _onViewportChange() {
        this.closePopup();
        this._applyCSSTransform();
        this._hasTransform = true;
        this._scheduleRender(false);
    }

    _applyCSSTransform() {
        const renderedScale = Math.pow(2, this._renderedZoom);
        const currentScale = Math.pow(2, this.viewport.zoom);
        const scaleRatio = currentScale / renderedScale;

        const worldDx = this.viewport._topLeftWorld.x - this._renderedTopLeftWorld.x;
        const worldDy = this.viewport._topLeftWorld.y - this._renderedTopLeftWorld.y;
        const pixelDx = worldDx * currentScale;
        const pixelDy = worldDy * currentScale;

        if (Math.abs(scaleRatio - 1) < 0.0001) {
            this.canvas.style.transform = `translate(${-pixelDx}px, ${-pixelDy}px)`;
            this.canvas.style.transformOrigin = '';
        } else {
            const scaleDiff = currentScale - renderedScale;
            const pivotX = worldDx * renderedScale * currentScale / scaleDiff;
            const pivotY = worldDy * renderedScale * currentScale / scaleDiff;

            this.canvas.style.transformOrigin = `${pivotX}px ${pivotY}px`;
            this.canvas.style.transform = `scale(${scaleRatio})`;
        }
    }

    _resetCSSTransform() {
        this.canvas.style.transform = '';
        this.canvas.style.transformOrigin = '';
    }

    // =========================================================================
    // Canvas Resizing
    // =========================================================================

    _resize() {
        const rect = this.container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;

        this.canvas.width = rect.width * dpr;
        this.canvas.height = rect.height * dpr;
        this.ctx.scale(dpr, dpr);

        this.viewport.resize(rect.width, rect.height);
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    _render() {
        const ctx = this.ctx;
        const dpr = window.devicePixelRatio || 1;
        const width = this.canvas.width / dpr;
        const height = this.canvas.height / dpr;

        // Reset CSS transform before drawing
        this._resetCSSTransform();

        // Update rendered state
        this._renderedTopLeftWorld = { ...this.viewport._topLeftWorld };
        this._renderedZoom = this.viewport.zoom;
        this._lastRenderTime = performance.now();

        // Clear canvas
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(0, 0, width, height);

        // Draw layers in order
        this._renderBasemap(ctx);
        this._renderZones(ctx);
        this._renderStreets(ctx);
        this._renderMeters(ctx);
        this._renderBlueZones(ctx);
        this._renderUserMarker(ctx);
        this._renderSearchMarker(ctx);
    }

    _renderBasemap(ctx) {
        const zoom = this.viewport.zoom;
        const bounds = this.viewport.getBoundsQuantized();
        const canvasWidth = this.canvas.width;
        const canvasHeight = this.canvas.height;
        const qt = this.viewport.getQuantizedTransform();

        // 1. Fill with water
        ctx.fillStyle = WATER_FILL;
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);

        // 2. Draw land polygons
        if (this._landPaths && this._landPaths.length > 0) {
            ctx.save();
            ctx.fillStyle = '#f5f5f5';
            ctx.transform(qt.scale, 0, 0, qt.scale, qt.offsetX, qt.offsetY);
            for (const path of this._landPaths) {
                ctx.fill(path);
            }
            ctx.restore();
        }

        // 3. Draw water bodies
        if (this._basemapWater && this._basemapWater.length > 0) {
            ctx.fillStyle = WATER_FILL;

            for (const water of this._basemapWater) {
                if (water.maxX < bounds.minX || water.minX > bounds.maxX ||
                    water.maxY < bounds.minY || water.minY > bounds.maxY) continue;

                const coords = water.coords;
                ctx.beginPath();
                ctx.moveTo(qt.offsetX + coords[0] * qt.scale, qt.offsetY + coords[1] * qt.scale);
                for (let i = 2; i < coords.length; i += 2) {
                    ctx.lineTo(qt.offsetX + coords[i] * qt.scale, qt.offsetY + coords[i + 1] * qt.scale);
                }
                ctx.closePath();
                ctx.fill();
            }
        }

        // 4. Draw parks
        if (this._basemapParks && this._basemapParks.length > 0) {
            ctx.fillStyle = PARK_FILL;

            for (const park of this._basemapParks) {
                if (park.maxX < bounds.minX || park.minX > bounds.maxX ||
                    park.maxY < bounds.minY || park.minY > bounds.maxY) continue;

                const coords = park.coords;
                ctx.beginPath();
                ctx.moveTo(qt.offsetX + coords[0] * qt.scale, qt.offsetY + coords[1] * qt.scale);
                for (let i = 2; i < coords.length; i += 2) {
                    ctx.lineTo(qt.offsetX + coords[i] * qt.scale, qt.offsetY + coords[i + 1] * qt.scale);
                }
                ctx.closePath();
                ctx.fill();
            }
        }

        // 5. Draw roads
        if (!this._roadPathsByTier || this._roadPathsByTier.size === 0) return;

        const zoomScale = Math.pow(2, (zoom - 14) / 2);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.transform(qt.scale, 0, 0, qt.scale, qt.offsetX, qt.offsetY);

        for (let tier = 6; tier >= 1; tier--) {
            const path = this._roadPathsByTier.get(tier);
            if (!path) continue;

            const [baseWidth, color] = ROAD_STYLES[tier];
            const width = Math.max(1, baseWidth * zoomScale) / qt.scale;

            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.stroke(path);
        }

        ctx.restore();
    }

    _renderZones(ctx) {
        if (!this._zoneData || this._zoneData.length === 0) return;

        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._zoneTree.search(bounds);
        const qt = this.viewport.getQuantizedTransform();

        for (const zone of visible) {
            const color = this._zoneColorFn(zone.props);
            if (!color) continue;

            ctx.fillStyle = color + '33';
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;

            for (const polygon of zone.rings) {
                for (const ring of polygon) {
                    ctx.beginPath();

                    for (let i = 0; i < ring.length; i += 2) {
                        const px = qt.offsetX + ring[i] * qt.scale;
                        const py = qt.offsetY + ring[i + 1] * qt.scale;

                        if (i === 0) {
                            ctx.moveTo(px, py);
                        } else {
                            ctx.lineTo(px, py);
                        }
                    }

                    ctx.closePath();
                    ctx.fill();
                    ctx.stroke();
                }
            }
        }
    }

    _renderStreets(ctx) {
        if (!this._streetData || this._streetData.length === 0) return;

        const zoom = this.viewport.zoom;
        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._streetTree.search(bounds);

        if (visible.length === 0) return;

        const qt = this.viewport.getQuantizedTransform();
        const lineWidth = ZOOM_WEIGHTS[getZoomBucket(zoom)];

        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.85;

        // Group by color
        const byColor = new Map();

        for (const seg of visible) {
            const color = seg.color;
            if (!color) continue;
            if (!byColor.has(color)) {
                byColor.set(color, []);
            }
            byColor.get(color).push(seg);
        }

        // Draw in correct order: green/gray first, then warning colors
        if (byColor.has(GREEN_COLOR)) {
            this._drawStreetBatch(ctx, byColor.get(GREEN_COLOR), GREEN_COLOR, qt);
            byColor.delete(GREEN_COLOR);
        }
        if (byColor.has(GRAY_COLOR)) {
            this._drawStreetBatch(ctx, byColor.get(GRAY_COLOR), GRAY_COLOR, qt);
            byColor.delete(GRAY_COLOR);
        }

        for (const color of WARNING_COLORS) {
            if (byColor.has(color)) {
                this._drawStreetBatch(ctx, byColor.get(color), color, qt);
                byColor.delete(color);
            }
        }

        for (const [color, segments] of byColor) {
            this._drawStreetBatch(ctx, segments, color, qt);
        }

        ctx.globalAlpha = 1;
    }

    _drawStreetBatch(ctx, segments, color, qt) {
        ctx.strokeStyle = color;
        ctx.beginPath();

        for (const seg of segments) {
            const coords = seg.coords;
            ctx.moveTo(qt.offsetX + coords[0] * qt.scale, qt.offsetY + coords[1] * qt.scale);

            for (let i = 2; i < coords.length; i += 2) {
                ctx.lineTo(qt.offsetX + coords[i] * qt.scale, qt.offsetY + coords[i + 1] * qt.scale);
            }
        }

        ctx.stroke();
    }

    _renderMeters(ctx) {
        if (!this._meterData || this._meterData.length === 0) return;

        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._meterTree.search(bounds);

        if (visible.length === 0) return;

        const qt = this.viewport.getQuantizedTransform();
        const zoom = this.viewport.zoom;
        const radius = zoom >= 16 ? 6 : zoom >= 14 ? 4 : 3;

        for (const point of visible) {
            const color = this._meterColorFn(point.props);
            if (!color) continue;

            const px = qt.offsetX + point.x * qt.scale;
            const py = qt.offsetY + point.y * qt.scale;

            ctx.beginPath();
            ctx.arc(px, py, radius, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = 'white';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
    }

    _renderBlueZones(ctx) {
        if (!this._blueZoneData || this._blueZoneData.length === 0) return;

        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._blueZoneTree.search(bounds);

        if (visible.length === 0) return;

        const qt = this.viewport.getQuantizedTransform();
        const zoom = this.viewport.zoom;
        const radius = zoom >= 16 ? 8 : zoom >= 14 ? 6 : 4;

        for (const point of visible) {
            const color = this._blueZoneColorFn(point.props);
            if (!color) continue;

            const px = qt.offsetX + point.x * qt.scale;
            const py = qt.offsetY + point.y * qt.scale;

            const size = radius * 1.5;
            ctx.fillStyle = color;
            ctx.fillRect(px - size/2, py - size/2, size, size);
            ctx.strokeStyle = 'white';
            ctx.lineWidth = 2;
            ctx.strokeRect(px - size/2, py - size/2, size, size);
        }
    }

    _renderUserMarker(ctx) {
        if (!this._userLocation) return;

        const { worldX, worldY, accuracy, lat } = this._userLocation;
        const pt = this.viewport.worldToPixel(worldX, worldY);

        // Draw accuracy circle
        if (accuracy) {
            const metersPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) / Math.pow(2, this.viewport.zoom + 8);
            const radiusPx = Math.min(accuracy / metersPerPixel, 200);

            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radiusPx, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(66, 133, 244, 0.15)';
            ctx.fill();
        }

        // Draw user dot
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#4285f4';
        ctx.fill();
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 3;
        ctx.stroke();
    }

    _renderSearchMarker(ctx) {
        if (!this._searchMarker) return;

        const { worldX, worldY } = this._searchMarker;
        const pt = this.viewport.worldToPixel(worldX, worldY);

        const pinHeight = 36;
        const pinRadius = 12;

        ctx.save();

        // Shadow
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y + 2, 8, 4, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fill();

        // Pin body
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.bezierCurveTo(
            pt.x - pinRadius, pt.y - pinHeight * 0.4,
            pt.x - pinRadius, pt.y - pinHeight + pinRadius,
            pt.x, pt.y - pinHeight + pinRadius
        );
        ctx.arc(pt.x, pt.y - pinHeight + pinRadius, pinRadius, Math.PI, 0, false);
        ctx.bezierCurveTo(
            pt.x + pinRadius, pt.y - pinHeight + pinRadius,
            pt.x + pinRadius, pt.y - pinHeight * 0.4,
            pt.x, pt.y
        );
        ctx.fillStyle = '#e53935';
        ctx.fill();
        ctx.strokeStyle = '#b71c1c';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Inner circle
        ctx.beginPath();
        ctx.arc(pt.x, pt.y - pinHeight + pinRadius, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffcdd2';
        ctx.fill();

        ctx.restore();
    }
}
