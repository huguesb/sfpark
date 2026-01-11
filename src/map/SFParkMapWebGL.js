/**
 * SFParkMapWebGL - WebGL-accelerated map rendering
 *
 * Drop-in replacement for SFParkMap that uses WebGL instead of Canvas 2D.
 * Shares the same data loading, hit testing, and interaction patterns.
 *
 * To test: import { SFParkMapWebGL as SFParkMap } from './map/SFParkMapWebGL.js'
 */

import { ViewportController } from './ViewportController.js';
import { WebGLRenderer, parseColor } from './WebGLRenderer.js';
import RBush from 'rbush';

// SF bounds for constraining the viewport
const SF_BOUNDS = {
    south: 37.70,
    north: 37.84,
    west: -122.53,
    east: -122.35
};

// Color constants for street data
const GREEN_COLOR = '#81c784';
const WARNING_COLORS = ['#ffff00', '#ffa500', '#ff0000'];
const GRAY_COLOR = '#808080';

// Zoom-dependent line widths
const ZOOM_WEIGHTS = [2, 3, 4, 5];

function getZoomBucket(zoom) {
    if (zoom >= 18) return 3;
    if (zoom >= 16) return 2;
    if (zoom >= 14) return 1;
    return 0;
}

export class SFParkMapWebGL {
    constructor(container, options = {}) {
        this.container = container;
        this.options = options;

        // Create canvas element for WebGL
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'sfpark-map-canvas';
        this.canvas.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; cursor: grab;';
        container.appendChild(this.canvas);

        // Create WebGL renderer
        try {
            this.renderer = new WebGLRenderer(this.canvas);
            console.log('WebGL renderer initialized');
        } catch (e) {
            console.error('WebGL initialization failed:', e);
            throw e;
        }

        // Create popup container (DOM overlay)
        this.popupContainer = document.createElement('div');
        this.popupContainer.className = 'sfpark-popup-container';
        this.popupContainer.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; overflow: hidden;';
        container.appendChild(this.popupContainer);

        // Create viewport controller (shared with Canvas version)
        this.viewport = new ViewportController(this.canvas, {
            center: options.center || { lat: 37.7749, lng: -122.4194 },
            zoom: options.zoom || 13,
            bounds: SF_BOUNDS
        });

        // Vector basemap data
        this._basemapRoads = null;
        this._basemapRoadTree = new RBush();
        this._basemapParks = null;
        this._basemapWater = null;
        this._basemapLand = null;

        // Data layers (same structure as Canvas version)
        this._streetData = null;
        this._streetTree = new RBush();
        this._streetColorFn = () => GRAY_COLOR;
        this._streetPopupFn = (props) => JSON.stringify(props);

        this._zoneData = null;
        this._zoneTree = new RBush();
        this._zoneColorFn = () => '#3388ff';
        this._zonePopupFn = (props) => JSON.stringify(props);

        this._meterData = null;
        this._meterTree = new RBush();
        this._meterColorFn = () => '#ff6b6b';
        this._meterPopupFn = (props) => JSON.stringify(props);

        this._blueZoneData = null;
        this._blueZoneTree = new RBush();
        this._blueZoneColorFn = () => '#2196f3';
        this._blueZonePopupFn = (props) => JSON.stringify(props);

        // Current popup
        this._activePopup = null;

        // Markers
        this._userLocation = null;
        this._searchMarker = null;

        // Render state
        this._renderScheduled = false;
        this._renderedTopLeftWorld = { ...this.viewport._topLeftWorld };
        this._renderedZoom = this.viewport.zoom;
        this._lastRenderTime = 0;
        this._renderDebounceTimer = null;
        this._isInteracting = false;
        this._hasTransform = false;

        // Render timing
        this._MIN_RENDER_INTERVAL = 16;  // 60fps target for WebGL
        this._IDLE_RENDER_DELAY = 16;

        // Bind methods
        this._onViewportChange = this._onViewportChange.bind(this);
        this._onClick = this._onClick.bind(this);
        this._onMouseMove = this._onMouseMove.bind(this);
        this._onResize = this._onResize.bind(this);
        this._onInteractionStart = this._onInteractionStart.bind(this);
        this._onInteractionEnd = this._onInteractionEnd.bind(this);

        // Subscribe to viewport changes
        this.viewport.onChange(this._onViewportChange);
        this.viewport.setWheelCallback(this._onWheel.bind(this));
        this.viewport.setTapCallback(this._onTap.bind(this));

        // Track interaction state
        this.canvas.addEventListener('mousedown', this._onInteractionStart);
        this.canvas.addEventListener('touchstart', this._onInteractionStart);
        window.addEventListener('mouseup', this._onInteractionEnd);
        window.addEventListener('touchend', this._onInteractionEnd);

        // Event listeners
        this.canvas.addEventListener('click', this._onClick);
        this.canvas.addEventListener('mousemove', this._onMouseMove);
        window.addEventListener('resize', this._onResize);

        // Initial sizing and render
        this._resize();
        this._scheduleRender();
    }

    // =========================================================================
    // Public API (same as SFParkMap)
    // =========================================================================

    setCenter(lat, lng) {
        this.viewport.setCenter(lat, lng);
    }

    setZoom(zoom) {
        this.viewport.setZoom(zoom);
    }

    getCenter() {
        return { ...this.viewport.center };
    }

    getZoom() {
        return this.viewport.zoom;
    }

    getBounds() {
        return this.viewport.getBounds();
    }

    render() {
        this._scheduleRender();
    }

    setStreetData(data) {
        if (!data || !data.features) {
            this._streetData = [];
            this._streetTree.clear();
            this._scheduleRender();
            return;
        }

        const segments = [];

        for (const feature of data.features) {
            const coords = feature.coords;
            if (!coords || coords.length < 4) continue;

            const offsetCoords = this._offsetLineQuantized(coords, feature.sd);

            let minX = Infinity, maxX = -Infinity;
            let minY = Infinity, maxY = -Infinity;
            for (let i = 0; i < offsetCoords.length; i += 2) {
                const x = offsetCoords[i], y = offsetCoords[i + 1];
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }

            segments.push({
                minX, minY, maxX, maxY,
                coords: offsetCoords,
                props: feature,
                color: null
            });
        }

        this._streetData = segments;
        this._streetTree.clear();
        this._streetTree.load(segments);

        this._updateStreetColors();
        this._scheduleRender();
    }

    setStreetColorFunction(colorFn) {
        this._streetColorFn = colorFn;
        this._updateStreetColors();
        this._scheduleRender();
    }

    setStreetPopupFunction(popupFn) {
        this._streetPopupFn = popupFn;
    }

    refreshStreetColors() {
        this._updateStreetColors();
        this._scheduleRender();
    }

    setZoneData(data) {
        if (!data || !data.features) {
            this._zoneData = [];
            this._zoneTree.clear();
            this._scheduleRender();
            return;
        }

        const zones = data.features.map(f => {
            let minX = Infinity, maxX = -Infinity;
            let minY = Infinity, maxY = -Infinity;

            for (const ring of f.rings) {
                for (let i = 0; i < ring.length; i += 2) {
                    const x = ring[i], y = ring[i + 1];
                    minX = Math.min(minX, x);
                    maxX = Math.max(maxX, x);
                    minY = Math.min(minY, y);
                    maxY = Math.max(maxY, y);
                }
            }

            return {
                minX, minY, maxX, maxY,
                rings: [f.rings],
                props: f
            };
        });

        this._zoneData = zones;
        this._zoneTree.clear();
        this._zoneTree.load(zones);

        this._scheduleRender();
    }

    setZoneColorFunction(colorFn) {
        this._zoneColorFn = colorFn;
        this._scheduleRender();
    }

    setZonePopupFunction(popupFn) {
        this._zonePopupFn = popupFn;
    }

    setMeterData(data) {
        if (!data || !data.features) {
            this._meterData = [];
            this._meterTree.clear();
            this._scheduleRender();
            return;
        }

        const points = data.features.map(f => ({
            minX: f.x, minY: f.y, maxX: f.x, maxY: f.y,
            x: f.x, y: f.y,
            props: f
        }));

        this._meterData = points;
        this._meterTree.clear();
        this._meterTree.load(points);

        this._scheduleRender();
    }

    setMeterColorFunction(colorFn) {
        this._meterColorFn = colorFn;
        this._scheduleRender();
    }

    setMeterPopupFunction(popupFn) {
        this._meterPopupFn = popupFn;
    }

    setBlueZoneData(data) {
        if (!data || !data.features) {
            this._blueZoneData = [];
            this._blueZoneTree.clear();
            this._scheduleRender();
            return;
        }

        const points = data.features.map(f => ({
            minX: f.x, minY: f.y, maxX: f.x, maxY: f.y,
            x: f.x, y: f.y,
            props: f
        }));

        this._blueZoneData = points;
        this._blueZoneTree.clear();
        this._blueZoneTree.load(points);

        this._scheduleRender();
    }

    setBlueZoneColorFunction(colorFn) {
        this._blueZoneColorFn = colorFn;
        this._scheduleRender();
    }

    setBlueZonePopupFunction(popupFn) {
        this._blueZonePopupFn = popupFn;
    }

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

    _computeBoundsQuantized(coords) {
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;

        for (let i = 0; i < coords.length; i += 2) {
            const x = coords[i], y = coords[i + 1];
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
        }

        return { minX, minY, maxX, maxY };
    }

    closePopup() {
        if (this._activePopup) {
            this._activePopup.remove();
            this._activePopup = null;
        }
    }

    showPopup(lat, lng, content) {
        const pt = this.viewport.latLngToPixel(lat, lng);
        this._showPopup(pt.x, pt.y, content);
    }

    setUserLocation(lat, lng, accuracy) {
        const world = this.viewport.latLngToWorld(lat, lng);
        this._userLocation = { worldX: world.x, worldY: world.y, accuracy, lat };
        this._scheduleRender();
    }

    clearUserLocation() {
        this._userLocation = null;
        this._scheduleRender();
    }

    setSearchMarker(lat, lng) {
        const world = this.viewport.latLngToWorld(lat, lng);
        this._searchMarker = { worldX: world.x, worldY: world.y };
        this._scheduleRender();
    }

    clearSearchMarker() {
        this._searchMarker = null;
        this._scheduleRender();
    }

    destroy() {
        this.viewport.destroy();
        this.renderer.destroy();

        if (this._renderDebounceTimer) {
            clearTimeout(this._renderDebounceTimer);
        }

        this.canvas.removeEventListener('click', this._onClick);
        this.canvas.removeEventListener('mousemove', this._onMouseMove);
        this.canvas.removeEventListener('mousedown', this._onInteractionStart);
        this.canvas.removeEventListener('touchstart', this._onInteractionStart);
        window.removeEventListener('mouseup', this._onInteractionEnd);
        window.removeEventListener('touchend', this._onInteractionEnd);
        window.removeEventListener('resize', this._onResize);

        this.container.removeChild(this.canvas);
        this.container.removeChild(this.popupContainer);
        if (this._overlayCanvas) {
            this.container.removeChild(this._overlayCanvas);
        }
    }

    // =========================================================================
    // Event Handlers
    // =========================================================================

    _onInteractionStart() {
        this._isInteracting = true;
    }

    _onInteractionEnd() {
        this._isInteracting = false;
        this._scheduleRender(true);
    }

    _onWheel(newZoom, x, y) {
        const scale = Math.pow(2, this.viewport.zoom);
        const worldX = this.viewport._topLeftWorld.x + x / scale;
        const worldY = this.viewport._topLeftWorld.y + y / scale;
        this.viewport.setZoomToWorld(newZoom, worldX, worldY, x, y);
    }

    _onViewportChange() {
        this.closePopup();
        // No CSS transform needed for WebGL - we render at native resolution
        this._scheduleRender(false);
    }

    _onClick(e) {
        this._handleClickOrTap(e.clientX, e.clientY);
    }

    _onTap(clientX, clientY) {
        this._handleClickOrTap(clientX, clientY);
    }

    _handleClickOrTap(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        const visualX = clientX - rect.left;
        const visualY = clientY - rect.top;
        const canvasX = visualX * (this.viewport.width / rect.width);
        const canvasY = visualY * (this.viewport.height / rect.height);
        const latlng = this.viewport.pixelToLatLng(canvasX, canvasY);

        // Hit test in render order (top to bottom)
        const blueZone = this._hitTestBlueZone(latlng, canvasX, canvasY);
        if (blueZone) {
            const color = this._blueZoneColorFn(blueZone.props);
            this._showPopup(visualX, visualY, this._blueZonePopupFn(blueZone.props, color));
            return;
        }

        const meter = this._hitTestMeter(latlng, canvasX, canvasY);
        if (meter) {
            const color = this._meterColorFn(meter.props);
            this._showPopup(visualX, visualY, this._meterPopupFn(meter.props, color));
            return;
        }

        const segment = this._hitTestStreet(latlng, canvasX, canvasY);
        if (segment) {
            this._showPopup(visualX, visualY, this._streetPopupFn(segment.props, segment.color));
            return;
        }

        const zone = this._hitTestZone(latlng);
        if (zone) {
            const color = this._zoneColorFn(zone.props);
            this._showPopup(visualX, visualY, this._zonePopupFn(zone.props, color));
            return;
        }

        this.closePopup();
    }

    _onMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.viewport.width / rect.width);
        const y = (e.clientY - rect.top) * (this.viewport.height / rect.height);
        const latlng = this.viewport.pixelToLatLng(x, y);

        const blueZone = this._hitTestBlueZone(latlng, x, y);
        const meter = blueZone ? null : this._hitTestMeter(latlng, x, y);
        const segment = (blueZone || meter) ? null : this._hitTestStreet(latlng, x, y);
        const zone = (blueZone || meter || segment) ? null : this._hitTestZone(latlng);

        this.canvas.style.cursor = (blueZone || meter || segment || zone) ? 'pointer' : 'grab';
    }

    _onResize() {
        this._resize();
        this._scheduleRender(true);
    }

    _resize() {
        const rect = this.container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;

        this.renderer.resize(rect.width, rect.height, dpr);
        this.viewport.resize(rect.width, rect.height);
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    _scheduleRender(force = false) {
        if (this._renderDebounceTimer) {
            clearTimeout(this._renderDebounceTimer);
            this._renderDebounceTimer = null;
        }

        const now = performance.now();
        const timeSinceRender = now - this._lastRenderTime;

        if (force || !this._isInteracting || timeSinceRender >= this._MIN_RENDER_INTERVAL) {
            this._doRender();
        } else {
            this._renderDebounceTimer = setTimeout(() => {
                this._renderDebounceTimer = null;
                this._doRender();
            }, this._IDLE_RENDER_DELAY);
        }
    }

    _doRender() {
        if (this._renderScheduled) return;
        this._renderScheduled = true;

        requestAnimationFrame(() => {
            this._renderScheduled = false;
            this._render();
        });
    }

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

        // 1. Render basemap
        renderer.renderBasemap(transform, this.viewport, bounds);

        // 2. Render zones
        this._renderZones(transform, bounds);

        // 3. Render streets
        this._renderStreets(transform, bounds, zoom);

        // 4. Render point markers
        this._renderMeters(transform, bounds, zoom);
        this._renderBlueZones(transform, bounds, zoom);

        // 5. Render special markers (user location, search)
        // These use a simplified 2D canvas overlay for now
        this._renderMarkersOverlay();

        // Track frame time for performance monitoring
        const frameTime = performance.now() - startTime;
        if (typeof __PERF__ !== 'undefined' && __PERF__) {
            // Track rolling average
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

            const color = parseColor(hexColor, 0.2); // 20% opacity for fill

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

        // Group by color for efficient batching
        const byColor = new Map();
        for (const seg of visible) {
            if (!seg.color) continue;
            if (!byColor.has(seg.color)) {
                byColor.set(seg.color, []);
            }
            byColor.get(seg.color).push(seg);
        }

        // Draw in same order as Canvas version: green/gray first, then warning colors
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
        // This keeps the complex marker rendering simple while main content uses WebGL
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

            // Accuracy circle
            if (accuracy) {
                const metersPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) / Math.pow(2, this.viewport.zoom + 8);
                const radiusPx = Math.min(accuracy / metersPerPixel, 200);

                ctx.beginPath();
                ctx.arc(pt.x, pt.y, radiusPx, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(66, 133, 244, 0.15)';
                ctx.fill();
            }

            // User dot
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

            // Pin body (teardrop)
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
    // Hit Testing (same as Canvas version)
    // =========================================================================

    _hitTestStreet(latlng, px, py, tolerance = 15) {
        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);
        const qt = this.viewport.getQuantizedTransform();
        const toleranceQ = tolerance / qt.scale;

        const nearby = this._streetTree.search({
            minX: q.qx - toleranceQ,
            minY: q.qy - toleranceQ,
            maxX: q.qx + toleranceQ,
            maxY: q.qy + toleranceQ
        });

        if (nearby.length === 0) return null;

        let closest = null;
        let closestDist = Infinity;

        for (const seg of nearby) {
            if (!seg.color) continue;
            const dist = this._pointToPolylineDist(px, py, seg.coords, qt);
            if (dist < closestDist) {
                closestDist = dist;
                closest = seg;
            }
        }

        return closestDist <= tolerance ? closest : null;
    }

    _hitTestZone(latlng) {
        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);

        const nearby = this._zoneTree.search({
            minX: q.qx,
            minY: q.qy,
            maxX: q.qx,
            maxY: q.qy
        });

        for (const zone of nearby) {
            const color = this._zoneColorFn(zone.props);
            if (!color) continue;

            for (const polygon of zone.rings) {
                if (this._pointInPolygon(q.qx, q.qy, polygon[0])) {
                    return zone;
                }
            }
        }

        return null;
    }

    _hitTestMeter(latlng, px, py, tolerance = 20) {
        if (!this._meterData || this._meterData.length === 0) return null;

        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);
        const qt = this.viewport.getQuantizedTransform();
        const toleranceQ = tolerance / qt.scale;

        const nearby = this._meterTree.search({
            minX: q.qx - toleranceQ,
            minY: q.qy - toleranceQ,
            maxX: q.qx + toleranceQ,
            maxY: q.qy + toleranceQ
        });

        if (nearby.length === 0) return null;

        let closest = null;
        let closestDist = Infinity;

        for (const point of nearby) {
            const color = this._meterColorFn(point.props);
            if (!color) continue;

            const ptX = qt.offsetX + point.x * qt.scale;
            const ptY = qt.offsetY + point.y * qt.scale;
            const dist = Math.sqrt((px - ptX) ** 2 + (py - ptY) ** 2);
            if (dist < closestDist) {
                closestDist = dist;
                closest = point;
            }
        }

        return closestDist <= tolerance ? closest : null;
    }

    _hitTestBlueZone(latlng, px, py, tolerance = 20) {
        if (!this._blueZoneData || this._blueZoneData.length === 0) return null;

        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);
        const qt = this.viewport.getQuantizedTransform();
        const toleranceQ = tolerance / qt.scale;

        const nearby = this._blueZoneTree.search({
            minX: q.qx - toleranceQ,
            minY: q.qy - toleranceQ,
            maxX: q.qx + toleranceQ,
            maxY: q.qy + toleranceQ
        });

        if (nearby.length === 0) return null;

        let closest = null;
        let closestDist = Infinity;

        for (const point of nearby) {
            const color = this._blueZoneColorFn(point.props);
            if (!color) continue;

            const ptX = qt.offsetX + point.x * qt.scale;
            const ptY = qt.offsetY + point.y * qt.scale;
            const dist = Math.sqrt((px - ptX) ** 2 + (py - ptY) ** 2);
            if (dist < closestDist) {
                closestDist = dist;
                closest = point;
            }
        }

        return closestDist <= tolerance ? closest : null;
    }

    _pointToPolylineDist(px, py, coords, qt) {
        let minDist = Infinity;

        const numPoints = coords.length / 2;
        for (let i = 0; i < numPoints - 1; i++) {
            const ax = qt.offsetX + coords[i * 2] * qt.scale;
            const ay = qt.offsetY + coords[i * 2 + 1] * qt.scale;
            const bx = qt.offsetX + coords[(i + 1) * 2] * qt.scale;
            const by = qt.offsetY + coords[(i + 1) * 2 + 1] * qt.scale;
            const dist = this._pointToSegmentDist(px, py, ax, ay, bx, by);
            minDist = Math.min(minDist, dist);
        }

        return minDist;
    }

    _pointToSegmentDist(px, py, ax, ay, bx, by) {
        const dx = bx - ax;
        const dy = by - ay;
        const lengthSq = dx * dx + dy * dy;

        if (lengthSq === 0) {
            return Math.sqrt((px - ax) ** 2 + (py - ay) ** 2);
        }

        let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq;
        t = Math.max(0, Math.min(1, t));

        const projX = ax + t * dx;
        const projY = ay + t * dy;

        return Math.sqrt((px - projX) ** 2 + (py - projY) ** 2);
    }

    _pointInPolygon(x, y, ring) {
        const numPoints = ring.length / 2;
        let inside = false;

        for (let i = 0, j = numPoints - 1; i < numPoints; j = i++) {
            const xi = ring[i * 2], yi = ring[i * 2 + 1];
            const xj = ring[j * 2], yj = ring[j * 2 + 1];

            if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
                inside = !inside;
            }
        }

        return inside;
    }

    // =========================================================================
    // Popup Management (same as Canvas version)
    // =========================================================================

    _showPopup(x, y, content) {
        this.closePopup();

        const popup = document.createElement('div');
        popup.className = 'sfpark-popup';
        popup.style.cssText = `
            position: absolute;
            pointer-events: auto;
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.2);
            padding: 8px 12px;
            max-width: 280px;
            z-index: 1000;
        `;
        popup.innerHTML = content;

        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '&times;';
        closeBtn.style.cssText = `
            position: absolute;
            top: 4px;
            right: 8px;
            background: none;
            border: none;
            font-size: 18px;
            cursor: pointer;
            color: #666;
            padding: 0;
            line-height: 1;
        `;
        closeBtn.onclick = () => this.closePopup();
        popup.appendChild(closeBtn);

        this.popupContainer.appendChild(popup);

        const rect = this.container.getBoundingClientRect();
        const popupRect = popup.getBoundingClientRect();

        let left = x - popupRect.width / 2;
        let top = y - popupRect.height - 12;
        let arrowBelow = true;

        if (left < 10) left = 10;
        if (left + popupRect.width > rect.width - 10) left = rect.width - popupRect.width - 10;
        if (top < 10) {
            top = y + 12;
            arrowBelow = false;
        }

        popup.style.left = left + 'px';
        popup.style.top = top + 'px';

        const arrow = document.createElement('div');
        const arrowX = x - left;

        if (arrowBelow) {
            arrow.style.cssText = `
                position: absolute;
                bottom: -8px;
                left: ${Math.max(12, Math.min(arrowX, popupRect.width - 12))}px;
                transform: translateX(-50%);
                width: 0;
                height: 0;
                border-left: 8px solid transparent;
                border-right: 8px solid transparent;
                border-top: 8px solid white;
                filter: drop-shadow(0 2px 2px rgba(0,0,0,0.1));
            `;
        } else {
            arrow.style.cssText = `
                position: absolute;
                top: -8px;
                left: ${Math.max(12, Math.min(arrowX, popupRect.width - 12))}px;
                transform: translateX(-50%);
                width: 0;
                height: 0;
                border-left: 8px solid transparent;
                border-right: 8px solid transparent;
                border-bottom: 8px solid white;
                filter: drop-shadow(0 -1px 1px rgba(0,0,0,0.1));
            `;
        }
        popup.appendChild(arrow);

        this._activePopup = popup;
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    _updateStreetColors() {
        if (!this._streetData) return;

        for (const seg of this._streetData) {
            seg.color = this._streetColorFn(seg.props);
        }
    }

    _offsetLineQuantized(coords, side) {
        if (!side || (side !== 'L' && side !== 'R')) {
            return coords;
        }

        const offset = 503 * (side === 'R' ? 1 : -1);
        const numPoints = coords.length / 2;
        const result = new Int32Array(coords.length);

        for (let i = 0; i < numPoints; i++) {
            const x = coords[i * 2];
            const y = coords[i * 2 + 1];

            let dx, dy;
            if (i === 0) {
                dx = coords[2] - x;
                dy = coords[3] - y;
            } else if (i === numPoints - 1) {
                dx = x - coords[(i - 1) * 2];
                dy = y - coords[(i - 1) * 2 + 1];
            } else {
                dx = coords[(i + 1) * 2] - coords[(i - 1) * 2];
                dy = coords[(i + 1) * 2 + 1] - coords[(i - 1) * 2 + 1];
            }

            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            const px = -dy / len;
            const py = dx / len;

            result[i * 2] = Math.round(x + px * offset);
            result[i * 2 + 1] = Math.round(y + py * offset);
        }

        return result;
    }
}
