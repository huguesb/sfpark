/**
 * SFParkMapBase - Base class for SFParkMap implementations
 *
 * Contains shared logic between Canvas 2D and WebGL renderers:
 * - Viewport management
 * - Data layer setup and R-tree indexing
 * - Hit testing
 * - Popup management
 * - Markers (user location, search)
 * - Event handling structure
 *
 * Subclasses implement:
 * - _initRenderer() - Create the rendering context
 * - _render() - Draw the frame
 * - _applyCSSTransform() / _resetCSSTransform() - Optional CSS transform for smooth panning
 */

import { ViewportController } from './ViewportController.js';
import RBush from 'rbush';

// SF bounds for constraining the viewport
export const SF_BOUNDS = {
    south: 37.70,
    north: 37.84,
    west: -122.53,
    east: -122.35
};

// Color constants for street data
export const GREEN_COLOR = '#81c784';
export const WARNING_COLORS = ['#ffff00', '#ffa500', '#ff0000'];
export const GRAY_COLOR = '#808080';

// Zoom-dependent line widths
export const ZOOM_WEIGHTS = [2, 3, 4, 5];

export function getZoomBucket(zoom) {
    if (zoom >= 18) return 3;
    if (zoom >= 16) return 2;
    if (zoom >= 14) return 1;
    return 0;
}

export class SFParkMapBase {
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
        this._basemapLand = null;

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

        // Render state
        this._renderScheduled = false;
        this._renderedTopLeftWorld = { ...this.viewport._topLeftWorld };
        this._renderedZoom = this.viewport.zoom;
        this._lastRenderTime = 0;
        this._renderDebounceTimer = null;
        this._isInteracting = false;
        this._hasTransform = false;

        // Render timing constants (subclasses may override)
        this._MIN_RENDER_INTERVAL = 50;
        this._IDLE_RENDER_DELAY = 50;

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
    }

    // =========================================================================
    // Public API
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

    // =========================================================================
    // Data Layer Setup
    // =========================================================================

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

    /**
     * Compute bounding box for quantized coordinates (flat Int32Array)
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

    // =========================================================================
    // Markers
    // =========================================================================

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

    // =========================================================================
    // Popup Management
    // =========================================================================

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

    showPopup(lat, lng, content) {
        const pt = this.viewport.latLngToPixel(lat, lng);
        this._showPopup(pt.x, pt.y, content);
    }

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

        // Default position: above the click point
        const gap = 20;
        let left = x - popupRect.width / 2;
        let top = y - popupRect.height - gap;
        let arrowBelow = true;

        // Keep within container
        if (left < 10) left = 10;
        if (left + popupRect.width > rect.width - 10) left = rect.width - popupRect.width - 10;
        if (top < 10) {
            top = y + gap;
            arrowBelow = false;
        }

        popup.style.left = left + 'px';
        popup.style.top = top + 'px';

        // Add arrow
        const arrow = document.createElement('div');
        arrow.className = 'sfpark-popup-arrow';
        const arrowX = Math.max(12, Math.min(x - left, popupRect.width - 12));

        if (arrowBelow) {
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
        // Subclasses may apply CSS transform here
        this._applyCSSTransform?.();
        this._hasTransform = true;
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

        // Convert to quantized coords once - all hit testing uses these
        const q = this.viewport.pixelToQuantized(canvasX, canvasY);
        const qt = this.viewport.getQuantizedTransform();

        // Hit test point layers first (on top)
        const blueZone = this._hitTestBlueZone(q, canvasX, canvasY, qt);
        if (blueZone) {
            const color = this._blueZoneColorFn(blueZone.props);
            this._showPopup(visualX, visualY, this._blueZonePopupFn(blueZone.props, color));
            return;
        }

        const meter = this._hitTestMeter(q, canvasX, canvasY, qt);
        if (meter) {
            const color = this._meterColorFn(meter.props);
            this._showPopup(visualX, visualY, this._meterPopupFn(meter.props, color));
            return;
        }

        const segment = this._hitTestStreet(q, canvasX, canvasY, qt);
        if (segment) {
            this._showPopup(visualX, visualY, this._streetPopupFn(segment.props, segment.color));
            return;
        }

        const zones = this._hitTestZones(q);
        if (zones.length > 0) {
            // Build popup content for all overlapping zones
            // Mark first/last for CSS styling of continuous borders
            const contents = zones.map((zone, i) => {
                const color = this._zoneColorFn(zone.props);
                const isFirst = i === 0;
                const isLast = i === zones.length - 1;
                return this._zonePopupFn(zone.props, color, isFirst, isLast);
            });
            this._showPopup(visualX, visualY, contents.join(''));
            return;
        }

        this.closePopup();
    }

    _onMouseMove(e) {
        const rect = this.canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (this.viewport.width / rect.width);
        const y = (e.clientY - rect.top) * (this.viewport.height / rect.height);

        // Convert to quantized coords once
        const q = this.viewport.pixelToQuantized(x, y);
        const qt = this.viewport.getQuantizedTransform();

        const blueZone = this._hitTestBlueZone(q, x, y, qt);
        const meter = blueZone ? null : this._hitTestMeter(q, x, y, qt);
        const segment = (blueZone || meter) ? null : this._hitTestStreet(q, x, y, qt);
        const zone = (blueZone || meter || segment) ? null : this._hitTestZone(q);

        this.canvas.style.cursor = (blueZone || meter || segment || zone) ? 'pointer' : 'grab';
    }

    _onResize() {
        this._resize();
        this._scheduleRender(true);
    }

    // =========================================================================
    // Hit Testing
    // =========================================================================

    /**
     * Get zoom-adjusted hit tolerance
     * At high zoom (zoomed in), use full tolerance
     * At low zoom (zoomed out), use reduced tolerance to avoid false positives
     */
    _getHitTolerance(baseTolerance) {
        const zoom = this.viewport.zoom;
        // Full tolerance at zoom 16+, scales down to 1/3 at zoom 10
        if (zoom >= 16) return baseTolerance;
        if (zoom >= 14) return baseTolerance * 0.75;
        if (zoom >= 12) return baseTolerance * 0.5;
        return baseTolerance * 0.33;
    }

    /**
     * Hit test streets
     * @param {{qx: number, qy: number}} q Quantized coordinates
     * @param {number} px Pixel x coordinate
     * @param {number} py Pixel y coordinate
     * @param {Object} qt Quantized transform from viewport.getQuantizedTransform()
     * @param {number} baseTolerance Base tolerance in pixels
     */
    _hitTestStreet(q, px, py, qt, baseTolerance = 15) {
        const tolerance = this._getHitTolerance(baseTolerance);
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

    _hitTestZone(q) {
        const zones = this._hitTestZones(q);
        return zones.length > 0 ? zones[0] : null;
    }

    /**
     * Hit test all zones at a point (for overlapping zones)
     * @param {{qx: number, qy: number}} q Quantized coordinates
     * @returns {Array} Array of matching zones
     */
    _hitTestZones(q) {
        const nearby = this._zoneTree.search({
            minX: q.qx,
            minY: q.qy,
            maxX: q.qx,
            maxY: q.qy
        });

        const matches = [];
        for (const zone of nearby) {
            const color = this._zoneColorFn(zone.props);
            if (!color) continue;

            for (const polygon of zone.rings) {
                if (this._pointInPolygon(q.qx, q.qy, polygon[0])) {
                    matches.push(zone);
                    break; // Found match for this zone, move to next
                }
            }
        }

        return matches;
    }

    /**
     * Hit test parking meters
     * @param {{qx: number, qy: number}} q Quantized coordinates
     * @param {number} px Pixel x coordinate
     * @param {number} py Pixel y coordinate
     * @param {Object} qt Quantized transform
     * @param {number} baseTolerance Base tolerance in pixels
     */
    _hitTestMeter(q, px, py, qt, baseTolerance = 20) {
        if (!this._meterData || this._meterData.length === 0) return null;

        const tolerance = this._getHitTolerance(baseTolerance);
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

    /**
     * Hit test blue zones
     * @param {{qx: number, qy: number}} q Quantized coordinates
     * @param {number} px Pixel x coordinate
     * @param {number} py Pixel y coordinate
     * @param {Object} qt Quantized transform
     * @param {number} baseTolerance Base tolerance in pixels
     */
    _hitTestBlueZone(q, px, py, qt, baseTolerance = 20) {
        if (!this._blueZoneData || this._blueZoneData.length === 0) return null;

        const tolerance = this._getHitTolerance(baseTolerance);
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
    // Render Scheduling
    // =========================================================================

    _scheduleRender(force = false) {
        if (this._renderDebounceTimer) {
            clearTimeout(this._renderDebounceTimer);
            this._renderDebounceTimer = null;
        }

        const now = performance.now();
        const timeSinceRender = now - this._lastRenderTime;

        const zoomDelta = Math.abs(this.viewport.zoom - this._renderedZoom);
        const transformDriftTooLarge = zoomDelta > 0.5;

        if (force || !this._isInteracting) {
            this._doRender();
        } else if (transformDriftTooLarge || timeSinceRender >= this._MIN_RENDER_INTERVAL) {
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
     */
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

    // =========================================================================
    // Cleanup
    // =========================================================================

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
    // Abstract methods (must be implemented by subclasses)
    // =========================================================================

    /**
     * Resize canvas and viewport
     * @abstract
     */
    _resize() {
        throw new Error('_resize() must be implemented by subclass');
    }

    /**
     * Render the frame
     * @abstract
     */
    _render() {
        throw new Error('_render() must be implemented by subclass');
    }

    /**
     * Set basemap data
     * @abstract
     */
    setBasemapData(data) {
        throw new Error('setBasemapData() must be implemented by subclass');
    }
}
