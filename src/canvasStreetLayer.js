/**
 * Custom Canvas layer for street sweeping with:
 * - R-tree spatial indexing (rbush) for fast viewport queries
 * - Day-based indexing for fast color updates
 * - Two-pass rendering (green underneath, warning colors on top)
 * - Efficient batched drawing (one stroke() per color)
 */

import RBush from 'rbush';

// Color constants
const GREEN_COLOR = '#81c784';
const WARNING_COLORS = ['#ffff00', '#ffa500', '#ff0000']; // yellow, orange, red
const GRAY_COLOR = '#808080';

// Zoom-dependent line widths
const ZOOM_WEIGHTS = [2, 3, 4, 5]; // For zoom buckets: <14, 14-16, 16-18, 18+

function getZoomBucket(zoom) {
    if (zoom >= 18) return 3;
    if (zoom >= 16) return 2;
    if (zoom >= 14) return 1;
    return 0;
}

/**
 * Custom Leaflet layer that renders street segments using Canvas directly.
 * Bypasses Leaflet's per-feature layer overhead for better performance.
 */
export class CanvasStreetLayer extends L.Layer {
    constructor(options = {}) {
        super(options);

        this.segments = [];          // All segment data
        this.tree = new RBush();     // Spatial index
        this.dayIndex = new Map();   // dayIndex -> segment[]

        // Color function: (props) => color string
        this.colorFn = options.colorFn || (() => GRAY_COLOR);

        // Popup content function: (props, color) => HTML string
        this.popupFn = options.popupFn || ((props) => JSON.stringify(props));

        // Offset meters for L/R side display
        this.offsetMeters = options.offsetMeters || 3;

        // Track if we need to rebuild colors
        this._colorsDirty = true;
    }

    /**
     * Load GeoJSON data and build indices
     * @param {Object} geojson GeoJSON FeatureCollection
     */
    setData(geojson) {
        console.log(`CanvasStreetLayer: Loading ${geojson.features?.length || 0} features...`);
        const startTime = performance.now();

        this.segments = [];
        this.dayIndex.clear();

        if (!geojson.features) return;

        for (const feature of geojson.features) {
            if (!feature.geometry || feature.geometry.type !== 'LineString') continue;

            const coords = feature.geometry.coordinates;
            if (!coords || coords.length < 2) continue;

            // Apply L/R offset to coordinates
            const offsetCoords = this._offsetLineForSide(coords, feature.properties.sd);

            // Calculate bounding box
            let minX = Infinity, maxX = -Infinity;
            let minY = Infinity, maxY = -Infinity;

            for (const [lng, lat] of offsetCoords) {
                minX = Math.min(minX, lng);
                maxX = Math.max(maxX, lng);
                minY = Math.min(minY, lat);
                maxY = Math.max(maxY, lat);
            }

            const segment = {
                minX, minY, maxX, maxY,  // For rbush
                coords: offsetCoords,
                props: feature.properties,
                color: null  // Set by updateColors()
            };

            this.segments.push(segment);

            // Add to day index
            const dayIdx = feature.properties.d;
            if (dayIdx !== undefined) {
                if (!this.dayIndex.has(dayIdx)) {
                    this.dayIndex.set(dayIdx, []);
                }
                this.dayIndex.get(dayIdx).push(segment);
            }
        }

        // Build spatial index
        this.tree.clear();
        this.tree.load(this.segments);

        this._colorsDirty = true;

        const elapsed = (performance.now() - startTime).toFixed(0);
        console.log(`CanvasStreetLayer: Indexed ${this.segments.length} segments in ${elapsed}ms`);

        // Re-render if already on map
        if (this._map) {
            this._updateColors();
            this._render();
        }
    }

    /**
     * Offset line coordinates for left/right side display
     */
    _offsetLineForSide(coords, side) {
        if (!side || (side !== 'L' && side !== 'R')) {
            return coords;
        }

        const offsetMeters = this.offsetMeters;
        const offsetCoords = [];

        for (let i = 0; i < coords.length; i++) {
            const [lng, lat] = coords[i];

            // Calculate bearing to next/prev point
            let bearing;
            if (i === 0) {
                bearing = this._bearing(coords[0], coords[1]);
            } else if (i === coords.length - 1) {
                bearing = this._bearing(coords[i - 1], coords[i]);
            } else {
                const b1 = this._bearing(coords[i - 1], coords[i]);
                const b2 = this._bearing(coords[i], coords[i + 1]);
                bearing = (b1 + b2) / 2;
            }

            // Perpendicular offset (90° right for R, left for L)
            const perpBearing = bearing + (side === 'R' ? 90 : -90);
            const offset = this._destination([lng, lat], offsetMeters, perpBearing);
            offsetCoords.push(offset);
        }

        return offsetCoords;
    }

    /**
     * Calculate bearing between two points (degrees)
     */
    _bearing(from, to) {
        const lat1 = from[1] * Math.PI / 180;
        const lat2 = to[1] * Math.PI / 180;
        const dLng = (to[0] - from[0]) * Math.PI / 180;

        const y = Math.sin(dLng) * Math.cos(lat2);
        const x = Math.cos(lat1) * Math.sin(lat2) -
                  Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);

        return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    /**
     * Calculate destination point given start, distance (meters), and bearing (degrees)
     */
    _destination(from, distMeters, bearing) {
        const R = 6371000; // Earth radius in meters
        const lat1 = from[1] * Math.PI / 180;
        const lng1 = from[0] * Math.PI / 180;
        const brng = bearing * Math.PI / 180;

        const lat2 = Math.asin(
            Math.sin(lat1) * Math.cos(distMeters / R) +
            Math.cos(lat1) * Math.sin(distMeters / R) * Math.cos(brng)
        );

        const lng2 = lng1 + Math.atan2(
            Math.sin(brng) * Math.sin(distMeters / R) * Math.cos(lat1),
            Math.cos(distMeters / R) - Math.sin(lat1) * Math.sin(lat2)
        );

        return [lng2 * 180 / Math.PI, lat2 * 180 / Math.PI];
    }

    /**
     * Update the color function and refresh colors
     * @param {Function} colorFn (props) => color string
     */
    setColorFunction(colorFn) {
        this.colorFn = colorFn;
        this._colorsDirty = true;
        if (this._map) {
            this._updateColors();
            this._render();
        }
    }

    /**
     * Refresh colors on all segments (call after time/date change)
     */
    refreshColors() {
        this._colorsDirty = true;
        if (this._map) {
            this._updateColors();
            this._render();
        }
    }

    /**
     * Update colors on all segments using the color function
     */
    _updateColors() {
        if (!this._colorsDirty) return;

        const startTime = performance.now();

        for (const seg of this.segments) {
            seg.color = this.colorFn(seg.props);
        }

        this._colorsDirty = false;

        const elapsed = (performance.now() - startTime).toFixed(1);
        console.log(`CanvasStreetLayer: Updated ${this.segments.length} colors in ${elapsed}ms`);
    }

    // =========================================================================
    // Leaflet Layer Lifecycle
    // =========================================================================

    onAdd(map) {
        this._map = map;

        // Create canvas element
        this._canvas = L.DomUtil.create('canvas', 'canvas-street-layer');
        this._ctx = this._canvas.getContext('2d');

        // Style canvas
        this._canvas.style.position = 'absolute';
        this._canvas.style.pointerEvents = 'auto';

        // Add to overlayPane (z-index 400, below popupPane 700)
        // This pane is inside mapPane, so it gets CSS transforms during pan/zoom
        const overlayPane = map.getPane('overlayPane');

        // IMPORTANT: Leaflet sets overlayPane to pointer-events: none by default
        // We need to enable pointer-events on the pane so clicks can reach our canvas
        // The canvas has pointer-events: auto, which should override, but being explicit helps
        overlayPane.style.pointerEvents = 'auto';

        overlayPane.appendChild(this._canvas);

        console.log('CanvasStreetLayer: Canvas added to overlayPane');
        console.log('  overlayPane:', overlayPane);
        console.log('  canvas:', this._canvas);
        console.log('  canvas.style.pointerEvents:', this._canvas.style.pointerEvents);

        // Check computed styles for pointer-events in the DOM hierarchy
        setTimeout(() => {
            const canvasComputed = window.getComputedStyle(this._canvas);
            const paneComputed = window.getComputedStyle(overlayPane);
            const mapPaneComputed = window.getComputedStyle(map.getPane('mapPane'));
            console.log('CanvasStreetLayer: Computed pointer-events:');
            console.log('  canvas:', canvasComputed.pointerEvents);
            console.log('  overlayPane:', paneComputed.pointerEvents);
            console.log('  mapPane:', mapPaneComputed.pointerEvents);
            console.log('  canvas size:', this._canvas.width, 'x', this._canvas.height);
            console.log('  canvas position:', L.DomUtil.getPosition(this._canvas));
        }, 100);

        // Event handlers - Leaflet handles transforms, we just redraw when done
        map.on('moveend', this._onMoveEnd, this);
        map.on('resize', this._resize, this);

        // Click and hover handlers on canvas
        L.DomEvent.on(this._canvas, 'click', this._onCanvasClick, this);
        L.DomEvent.on(this._canvas, 'mousemove', this._onMouseMove, this);
        L.DomEvent.on(this._canvas, 'mouseout', this._onMouseOut, this);

        console.log('CanvasStreetLayer: Event handlers attached');

        // Also attach native handler for comparison
        this._canvas.addEventListener('click', (e) => {
            console.log('Native canvas click:', e.type, e.clientX, e.clientY);
        });

        // ALTERNATIVE: Use map click event as backup
        // This bypasses any canvas pointer-events issues
        map.on('click', this._onMapClick, this);

        // Initial render
        this._updateColors();
        this._resetCanvasPosition();
        this._render();

        // Debug: draw a small indicator in corner to verify canvas is positioned correctly
        console.log('CanvasStreetLayer: Drawing debug indicator...');
        this._drawDebugIndicator();

        return this;
    }

    /**
     * Draw a debug indicator in the corner of the canvas
     * This helps verify the canvas is positioned correctly and visible
     */
    _drawDebugIndicator() {
        const ctx = this._ctx;
        if (!ctx) return;

        // Draw a red rectangle in top-left corner
        ctx.save();
        ctx.fillStyle = 'rgba(255, 0, 0, 0.5)';
        ctx.fillRect(10, 10, 100, 30);
        ctx.fillStyle = 'white';
        ctx.font = '12px monospace';
        ctx.fillText('Canvas OK', 20, 30);
        ctx.restore();
    }

    onRemove(map) {
        map.off('moveend', this._onMoveEnd, this);
        map.off('resize', this._resize, this);
        map.off('click', this._onMapClick, this);

        L.DomEvent.off(this._canvas, 'click', this._onCanvasClick, this);
        L.DomEvent.off(this._canvas, 'mousemove', this._onMouseMove, this);
        L.DomEvent.off(this._canvas, 'mouseout', this._onMouseOut, this);

        L.DomUtil.remove(this._canvas);
        this._canvas = null;
        this._ctx = null;

        return this;
    }

    _resize() {
        this._resetCanvasPosition();
        this._render();
    }

    _onMoveEnd() {
        // After pan/zoom, reposition canvas and redraw
        // During animation, Leaflet CSS-transforms the pane, which may cause
        // edge clipping and incorrect zoom scaling until we redraw here
        this._resetCanvasPosition();
        this._render();
    }

    _resetCanvasPosition() {
        // Size canvas to cover viewport
        const size = this._map.getSize();
        this._canvas.width = size.x;
        this._canvas.height = size.y;

        // Position canvas at current viewport origin in layer coordinates
        // This is where container point (0,0) maps to in layer space
        const topLeft = this._map.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(this._canvas, topLeft);

        // Store for coordinate conversion during drawing
        this._canvasOrigin = topLeft;
    }

    // =========================================================================
    // Rendering
    // =========================================================================

    _render() {
        if (!this._map || !this._ctx) return;

        const ctx = this._ctx;
        const map = this._map;
        const bounds = map.getBounds();

        // Clear canvas
        ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);

        // Query visible segments from spatial index
        const visible = this.tree.search({
            minX: bounds.getWest(),
            minY: bounds.getSouth(),
            maxX: bounds.getEast(),
            maxY: bounds.getNorth()
        });

        if (visible.length === 0) return;

        // Zoom-dependent line width
        const zoom = map.getZoom();
        const lineWidth = ZOOM_WEIGHTS[getZoomBucket(zoom)];

        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.85;

        // Group segments by color for batched drawing
        const byColor = new Map();

        for (const seg of visible) {
            const color = seg.color || GRAY_COLOR;
            if (!byColor.has(color)) {
                byColor.set(color, []);
            }
            byColor.get(color).push(seg);
        }

        // PASS 1: Draw green segments first (underneath)
        if (byColor.has(GREEN_COLOR)) {
            this._drawBatch(ctx, byColor.get(GREEN_COLOR), GREEN_COLOR);
            byColor.delete(GREEN_COLOR);
        }

        // Also draw gray underneath
        if (byColor.has(GRAY_COLOR)) {
            this._drawBatch(ctx, byColor.get(GRAY_COLOR), GRAY_COLOR);
            byColor.delete(GRAY_COLOR);
        }

        // PASS 2: Draw warning colors on top (yellow, orange, red - in that order)
        for (const color of WARNING_COLORS) {
            if (byColor.has(color)) {
                this._drawBatch(ctx, byColor.get(color), color);
                byColor.delete(color);
            }
        }

        // PASS 3: Any remaining colors
        for (const [color, segments] of byColor) {
            this._drawBatch(ctx, segments, color);
        }

        // Debug indicator (helps verify canvas is positioned correctly)
        this._drawDebugIndicator();
    }

    /**
     * Draw a batch of segments with the same color (single stroke call)
     */
    _drawBatch(ctx, segments, color) {
        const map = this._map;
        const origin = this._canvasOrigin;

        ctx.strokeStyle = color;
        ctx.beginPath();

        for (const seg of segments) {
            const coords = seg.coords;
            // Convert to layer point, then to canvas coordinates (relative to canvas origin)
            const first = map.latLngToLayerPoint([coords[0][1], coords[0][0]]);
            ctx.moveTo(first.x - origin.x, first.y - origin.y);

            for (let i = 1; i < coords.length; i++) {
                const pt = map.latLngToLayerPoint([coords[i][1], coords[i][0]]);
                ctx.lineTo(pt.x - origin.x, pt.y - origin.y);
            }
        }

        ctx.stroke();
    }

    // =========================================================================
    // Hit Testing & Interaction
    // =========================================================================

    _clientToLatLng(clientX, clientY) {
        // Convert client (viewport) coordinates to latlng via container point
        // This works regardless of canvas positioning/transforms
        const containerRect = this._map.getContainer().getBoundingClientRect();
        const containerPoint = L.point(
            clientX - containerRect.left,
            clientY - containerRect.top
        );
        return this._map.containerPointToLatLng(containerPoint);
    }

    _onCanvasClick(e) {
        console.log('=== Canvas click event ===');
        console.log('  e.type:', e.type);
        console.log('  e.clientX/Y:', e.clientX, e.clientY);
        console.log('  e.offsetX/Y:', e.offsetX, e.offsetY);
        console.log('  e.target:', e.target);
        console.log('  segments loaded:', this.segments.length);
        console.log('  tree size:', this.tree.all().length);

        // Stop propagation to prevent map click from also firing
        L.DomEvent.stopPropagation(e);
        L.DomEvent.preventDefault(e);

        const latlng = this._clientToLatLng(e.clientX, e.clientY);
        console.log('  latlng:', latlng);

        const segment = this._hitTestLatLng(latlng);
        console.log('  segment found:', !!segment);
        if (segment) {
            console.log('  segment props:', segment.props);
        }

        if (segment) {
            const content = this.popupFn(segment.props, segment.color);
            console.log('  opening popup with content length:', content?.length);

            L.popup({ className: 'street-popup', closeButton: true })
                .setLatLng(latlng)
                .setContent(content)
                .openOn(this._map);
        }
    }

    /**
     * Alternative click handler using map click event
     * This bypasses canvas pointer-events issues
     */
    _onMapClick(e) {
        console.log('=== Map click event ===');
        console.log('  latlng:', e.latlng);
        console.log('  segments loaded:', this.segments.length);
        console.log('  tree size:', this.tree.all().length);

        const segment = this._hitTestLatLng(e.latlng);
        console.log('  segment found:', !!segment);

        if (segment) {
            console.log('  segment props:', segment.props);
            const content = this.popupFn(segment.props, segment.color);
            console.log('  opening popup with content length:', content?.length);

            L.popup({ className: 'street-popup', closeButton: true })
                .setLatLng(e.latlng)
                .setContent(content)
                .openOn(this._map);
        }
    }

    _onMouseMove(e) {
        const latlng = this._clientToLatLng(e.clientX, e.clientY);
        const segment = this._hitTestLatLng(latlng);
        this._canvas.style.cursor = segment ? 'pointer' : '';
    }

    _onMouseOut() {
        this._canvas.style.cursor = '';
    }

    /**
     * Find segment at given latlng
     * @param {L.LatLng} latlng Location to test
     * @param {number} tolerance Pixel tolerance (default 15)
     * @returns {Object|null} Segment or null
     */
    _hitTestLatLng(latlng, tolerance = 15) {
        const map = this._map;

        // Convert pixel tolerance to approximate degrees at this latitude
        const zoom = map.getZoom();
        const metersPerPixel = 40075016.686 * Math.cos(latlng.lat * Math.PI / 180) / Math.pow(2, zoom + 8);
        const toleranceMeters = tolerance * metersPerPixel;
        const toleranceDeg = toleranceMeters / 111320; // Rough conversion

        console.log('  hit test: zoom=', zoom, 'toleranceDeg=', toleranceDeg.toFixed(6));

        // Query nearby segments from R-tree
        const searchBox = {
            minX: latlng.lng - toleranceDeg,
            minY: latlng.lat - toleranceDeg,
            maxX: latlng.lng + toleranceDeg,
            maxY: latlng.lat + toleranceDeg
        };
        console.log('  hit test search box:', searchBox);

        const nearby = this.tree.search(searchBox);
        console.log('  hit test: nearby segments=', nearby.length);

        if (nearby.length === 0) return null;

        // Convert click to container point for pixel-distance calculation
        const clickPt = map.latLngToContainerPoint(latlng);
        console.log('  hit test: clickPt=', clickPt);

        // Find closest segment (in screen pixels)
        let closest = null;
        let closestDist = Infinity;

        for (const seg of nearby) {
            const dist = this._pointToPolylinePixelDist(clickPt.x, clickPt.y, seg.coords);
            if (dist < closestDist) {
                closestDist = dist;
                closest = seg;
            }
        }

        console.log('  hit test: closestDist=', closestDist.toFixed(1), 'tolerance=', tolerance);
        return closestDist <= tolerance ? closest : null;
    }

    /**
     * Calculate distance from container point to polyline in pixels
     */
    _pointToPolylinePixelDist(px, py, coords) {
        const map = this._map;
        let minDist = Infinity;

        for (let i = 0; i < coords.length - 1; i++) {
            const a = map.latLngToContainerPoint([coords[i][1], coords[i][0]]);
            const b = map.latLngToContainerPoint([coords[i + 1][1], coords[i + 1][0]]);
            const dist = this._pointToSegmentDist(px, py, a.x, a.y, b.x, b.y);
            minDist = Math.min(minDist, dist);
        }

        return minDist;
    }

    /**
     * Distance from point (px,py) to line segment (ax,ay)-(bx,by)
     */
    _pointToSegmentDist(px, py, ax, ay, bx, by) {
        const dx = bx - ax;
        const dy = by - ay;
        const lengthSq = dx * dx + dy * dy;

        if (lengthSq === 0) {
            return Math.sqrt((px - ax) ** 2 + (py - ay) ** 2);
        }

        // Project point onto segment
        let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq;
        t = Math.max(0, Math.min(1, t));

        const projX = ax + t * dx;
        const projY = ay + t * dy;

        return Math.sqrt((px - projX) ** 2 + (py - projY) ** 2);
    }

    // =========================================================================
    // Filtering
    // =========================================================================

    /**
     * Apply a filter function to show/hide segments
     * @param {Function} filterFn (props) => boolean (true = visible)
     */
    setFilter(filterFn) {
        this._filterFn = filterFn;
        this._applyFilter();
        this._render();
    }

    /**
     * Clear filter (show all segments)
     */
    clearFilter() {
        this._filterFn = null;

        // Rebuild tree with all segments
        this.tree.clear();
        this.tree.load(this.segments);

        this._render();
    }

    _applyFilter() {
        if (!this._filterFn) return;

        // Rebuild tree with only visible segments
        const visible = this.segments.filter(seg => this._filterFn(seg.props));

        this.tree.clear();
        this.tree.load(visible);
    }

    /**
     * Get count of currently visible segments
     */
    getVisibleCount() {
        return this.tree.all().length;
    }

    /**
     * Get total segment count
     */
    getTotalCount() {
        return this.segments.length;
    }
}
