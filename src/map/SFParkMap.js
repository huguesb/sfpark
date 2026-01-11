/**
 * SFParkMap - Main map class
 *
 * Replaces Leaflet with a minimal custom implementation:
 * - ViewportController for pan/zoom gestures
 * - TileManager for vector tile fetching
 * - BasemapRenderer for road/label drawing
 * - StreetDataLayer for street sweeping data
 * - ZoneLayer for RPP zone polygons
 * - PopupManager for DOM overlays
 */

import { ViewportController } from './ViewportController.js';
import RBush from 'rbush';

// SF bounds for constraining the viewport
const SF_BOUNDS = {
    south: 37.70,
    north: 37.84,
    west: -122.53,
    east: -122.35
};

// Basemap road styles by tier (1=motorway ... 6=residential)
// [lineWidth, color]
const ROAD_STYLES = {
    1: [4, '#999'],    // motorway
    2: [3.5, '#aaa'],  // trunk
    3: [3, '#bbb'],    // primary
    4: [2.5, '#ccc'],  // secondary
    5: [2, '#ccc'],    // tertiary
    6: [1.5, '#ddd'],  // residential
};

// Basemap area colors
const PARK_FILL = '#d4edda';    // light green
const PARK_STROKE = '#a8d5a8';  // slightly darker green
const WATER_FILL = '#cce5ff';   // light blue
const WATER_STROKE = '#99ccff'; // slightly darker blue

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

export class SFParkMap {
    /**
     * @param {HTMLElement} container Container element for the map
     * @param {Object} options Map options
     */
    constructor(container, options = {}) {
        this.container = container;
        this.options = options;

        // Create canvas element
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'sfpark-map-canvas';
        this.canvas.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; cursor: grab;';
        container.appendChild(this.canvas);

        // Get 2D context
        this.ctx = this.canvas.getContext('2d');

        // Create popup container (DOM overlay)
        this.popupContainer = document.createElement('div');
        this.popupContainer.className = 'sfpark-popup-container';
        this.popupContainer.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; overflow: hidden;';
        container.appendChild(this.popupContainer);

        // Create viewport controller
        this.viewport = new ViewportController(this.canvas, {
            center: options.center || { lat: 37.7749, lng: -122.4194 },
            zoom: options.zoom || 13,
            bounds: SF_BOUNDS
        });

        // Vector basemap data (OSM roads, parks, water, land polygons)
        this._basemapRoads = null;
        this._basemapRoadTree = new RBush();
        this._basemapParks = null;
        this._basemapWater = null;
        this._basemapLand = null; // SF land polygons (array) for fill-invert coastline
        this._landPaths = null;   // Cached Path2D objects for land (avoids recreating paths each frame)
        this._roadPathsByTier = null; // Cached Path2D objects for roads by tier (1-6)

        // Data layers
        this._streetData = null;
        this._streetTree = new RBush();
        this._streetColorFn = () => GRAY_COLOR;
        this._streetPopupFn = (props) => JSON.stringify(props);

        this._zoneData = null;
        this._zoneTree = new RBush();
        this._zoneColorFn = () => '#3388ff';
        this._zonePopupFn = (props) => JSON.stringify(props);

        // Point layers (parking meters, blue zones)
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
        this._activePopupArrow = null;

        // Markers (user location, search result)
        this._userLocation = null;
        this._searchMarker = null;

        // Render state - track what's actually drawn vs current viewport
        this._renderScheduled = false;
        this._renderedTopLeftWorld = { ...this.viewport._topLeftWorld };
        this._renderedZoom = this.viewport.zoom;
        this._lastRenderTime = 0;
        this._renderDebounceTimer = null;
        this._isInteracting = false;
        this._hasTransform = false;

        // Render timing constants
        this._MIN_RENDER_INTERVAL = 50;  // 20fps max during interaction
        this._IDLE_RENDER_DELAY = 50;    // Render after 50ms of no movement

        // Bind methods
        this._onViewportChange = this._onViewportChange.bind(this);
        this._onClick = this._onClick.bind(this);
        this._onMouseMove = this._onMouseMove.bind(this);
        this._onResize = this._onResize.bind(this);
        this._onInteractionStart = this._onInteractionStart.bind(this);
        this._onInteractionEnd = this._onInteractionEnd.bind(this);

        // Subscribe to changes
        this.viewport.onChange(this._onViewportChange);

        // Intercept wheel events to handle CSS transform compensation
        this.viewport.setWheelCallback(this._onWheel.bind(this));

        // Handle tap events for mobile (since preventDefault blocks synthetic click)
        this.viewport.setTapCallback(this._onTap.bind(this));

        // Track interaction state for render optimization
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
    // Public API
    // =========================================================================

    /**
     * Set the map center
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     */
    setCenter(lat, lng) {
        this.viewport.setCenter(lat, lng);
    }

    /**
     * Set the zoom level
     * @param {number} zoom Zoom level
     */
    setZoom(zoom) {
        this.viewport.setZoom(zoom);
    }

    /**
     * Get current center
     * @returns {{lat: number, lng: number}}
     */
    getCenter() {
        return { ...this.viewport.center };
    }

    /**
     * Get current zoom
     * @returns {number}
     */
    getZoom() {
        return this.viewport.zoom;
    }

    /**
     * Get visible bounds
     * @returns {{north: number, south: number, east: number, west: number}}
     */
    getBounds() {
        return this.viewport.getBounds();
    }

    /**
     * Force a render (public API)
     */
    render() {
        this._scheduleRender();
    }

    /**
     * Load street sweeping data
     * Data coords are Float64Array [x,y,x,y,...] pre-converted to world coords
     * @param {Object} data {features: [...], _dayIndex: {...}}
     */
    setStreetData(data) {
        if (!data || !data.features) {
            this._streetData = [];
            this._streetTree.clear();
            this._scheduleRender();
            return;
        }

        const segments = [];

        for (const feature of data.features) {
            // New format: coords directly on feature (already Int32Array quantized)
            const coords = feature.coords;
            if (!coords || coords.length < 4) continue; // Need at least 2 points (4 int32s)

            // Apply L/R offset in quantized coords (simple perpendicular offset)
            const offsetCoords = this._offsetLineQuantized(coords, feature.sd);

            // Compute bounds from flat array (in quantized space)
            let minX = Infinity, maxX = -Infinity;
            let minY = Infinity, maxY = -Infinity;
            for (let i = 0; i < offsetCoords.length; i += 2) {
                const x = offsetCoords[i], y = offsetCoords[i + 1];
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }

            // Props are now flat on feature (sc, n, sd, z, hr)
            segments.push({
                minX, minY, maxX, maxY,
                coords: offsetCoords,
                props: feature,  // feature itself contains sc, n, sd, z, hr
                color: null
            });
        }

        this._streetData = segments;
        this._streetTree.clear();
        this._streetTree.load(segments);

        this._updateStreetColors();
        this._scheduleRender();
    }

    /**
     * Set the color function for streets
     * @param {Function} colorFn (props) => color string
     */
    setStreetColorFunction(colorFn) {
        this._streetColorFn = colorFn;
        this._updateStreetColors();
        this._scheduleRender();
    }

    /**
     * Set the popup function for streets
     * @param {Function} popupFn (props, color) => HTML string
     */
    setStreetPopupFunction(popupFn) {
        this._streetPopupFn = popupFn;
    }

    /**
     * Refresh street colors (call after time/date change)
     */
    refreshStreetColors() {
        this._updateStreetColors();
        this._scheduleRender();
    }

    /**
     * Load RPP zone data
     * @param {Object} data {features: [{rings: [Int32Array], ...props}]}
     */
    setZoneData(data) {
        if (!data || !data.features) {
            this._zoneData = [];
            this._zoneTree.clear();
            this._scheduleRender();
            return;
        }

        const zones = data.features.map(f => {
            // Compute bounds from rings (Int32Array [qx,qy,qx,qy,...])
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
                rings: [f.rings],  // Wrap in array for polygon structure
                props: f
            };
        });

        this._zoneData = zones;
        this._zoneTree.clear();
        this._zoneTree.load(zones);

        this._scheduleRender();
    }

    /**
     * Set the color function for zones
     * @param {Function} colorFn (props) => color string
     */
    setZoneColorFunction(colorFn) {
        this._zoneColorFn = colorFn;
        this._scheduleRender();
    }

    /**
     * Set the popup function for zones
     * @param {Function} popupFn (props, color) => HTML string
     */
    setZonePopupFunction(popupFn) {
        this._zonePopupFn = popupFn;
    }

    /**
     * Load parking meter data
     * @param {Object} data {features: [{x, y, ...props}]}
     */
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

    /**
     * Set the color function for meters
     * @param {Function} colorFn (props) => color string
     */
    setMeterColorFunction(colorFn) {
        this._meterColorFn = colorFn;
        this._scheduleRender();
    }

    /**
     * Set the popup function for meters
     * @param {Function} popupFn (props, color) => HTML string
     */
    setMeterPopupFunction(popupFn) {
        this._meterPopupFn = popupFn;
    }

    /**
     * Load blue zone (accessible parking) data
     * @param {Object} data {features: [{x, y, ...props}]}
     */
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

    /**
     * Set the color function for blue zones
     * @param {Function} colorFn (props) => color string
     */
    setBlueZoneColorFunction(colorFn) {
        this._blueZoneColorFn = colorFn;
        this._scheduleRender();
    }

    /**
     * Set the popup function for blue zones
     * @param {Function} popupFn (props, color) => HTML string
     */
    setBlueZonePopupFunction(popupFn) {
        this._blueZonePopupFn = popupFn;
    }

    /**
     * Set basemap data (OSM roads, parks, water, land polygon)
     * Data coords are Int32Array [qx,qy,qx,qy,...] quantized coordinates
     * @param {Object} data Basemap data with r (roads), p (parks), w (water), land arrays
     */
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
        // Coords are Int32Arrays in quantized coords from backend
        const roads = [];
        for (const road of (data.r || [])) {
            if (!road.c || road.c.length < 4) continue; // Need at least 2 points
            const bounds = this._computeBoundsQuantized(road.c);
            roads.push({ ...bounds, coords: road.c, tier: road.t || 6, name: road.n || '' });
        }
        this._basemapRoads = roads;
        this._basemapRoadTree.clear();
        this._basemapRoadTree.load(roads);

        // Process parks (simple array, no R-tree needed for small counts)
        this._basemapParks = (data.p || [])
            .filter(p => p.c && p.c.length >= 6) // Need at least 3 points
            .map(p => ({ ...this._computeBoundsQuantized(p.c), coords: p.c }));

        // Process water (simple array)
        this._basemapWater = (data.w || [])
            .filter(w => w.c && w.c.length >= 4) // Need at least 2 points
            .map(w => ({ ...this._computeBoundsQuantized(w.c), coords: w.c }));

        // Store land polygons for fill-invert coastline rendering (array of Int32Arrays)
        // Pre-create Path2D objects for efficient rendering (paths are reused each frame)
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

        // Pre-create Path2D objects for roads grouped by tier (for efficient rendering)
        // Roads are still in R-tree for culling, but we also keep full paths for when zoomed out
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

    /**
     * Compute bounding box for quantized coordinates (flat Int32Array)
     * @private
     */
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

    /**
     * Close any open popup
     */
    closePopup() {
        if (this._activePopup) {
            this._activePopup.remove();
            this._activePopup = null;
        }
        if (this._activePopupArrow) {
            this._activePopupArrow.remove();
            this._activePopupArrow = null;
        }
    }

    /**
     * Show popup at lat/lng location (converts to screen coords)
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     * @param {string} content HTML content
     */
    showPopup(lat, lng, content) {
        const pt = this.viewport.latLngToPixel(lat, lng);
        this._showPopup(pt.x, pt.y, content);
    }

    /**
     * Destroy the map and clean up resources
     */
    destroy() {
        this.viewport.destroy();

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
    }

    // =========================================================================
    // Event Handlers
    // =========================================================================

    _onInteractionStart() {
        this._isInteracting = true;
    }

    _onInteractionEnd() {
        this._isInteracting = false;
        // Force a render when interaction ends
        this._scheduleRender(true);
    }

    /**
     * Handle wheel zoom
     * x, y are in canvas coordinates (already corrected for CSS transform by ViewportController)
     */
    _onWheel(newZoom, x, y) {
        // Calculate world coord under cursor from current viewport state
        const scale = Math.pow(2, this.viewport.zoom);
        const worldX = this.viewport._topLeftWorld.x + x / scale;
        const worldY = this.viewport._topLeftWorld.y + y / scale;

        // Zoom, keeping this world point at cursor position (x, y)
        this.viewport.setZoomToWorld(newZoom, worldX, worldY, x, y);
    }

    _onViewportChange() {
        this.closePopup();

        // Use CSS transform for both pan and zoom
        // _onWheel compensates for transform when calculating pivot
        this._applyCSSTransform();
        this._hasTransform = true;
        this._scheduleRender(false);
    }

    /**
     * Apply CSS transform to show viewport change without redrawing
     */
    _applyCSSTransform() {
        const renderedScale = Math.pow(2, this._renderedZoom);
        const currentScale = Math.pow(2, this.viewport.zoom);
        const scaleRatio = currentScale / renderedScale;

        // World offset in pixels (at current scale)
        const worldDx = this.viewport._topLeftWorld.x - this._renderedTopLeftWorld.x;
        const worldDy = this.viewport._topLeftWorld.y - this._renderedTopLeftWorld.y;
        const pixelDx = worldDx * currentScale;
        const pixelDy = worldDy * currentScale;

        if (Math.abs(scaleRatio - 1) < 0.0001) {
            // Pure pan: just translate
            this.canvas.style.transform = `translate(${-pixelDx}px, ${-pixelDy}px)`;
            this.canvas.style.transformOrigin = '';
        } else {
            // Zoom: derive pivot from the state change
            // The pivot P satisfies: P maps to same world in both states
            // renderedTopLeft + P/renderedScale = currentTopLeft + P/currentScale
            // P * (1/renderedScale - 1/currentScale) = currentTopLeft - renderedTopLeft
            // P = worldD / (1/renderedScale - 1/currentScale)
            // P = worldD * renderedScale * currentScale / (currentScale - renderedScale)
            const scaleDiff = currentScale - renderedScale;
            const pivotX = worldDx * renderedScale * currentScale / scaleDiff;
            const pivotY = worldDy * renderedScale * currentScale / scaleDiff;

            this.canvas.style.transformOrigin = `${pivotX}px ${pivotY}px`;
            this.canvas.style.transform = `scale(${scaleRatio})`;
        }
    }

    /**
     * Reset CSS transform after actual render
     */
    _resetCSSTransform() {
        this.canvas.style.transform = '';
        this.canvas.style.transformOrigin = '';
    }

    _onClick(e) {
        this._handleClickOrTap(e.clientX, e.clientY);
    }

    _onTap(clientX, clientY) {
        this._handleClickOrTap(clientX, clientY);
    }

    _handleClickOrTap(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        // Visual coords for popup positioning
        const visualX = clientX - rect.left;
        const visualY = clientY - rect.top;
        // Canvas coords for world coordinate calculation (account for CSS transform)
        const canvasX = visualX * (this.viewport.width / rect.width);
        const canvasY = visualY * (this.viewport.height / rect.height);
        const latlng = this.viewport.pixelToLatLng(canvasX, canvasY);

        // Hit test point layers first (on top)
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

        // Then test streets
        const segment = this._hitTestStreet(latlng, canvasX, canvasY);
        if (segment) {
            this._showPopup(visualX, visualY, this._streetPopupFn(segment.props, segment.color));
            return;
        }

        // Then test zones
        const zone = this._hitTestZone(latlng);
        if (zone) {
            const color = this._zoneColorFn(zone.props);
            this._showPopup(visualX, visualY, this._zonePopupFn(zone.props, color));
            return;
        }

        // Clicked empty space
        this.closePopup();
    }

    _onMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        // Convert visual coords to canvas coords (account for CSS transform)
        const x = (e.clientX - rect.left) * (this.viewport.width / rect.width);
        const y = (e.clientY - rect.top) * (this.viewport.height / rect.height);
        const latlng = this.viewport.pixelToLatLng(x, y);

        // Check if hovering over something clickable (test in render order)
        const blueZone = this._hitTestBlueZone(latlng, x, y);
        const meter = blueZone ? null : this._hitTestMeter(latlng, x, y);
        const segment = (blueZone || meter) ? null : this._hitTestStreet(latlng, x, y);
        const zone = (blueZone || meter || segment) ? null : this._hitTestZone(latlng);

        this.canvas.style.cursor = (blueZone || meter || segment || zone) ? 'pointer' : 'grab';
    }

    _onResize() {
        this._resize();
        this._scheduleRender(true);  // Force render on resize
    }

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

    /**
     * Schedule a render with smart debouncing
     * @param {boolean} force Force immediate render (e.g., interaction end)
     */
    _scheduleRender(force = false) {
        // Clear any pending debounce timer
        if (this._renderDebounceTimer) {
            clearTimeout(this._renderDebounceTimer);
            this._renderDebounceTimer = null;
        }

        const now = performance.now();
        const timeSinceRender = now - this._lastRenderTime;

        // Check if CSS transform has drifted too far (> 50% of screen)
        const zoomDelta = Math.abs(this.viewport.zoom - this._renderedZoom);
        const transformDriftTooLarge = zoomDelta > 0.5;

        if (force || !this._isInteracting) {
            // Not interacting or forced - render immediately
            this._doRender();
        } else if (transformDriftTooLarge || timeSinceRender >= this._MIN_RENDER_INTERVAL) {
            // During interaction: render if enough time passed or drift is large
            this._doRender();
        } else {
            // During interaction: debounce render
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

        // Fill with light background
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(0, 0, width, height);

        // 1. Draw vector basemap (OSM roads)
        this._renderBasemap(ctx);

        // 2. Draw zones (underneath streets)
        this._renderZones(ctx);

        // 3. Draw streets (on top of zones)
        this._renderStreets(ctx);

        // 4. Draw point markers (on top of streets)
        this._renderMeters(ctx);
        this._renderBlueZones(ctx);

        // 5. Draw markers (user location, search result)
        this._renderUserMarker(ctx);
        this._renderSearchMarker(ctx);
    }

    _renderBasemap(ctx) {
        const zoom = this.viewport.zoom;
        const bounds = this.viewport.getBoundsQuantized();
        const canvasWidth = this.canvas.width;
        const canvasHeight = this.canvas.height;

        // Get quantized transform constants (computed once per frame)
        const qt = this.viewport.getQuantizedTransform();

        // 1. Fill-invert coastline: fill entire canvas with water, then draw land on top
        // This gives us a clean sea/land distinction without complex coastline assembly
        ctx.fillStyle = WATER_FILL;
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);

        // 2. Draw land polygons (SF mainland + islands) on top of water background
        // Uses pre-created Path2D objects with canvas transform (much faster than per-point math)
        if (this._landPaths && this._landPaths.length > 0) {
            ctx.save();
            ctx.fillStyle = '#f5f5f5'; // Light gray for land
            // Apply transform: screenX = offsetX + quantizedX * scale
            ctx.transform(qt.scale, 0, 0, qt.scale, qt.offsetX, qt.offsetY);
            for (const path of this._landPaths) {
                ctx.fill(path);
            }
            ctx.restore();
        }

        // 3. Draw water bodies (lakes, bays, etc.) on top of land
        if (this._basemapWater && this._basemapWater.length > 0) {
            ctx.fillStyle = WATER_FILL;

            for (const water of this._basemapWater) {
                // Skip if outside bounds (bounds are in quantized space)
                if (water.maxX < bounds.minX || water.minX > bounds.maxX ||
                    water.maxY < bounds.minY || water.minY > bounds.maxY) continue;

                const coords = water.coords; // Int32Array [qx,qy,qx,qy,...]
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

                const coords = park.coords; // Int32Array [qx,qy,qx,qy,...]
                ctx.beginPath();
                ctx.moveTo(qt.offsetX + coords[0] * qt.scale, qt.offsetY + coords[1] * qt.scale);
                for (let i = 2; i < coords.length; i += 2) {
                    ctx.lineTo(qt.offsetX + coords[i] * qt.scale, qt.offsetY + coords[i + 1] * qt.scale);
                }
                ctx.closePath();
                ctx.fill();
            }
        }

        // 5. Draw roads (on top) using pre-cached Path2D objects
        if (!this._roadPathsByTier || this._roadPathsByTier.size === 0) return;

        // Zoom-based line width scaling
        const zoomScale = Math.pow(2, (zoom - 14) / 2);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Apply transform for quantized coords
        ctx.transform(qt.scale, 0, 0, qt.scale, qt.offsetX, qt.offsetY);

        // Draw in reverse order (residential first, motorways on top)
        for (let tier = 6; tier >= 1; tier--) {
            const path = this._roadPathsByTier.get(tier);
            if (!path) continue;

            const [baseWidth, color] = ROAD_STYLES[tier];
            // Line width needs to be scaled inversely since we're in transformed coords
            const width = Math.max(1, baseWidth * zoomScale) / qt.scale;

            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.stroke(path);
        }

        ctx.restore();
    }

    _renderUserMarker(ctx) {
        if (!this._userLocation) return;

        const { worldX, worldY, accuracy, lat } = this._userLocation;
        const pt = this.viewport.worldToPixel(worldX, worldY);

        // Draw accuracy circle
        if (accuracy) {
            const metersPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) / Math.pow(2, this.viewport.zoom + 8);
            const radiusPx = Math.min(accuracy / metersPerPixel, 200); // Cap at 200px

            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radiusPx, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(66, 133, 244, 0.15)';
            ctx.fill();
        }

        // Draw user dot with white border
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#4285f4';
        ctx.fill();
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 3;
        ctx.stroke();
    }

    /**
     * Set user location marker (converts lat/lng to world coords at boundary)
     * @param {number} lat Latitude (from browser Geolocation API)
     * @param {number} lng Longitude (from browser Geolocation API)
     * @param {number} accuracy Accuracy in meters
     */
    setUserLocation(lat, lng, accuracy) {
        const world = this.viewport.latLngToWorld(lat, lng);
        // Store world coords + lat (needed for accuracy circle meters-per-pixel calc)
        this._userLocation = { worldX: world.x, worldY: world.y, accuracy, lat };
        this._scheduleRender();
    }

    /**
     * Clear user location marker
     */
    clearUserLocation() {
        this._userLocation = null;
        this._scheduleRender();
    }

    /**
     * Set search marker (converts lat/lng to world coords at boundary)
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     */
    setSearchMarker(lat, lng) {
        const world = this.viewport.latLngToWorld(lat, lng);
        this._searchMarker = { worldX: world.x, worldY: world.y };
        this._scheduleRender();
    }

    /**
     * Clear search marker
     */
    clearSearchMarker() {
        this._searchMarker = null;
        this._scheduleRender();
    }

    _renderSearchMarker(ctx) {
        if (!this._searchMarker) return;

        const { worldX, worldY } = this._searchMarker;
        const pt = this.viewport.worldToPixel(worldX, worldY);

        // Draw search pin marker
        const pinHeight = 36;
        const pinRadius = 12;

        ctx.save();

        // Shadow
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y + 2, 8, 4, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fill();

        // Pin body (teardrop shape)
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

    _renderZones(ctx) {
        if (!this._zoneData || this._zoneData.length === 0) return;

        // Query visible zones using quantized coords
        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._zoneTree.search(bounds);

        // Get quantized transform (computed once)
        const qt = this.viewport.getQuantizedTransform();

        for (const zone of visible) {
            const color = this._zoneColorFn(zone.props);
            if (!color) continue;  // Skip zones with null color (filtered out)

            ctx.fillStyle = color + '33'; // 20% opacity
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;

            for (const polygon of zone.rings) {
                for (const ring of polygon) {
                    // ring is Int32Array [qx,qy,qx,qy,...]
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

        // Query visible segments using quantized coords
        const bounds = this.viewport.getBoundsQuantized();
        const visible = this._streetTree.search(bounds);

        if (visible.length === 0) return;

        // Get quantized transform (computed once for this frame)
        const qt = this.viewport.getQuantizedTransform();

        // Zoom-dependent line width
        const lineWidth = ZOOM_WEIGHTS[getZoomBucket(zoom)];

        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.85;

        // Group by color
        const byColor = new Map();

        for (const seg of visible) {
            const color = seg.color;
            if (!color) continue;  // Skip segments with null color (filtered out)
            if (!byColor.has(color)) {
                byColor.set(color, []);
            }
            byColor.get(color).push(seg);
        }

        // PASS 1: Draw green/gray underneath
        if (byColor.has(GREEN_COLOR)) {
            this._drawStreetBatch(ctx, byColor.get(GREEN_COLOR), GREEN_COLOR, qt);
            byColor.delete(GREEN_COLOR);
        }
        if (byColor.has(GRAY_COLOR)) {
            this._drawStreetBatch(ctx, byColor.get(GRAY_COLOR), GRAY_COLOR, qt);
            byColor.delete(GRAY_COLOR);
        }

        // PASS 2: Draw warning colors on top
        for (const color of WARNING_COLORS) {
            if (byColor.has(color)) {
                this._drawStreetBatch(ctx, byColor.get(color), color, qt);
                byColor.delete(color);
            }
        }

        // PASS 3: Any remaining colors
        for (const [color, segments] of byColor) {
            this._drawStreetBatch(ctx, segments, color, qt);
        }

        ctx.globalAlpha = 1;
    }

    _drawStreetBatch(ctx, segments, color, qt) {
        ctx.strokeStyle = color;
        ctx.beginPath();

        for (const seg of segments) {
            const coords = seg.coords; // Int32Array [qx,qy,qx,qy,...]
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

        // Get quantized transform
        const qt = this.viewport.getQuantizedTransform();

        const zoom = this.viewport.zoom;
        // At low zoom, draw smaller circles to avoid clutter
        const radius = zoom >= 16 ? 6 : zoom >= 14 ? 4 : 3;

        for (const point of visible) {
            const color = this._meterColorFn(point.props);
            if (!color) continue;  // Skip filtered points

            // point.x and point.y are quantized coords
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

        // Get quantized transform
        const qt = this.viewport.getQuantizedTransform();

        const zoom = this.viewport.zoom;
        const radius = zoom >= 16 ? 8 : zoom >= 14 ? 6 : 4;

        for (const point of visible) {
            const color = this._blueZoneColorFn(point.props);
            if (!color) continue;

            // point.x and point.y are quantized coords
            const px = qt.offsetX + point.x * qt.scale;
            const py = qt.offsetY + point.y * qt.scale;

            // Blue zones get a distinctive square marker
            const size = radius * 1.5;
            ctx.fillStyle = color;
            ctx.fillRect(px - size/2, py - size/2, size, size);
            ctx.strokeStyle = 'white';
            ctx.lineWidth = 2;
            ctx.strokeRect(px - size/2, py - size/2, size, size);
        }
    }

    // =========================================================================
    // Hit Testing
    // =========================================================================

    _hitTestStreet(latlng, px, py, tolerance = 15) {
        // Convert click point to quantized coords for R-tree query
        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);

        // Convert pixel tolerance to quantized tolerance
        const qt = this.viewport.getQuantizedTransform();
        const toleranceQ = tolerance / qt.scale;

        // Query nearby segments using quantized coords
        const nearby = this._streetTree.search({
            minX: q.qx - toleranceQ,
            minY: q.qy - toleranceQ,
            maxX: q.qx + toleranceQ,
            maxY: q.qy + toleranceQ
        });

        if (nearby.length === 0) return null;

        // Find closest in screen pixels
        let closest = null;
        let closestDist = Infinity;

        for (const seg of nearby) {
            if (!seg.color) continue;  // Skip filtered-out segments
            const dist = this._pointToPolylineDist(px, py, seg.coords, qt);
            if (dist < closestDist) {
                closestDist = dist;
                closest = seg;
            }
        }

        return closestDist <= tolerance ? closest : null;
    }

    _hitTestZone(latlng) {
        // Convert to quantized coords for R-tree query
        const q = this.viewport.latLngToQuantized(latlng.lat, latlng.lng);

        // Query zones at point using quantized coords
        const nearby = this._zoneTree.search({
            minX: q.qx,
            minY: q.qy,
            maxX: q.qx,
            maxY: q.qy
        });

        // Check point-in-polygon for each candidate (rings are in quantized coords)
        for (const zone of nearby) {
            // Skip filtered-out zones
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

        // Find closest point in screen pixels
        let closest = null;
        let closestDist = Infinity;

        for (const point of nearby) {
            const color = this._meterColorFn(point.props);
            if (!color) continue;  // Skip filtered points

            // point.x/y are quantized coords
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

            // Convert quantized coords to pixels using transform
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

        // coords is Int32Array [qx,qy,qx,qy,...] in quantized space
        const numPoints = coords.length / 2;
        for (let i = 0; i < numPoints - 1; i++) {
            // Convert quantized coords to pixels using transform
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
        // ring is Float64Array [x,y,x,y,...]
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
    // Popup Management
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
            max-width: 280px;
            z-index: 1000;
            overflow: hidden;
        `;
        popup.innerHTML = content;

        // Add close button
        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '&times;';
        closeBtn.style.cssText = `
            position: absolute;
            top: 6px;
            right: 6px;
            background: none;
            border: none;
            font-size: 18px;
            cursor: pointer;
            color: #666;
            padding: 0;
            line-height: 1;
            z-index: 1;
        `;
        closeBtn.onclick = () => this.closePopup();
        popup.appendChild(closeBtn);

        // Position popup
        this.popupContainer.appendChild(popup);

        const rect = this.container.getBoundingClientRect();
        const popupRect = popup.getBoundingClientRect();

        // Default position: above the click point (20px gap for arrow visibility)
        const gap = 20;
        let left = x - popupRect.width / 2;
        let top = y - popupRect.height - gap;
        let arrowBelow = true; // Arrow points down (popup above target)

        // Keep within container
        if (left < 10) left = 10;
        if (left + popupRect.width > rect.width - 10) left = rect.width - popupRect.width - 10;
        if (top < 10) {
            top = y + gap; // Show below if no room above
            arrowBelow = false; // Arrow points up (popup below target)
        }

        popup.style.left = left + 'px';
        popup.style.top = top + 'px';

        // Add arrow pointing to target location (outside popup to avoid overflow:hidden clipping)
        const arrow = document.createElement('div');
        arrow.className = 'sfpark-popup-arrow';
        const arrowX = Math.max(12, Math.min(x - left, popupRect.width - 12));

        if (arrowBelow) {
            // Arrow at bottom of popup, pointing down
            arrow.style.cssText = `
                position: absolute;
                top: ${top + popupRect.height}px;
                left: ${left + arrowX}px;
                transform: translateX(-50%);
                width: 0;
                height: 0;
                border-left: 10px solid transparent;
                border-right: 10px solid transparent;
                border-top: 10px solid white;
                filter: drop-shadow(0 2px 2px rgba(0,0,0,0.15));
                pointer-events: none;
                z-index: 1001;
            `;
        } else {
            // Arrow at top of popup, pointing up
            arrow.style.cssText = `
                position: absolute;
                top: ${top - 10}px;
                left: ${left + arrowX}px;
                transform: translateX(-50%);
                width: 0;
                height: 0;
                border-left: 10px solid transparent;
                border-right: 10px solid transparent;
                border-bottom: 10px solid white;
                filter: drop-shadow(0 -1px 1px rgba(0,0,0,0.15));
                pointer-events: none;
                z-index: 1001;
            `;
        }
        this.popupContainer.appendChild(arrow);

        this._activePopup = popup;
        this._activePopupArrow = arrow;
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

    /**
     * Offset line in quantized coords for L/R side display
     * Uses simple perpendicular offset (accurate enough for small distances)
     * @param {Int32Array} coords Flat [qx,qy,qx,qy,...] quantized coordinates
     * @param {string} side 'L' or 'R'
     * @returns {Int32Array} Offset coordinates
     */
    _offsetLineQuantized(coords, side) {
        if (!side || (side !== 'L' && side !== 'R')) {
            return coords;
        }

        // Offset in quantized units (~3 meters at SF latitude)
        // 0.00003 world units * 2^24 scale ≈ 503 quantized units
        const offset = 503 * (side === 'R' ? 1 : -1);
        const numPoints = coords.length / 2;
        const result = new Int32Array(coords.length);

        for (let i = 0; i < numPoints; i++) {
            const x = coords[i * 2];
            const y = coords[i * 2 + 1];

            // Get direction vector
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

            // Perpendicular (rotate 90 degrees)
            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            const px = -dy / len;
            const py = dx / len;

            result[i * 2] = Math.round(x + px * offset);
            result[i * 2 + 1] = Math.round(y + py * offset);
        }

        return result;
    }

}
