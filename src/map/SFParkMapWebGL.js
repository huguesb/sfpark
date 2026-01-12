/**
 * SFParkMapWebGL - WebGL-accelerated map rendering
 *
 * Extends SFParkMapBase with WebGL rendering.
 * No CSS transforms needed - WebGL renders at native resolution every frame.
 */

import { SFParkMapBase, GREEN_COLOR, WARNING_COLORS, GRAY_COLOR, ZOOM_WEIGHTS, getZoomBucket } from './SFParkMapBase.js';
import { WebGLRenderer, parseColor } from './WebGLRenderer.js';

export class SFParkMapWebGL extends SFParkMapBase {
    constructor(container, options = {}) {
        super(container, options);

        // Create WebGL renderer
        try {
            this.renderer = new WebGLRenderer(this.canvas);
            console.log('WebGL renderer initialized');
        } catch (e) {
            console.error('WebGL initialization failed:', e);
            throw e;
        }

        // WebGL renders faster, so we can use tighter timing
        this._MIN_RENDER_INTERVAL = 16;  // 60fps target
        this._IDLE_RENDER_DELAY = 16;

        // Initial sizing and render
        this._resize();
        this._scheduleRender();
    }

    // =========================================================================
    // WebGL-specific Basemap Setup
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

        // Process roads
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

        // Store land polygons
        this._basemapLand = data.land || null;

        // Prepare WebGL geometry
        this.renderer.prepareBasemap({
            land: this._basemapLand,
            parks: this._basemapParks,
            water: this._basemapWater,
            roads: this._basemapRoads
        });

        console.log(`Basemap (WebGL): ${roads.length} roads, ${this._basemapParks.length} parks, ${this._basemapWater.length} water`);
        this._scheduleRender();
    }

    // =========================================================================
    // WebGL Resizing
    // =========================================================================

    _resize() {
        const rect = this.container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;

        this.renderer.resize(rect.width, rect.height, dpr);
        this.viewport.resize(rect.width, rect.height);
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    _render() {
        const startTime = performance.now();
        const renderer = this.renderer;

        // Update render state
        this._renderedTopLeftWorld = { ...this.viewport._topLeftWorld };
        this._renderedZoom = this.viewport.zoom;
        this._lastRenderTime = startTime;

        // Build transform matrix
        const transform = renderer.buildTransformMatrix(this.viewport);
        const bounds = this.viewport.getBoundsQuantized();
        const zoom = this.viewport.zoom;

        // Render layers in order
        renderer.renderBasemap(transform, this.viewport, bounds);
        this._renderZones(transform, bounds);
        this._renderStreets(transform, bounds, zoom);
        this._renderMeters(transform, bounds, zoom);
        this._renderBlueZones(transform, bounds, zoom);
        this._renderMarkersOverlay();

        // Track frame time for performance monitoring
        if (typeof __PERF__ !== 'undefined' && __PERF__) {
            const frameTime = performance.now() - startTime;
            this._frameTimes = this._frameTimes || [];
            this._frameTimes.push(frameTime);
            if (this._frameTimes.length > 60) this._frameTimes.shift();

            const avg = this._frameTimes.reduce((a, b) => a + b, 0) / this._frameTimes.length;
            if (this._frameTimes.length % 30 === 0) {
                console.log(`[WebGL] Frame: ${frameTime.toFixed(1)}ms, Avg: ${avg.toFixed(1)}ms`);
            }
        }
    }

    _renderZones(transform, bounds) {
        if (!this._zoneData || this._zoneData.length === 0) return;

        const visible = this._zoneTree.search(bounds);
        if (visible.length === 0) return;

        const polygons = [];
        for (const zone of visible) {
            const hexColor = this._zoneColorFn(zone.props);
            if (!hexColor) continue;

            const color = parseColor(hexColor, 0.2);

            for (const polygon of zone.rings) {
                for (const ring of polygon) {
                    polygons.push({ coords: ring, color });
                }
            }
        }

        this.renderer.drawPolygons(polygons, transform);

        // Draw zone outlines
        const outlines = [];
        for (const zone of visible) {
            const hexColor = this._zoneColorFn(zone.props);
            if (!hexColor) continue;

            const color = parseColor(hexColor, 1.0);

            for (const polygon of zone.rings) {
                for (const ring of polygon) {
                    outlines.push({ coords: ring, color });
                }
            }
        }

        this.renderer.drawLines(outlines, 2, transform);
    }

    _renderStreets(transform, bounds, zoom) {
        if (!this._streetData || this._streetData.length === 0) return;

        const visible = this._streetTree.search(bounds);
        if (visible.length === 0) return;

        const lineWidth = ZOOM_WEIGHTS[getZoomBucket(zoom)];

        // Group by color
        const byColor = new Map();
        for (const seg of visible) {
            if (!seg.color) continue;
            if (!byColor.has(seg.color)) {
                byColor.set(seg.color, []);
            }
            byColor.get(seg.color).push(seg);
        }

        // Draw in same order as Canvas version
        const drawOrder = [GREEN_COLOR, GRAY_COLOR, ...WARNING_COLORS];

        for (const hexColor of drawOrder) {
            const segments = byColor.get(hexColor);
            if (!segments) continue;

            const color = parseColor(hexColor, 0.85);
            const lines = segments.map(seg => ({ coords: seg.coords, color }));

            this.renderer.drawLines(lines, lineWidth, transform);
            byColor.delete(hexColor);
        }

        // Draw any remaining colors
        for (const [hexColor, segments] of byColor) {
            const color = parseColor(hexColor, 0.85);
            const lines = segments.map(seg => ({ coords: seg.coords, color }));
            this.renderer.drawLines(lines, lineWidth, transform);
        }
    }

    _renderMeters(transform, bounds, zoom) {
        if (!this._meterData || this._meterData.length === 0) return;

        const visible = this._meterTree.search(bounds);
        if (visible.length === 0) return;

        const radius = zoom >= 16 ? 6 : zoom >= 14 ? 4 : 3;

        const points = [];
        for (const point of visible) {
            const hexColor = this._meterColorFn(point.props);
            if (!hexColor) continue;

            points.push({
                x: point.x,
                y: point.y,
                color: parseColor(hexColor)
            });
        }

        this.renderer.drawPoints(points, radius, transform);
    }

    _renderBlueZones(transform, bounds, zoom) {
        if (!this._blueZoneData || this._blueZoneData.length === 0) return;

        const visible = this._blueZoneTree.search(bounds);
        if (visible.length === 0) return;

        const radius = zoom >= 16 ? 8 : zoom >= 14 ? 6 : 4;

        const points = [];
        for (const point of visible) {
            const hexColor = this._blueZoneColorFn(point.props);
            if (!hexColor) continue;

            points.push({
                x: point.x,
                y: point.y,
                color: parseColor(hexColor)
            });
        }

        this.renderer.drawPoints(points, radius * 1.2, transform);
    }

    _renderMarkersOverlay() {
        // User location and search markers use a 2D canvas overlay
        if (!this._userLocation && !this._searchMarker) return;

        // Create overlay canvas lazily
        if (!this._overlayCanvas) {
            this._overlayCanvas = document.createElement('canvas');
            this._overlayCanvas.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none;';
            this.container.insertBefore(this._overlayCanvas, this.popupContainer);
            this._overlayCtx = this._overlayCanvas.getContext('2d');
        }

        const dpr = window.devicePixelRatio || 1;
        const rect = this.container.getBoundingClientRect();

        // Resize overlay if needed
        if (this._overlayCanvas.width !== rect.width * dpr || this._overlayCanvas.height !== rect.height * dpr) {
            this._overlayCanvas.width = rect.width * dpr;
            this._overlayCanvas.height = rect.height * dpr;
            this._overlayCtx.scale(dpr, dpr);
        }

        const ctx = this._overlayCtx;
        const width = rect.width;
        const height = rect.height;

        // Clear overlay
        ctx.clearRect(0, 0, width, height);

        // Draw user location marker
        if (this._userLocation) {
            const { worldX, worldY, accuracy, lat } = this._userLocation;
            const pt = this.viewport.worldToPixel(worldX, worldY);

            if (accuracy) {
                const metersPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) / Math.pow(2, this.viewport.zoom + 8);
                const radiusPx = Math.min(accuracy / metersPerPixel, 200);

                ctx.beginPath();
                ctx.arc(pt.x, pt.y, radiusPx, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(66, 133, 244, 0.15)';
                ctx.fill();
            }

            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
            ctx.fillStyle = '#4285f4';
            ctx.fill();
            ctx.strokeStyle = 'white';
            ctx.lineWidth = 3;
            ctx.stroke();
        }

        // Draw search marker
        if (this._searchMarker) {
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

    // =========================================================================
    // Cleanup
    // =========================================================================

    destroy() {
        super.destroy();
        this.renderer.destroy();

        if (this._overlayCanvas) {
            this.container.removeChild(this._overlayCanvas);
        }
    }
}
