/**
 * Layer manager for handling map data layers
 * Manages layer visibility, styling, and filtering
 *
 * For street sweeping, uses custom CanvasStreetLayer with:
 * - R-tree spatial indexing for fast viewport queries
 * - Two-pass rendering (green underneath, warning colors on top)
 * - Batched drawing for performance
 */

import { metersToGeoJSON } from './utils.js';
import { CanvasStreetLayer } from './canvasStreetLayer.js';

// Feature flag: use custom canvas layer for street sweeping
// Provides better performance and z-ordering control
const USE_CANVAS_LAYER = true;

// Legacy feature flag: use VectorGrid for street sweeping
// Disabled: popups don't work properly with VectorGrid
const USE_VECTORGRID = false;

// ============================================================================
// Pre-allocated style object pools (created once, reused forever)
// This eliminates ~38,000 object allocations per style refresh
// ============================================================================

// Smart view colors (time-based: now, today, tomorrow, 2+ days, no data)
const SMART_COLORS = ['#ff0000', '#ffa500', '#ffff00', '#81c784', '#808080'];

// Detailed view colors (day-based: Sun, Mon, Tue, Wed, Thu, Fri, Sat, Holiday, unknown)
const DAY_COLORS = [
    '#f032e6',  // 0 = Sunday - Magenta
    '#e6194B',  // 1 = Monday - Red
    '#f58231',  // 2 = Tuesday - Orange
    '#ffe119',  // 3 = Wednesday - Yellow
    '#3cb44b',  // 4 = Thursday - Green
    '#4363d8',  // 5 = Friday - Blue
    '#911eb4',  // 6 = Saturday - Purple
    '#00ced1',  // 7 = Holiday - Dark Turquoise
    '#888888'   // Unknown day - Gray
];

// Combined colors for the style pool
const SWEEPING_COLORS = [...new Set([...SMART_COLORS, ...DAY_COLORS])];
const ZOOM_WEIGHTS = [3, 4, 5, 6]; // For zoom buckets: <14, 14-15, 16-17, 18+

// Build the style pool: { 'color_zoomBucket': styleObject }
const SWEEPING_STYLE_POOL = {};
for (const color of SWEEPING_COLORS) {
    for (let zoomBucket = 0; zoomBucket < ZOOM_WEIGHTS.length; zoomBucket++) {
        const key = `${color}_${zoomBucket}`;
        SWEEPING_STYLE_POOL[key] = Object.freeze({
            color,
            weight: ZOOM_WEIGHTS[zoomBucket],
            opacity: 0.85
        });
    }
}

// Blue zone style pool (by zoom bucket)
const BLUE_ZONE_STYLE_POOL = {};
const BLUE_WEIGHTS = [2, 3, 4, 5]; // For zoom buckets
for (let zoomBucket = 0; zoomBucket < BLUE_WEIGHTS.length; zoomBucket++) {
    BLUE_ZONE_STYLE_POOL[zoomBucket] = Object.freeze({
        color: '#0066cc',
        weight: BLUE_WEIGHTS[zoomBucket],
        opacity: 0.85,
        fillColor: '#0066cc',
        fillOpacity: 0.3
    });
}

// Default style (frozen to prevent accidental modification)
const DEFAULT_STYLE = Object.freeze({
    color: '#666',
    weight: 2,
    opacity: 0.6
});

/**
 * Get zoom bucket for style lookups (0-3)
 * @param {number} zoom Current map zoom level
 * @returns {number} Bucket index
 */
function getZoomBucket(zoom) {
    if (zoom >= 18) return 3;
    if (zoom >= 16) return 2;
    if (zoom >= 14) return 1;
    return 0;
}

/**
 * Get pooled street sweeping style by color and zoom bucket
 * Used for bulk style assignment without per-feature calculation
 * @param {string} color Color hex code (must be in SWEEPING_COLORS)
 * @param {number} zoomBucket Zoom bucket (0-3)
 * @returns {Object} Pooled style object
 */
function getPooledSweepingStyle(color, zoomBucket) {
    const key = `${color}_${zoomBucket}`;
    return SWEEPING_STYLE_POOL[key] || SWEEPING_STYLE_POOL[`#808080_${zoomBucket}`];
}

// ============================================================================
// On-demand formatting helpers (called only when popup opens, not for all 38K features)
// ============================================================================

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Holiday'];

/**
 * Format day index to weekday name
 * @param {number} dayIndex 0-6 (Sunday-Saturday), 7 (Holiday)
 * @returns {string} Weekday name or empty string
 */
function formatDayName(dayIndex) {
    return DAY_NAMES[dayIndex] ?? '';
}

/**
 * Format minutes since midnight to human-readable time
 * @param {number} minutes Minutes since midnight
 * @returns {string} Formatted time like "9AM" or "6PM"
 */
function formatTime(minutes) {
    if (minutes === undefined || minutes === null) return '';
    const hour = Math.floor(minutes / 60);
    if (hour === 0) return '12AM';
    if (hour === 12) return '12PM';
    if (hour < 12) return `${hour}AM`;
    return `${hour - 12}PM`;
}

export class LayerManager {
    constructor(map, dataLoader) {
        this.map = map;
        this.dataLoader = dataLoader;
        this.layers = new Map(); // Stores loaded data
        this.layerGroups = new Map(); // Stores Leaflet layer groups
        this.activeFilters = new Map(); // Stores active filters per layer
        this.viewportRefreshTimer = null; // Debounce timer for viewport updates

        // Bind shared event handlers once (avoids per-feature closures)
        // These handlers retrieve feature data from e.target.feature
        this._onZoneClick = this._onZoneClick.bind(this);
        this._onZoneMouseover = this._onZoneMouseover.bind(this);
        this._onZoneMouseout = this._onZoneMouseout.bind(this);
        this._onFeatureClick = this._onFeatureClick.bind(this);
        this._onFeatureMouseover = this._onFeatureMouseover.bind(this);
        this._onFeatureMouseout = this._onFeatureMouseout.bind(this);

        // Use a single custom pane for all data layers
        // This ensures Canvas renderer can properly handle hit testing across all features
        // Layer add order controls both rendering order and hit testing:
        // - Zones added first (render below, checked last for hits)
        // - Streets added second (render on top, checked first for hits)
        if (!this.map.getPane('dataPane')) {
            const dataPane = this.map.createPane('dataPane');
            dataPane.style.zIndex = 450;
        }

        // Add map event listeners to refresh viewport-filtered layers
        this.map.on('moveend', () => {
            this.scheduleViewportRefresh();
        });

        // Add zoomend listener to update zoom-dependent styles
        this.map.on('zoomend', () => {
            this.scheduleViewportRefresh();
            this.updateZoomDependentStyles();
        });
    }

    /**
     * Schedule a viewport refresh with debouncing
     * Prevents too many refreshes during rapid panning/zooming
     */
    scheduleViewportRefresh() {
        // Clear existing timer
        if (this.viewportRefreshTimer) {
            clearTimeout(this.viewportRefreshTimer);
        }

        // Schedule refresh after 500ms of no movement
        this.viewportRefreshTimer = setTimeout(() => {
            this.refreshViewportFilteredLayers();
        }, 500);
    }

    /**
     * Refresh layers that use viewport filtering
     * Called when map viewport changes
     *
     * NOTE: Viewport filtering disabled - all features rendered at once for consistent
     * performance. The Canvas renderer handles 38K features efficiently.
     */
    refreshViewportFilteredLayers() {
        // Viewport filtering disabled - render all features
        return;
    }

    /**
     * Show a layer on the map
     * @param {string} layerName Name of the layer
     */
    async showLayer(layerName) {
        console.log(`Showing layer: ${layerName}`);

        // If layer is already visible, do nothing
        if (this.isLayerVisible(layerName)) {
            console.log(`Layer ${layerName} is already visible`);
            return;
        }

        // Check if data is already loaded
        let data = this.layers.get(layerName);

        if (!data) {
            // Fetch data based on layer name
            data = await this.fetchLayerData(layerName);
            this.layers.set(layerName, data);
        }

        // Check if data has any valid features
        if (data.features) {
            const validFeatures = data.features.filter(f => f.geometry && f.geometry.type);
            if (validFeatures.length === 0) {
                const message = `${layerName} dataset contains no valid geographic data`;
                console.warn(message);
                throw new Error(message);
            }
        }

        // Create and add layer to map
        const layerGroup = this.createLayerGroup(layerName, data);
        this.layerGroups.set(layerName, layerGroup);
        layerGroup.addTo(this.map);

        console.log(`Layer ${layerName} added to map`);
    }

    /**
     * Update styles for layers with zoom-dependent properties
     * Called when zoom level changes - only updates weight, preserves color
     */
    updateZoomDependentStyles() {
        const zoomBucket = getZoomBucket(this.map.getZoom());
        const sweepingWeight = ZOOM_WEIGHTS[zoomBucket];
        const blueWeight = BLUE_WEIGHTS[zoomBucket];

        // Update street sweeping weight (preserve color)
        const sweepingLayer = this.layerGroups.get('streetSweeping');
        if (sweepingLayer && this.map.hasLayer(sweepingLayer) && sweepingLayer.eachLayer) {
            sweepingLayer.eachLayer((layer) => {
                if (layer.feature && !layer._isFiltered) {
                    layer.setStyle({ weight: sweepingWeight });
                }
            });
        }

        // Update blue zones weight (preserve color)
        const blueLayer = this.layerGroups.get('blueZones');
        if (blueLayer && this.map.hasLayer(blueLayer) && blueLayer.eachLayer) {
            blueLayer.eachLayer((layer) => {
                if (layer.feature && !layer._isFiltered) {
                    layer.setStyle({ weight: blueWeight });
                }
            });
        }
    }

    /**
     * Hide a layer from the map
     * @param {string} layerName Name of the layer
     */
    hideLayer(layerName) {
        console.log(`Hiding layer: ${layerName}`);

        const layerGroup = this.layerGroups.get(layerName);
        if (layerGroup) {
            // Clear sublayers and event handlers before removing to prevent memory leaks
            // (VectorGrid doesn't have clearLayers, but that's fine - just remove it)
            if (layerGroup.clearLayers) {
                layerGroup.clearLayers();
            }
            this.map.removeLayer(layerGroup);
            // Remove reference to allow garbage collection
            this.layerGroups.delete(layerName);

            // Clear VectorGrid reference if this was the VectorGrid layer
            if (this._vectorGridLayer === layerGroup) {
                this._vectorGridLayer = null;
            }

            // Clear CanvasStreetLayer reference if this was the canvas layer
            if (this._canvasStreetLayer === layerGroup) {
                this._canvasStreetLayer = null;
            }
        }
    }

    /**
     * Toggle a layer on/off
     * @param {string} layerName Name of the layer
     * @param {boolean} visible Whether layer should be visible
     */
    async toggleLayer(layerName, visible) {
        if (visible) {
            await this.showLayer(layerName);
        } else {
            this.hideLayer(layerName);
        }
    }

    /**
     * Fetch layer data from appropriate source
     * @param {string} layerName Name of the layer
     * @returns {Promise<Object>} Layer data
     */
    async fetchLayerData(layerName) {
        switch (layerName) {
            case 'parkingRegulations':
                return await this.dataLoader.fetchParkingRegulations();

            case 'streetSweeping':
                return await this.dataLoader.fetchStreetSweeping();

            case 'parkingMeters': {
                const metersData = await this.dataLoader.fetchParkingMeters();
                // Convert to GeoJSON format
                return metersToGeoJSON(metersData);
            }

            case 'blueZones':
                return await this.dataLoader.fetchBlueZones();

            default:
                throw new Error(`Unknown layer: ${layerName}`);
        }
    }

    /**
     * Filter features to only those within map bounds (with buffer)
     * Buffer factor is zoom-dependent: smaller at low zoom to limit memory usage
     * @param {Object} data GeoJSON data
     * @param {L.LatLngBounds} bounds Map bounds
     * @param {number} bufferFactor Buffer multiplier (default varies by zoom)
     * @returns {Object} Filtered GeoJSON
     */
    filterByViewport(data, bounds, bufferFactor = null) {
        // Use zoom-dependent buffer: less buffer when zoomed out (more features visible)
        if (bufferFactor === null) {
            const zoom = this.map.getZoom();
            if (zoom < 12) {
                bufferFactor = 0.2;  // Minimal buffer when very zoomed out
            } else if (zoom < 14) {
                bufferFactor = 0.5;  // Small buffer at medium zoom
            } else {
                bufferFactor = 1.0;  // Normal buffer when zoomed in
            }
        }
        if (!data || !data.features || !bounds) return data;

        // Expand bounds by buffer factor
        const latDiff = bounds.getNorth() - bounds.getSouth();
        const lngDiff = bounds.getEast() - bounds.getWest();
        const bufferedBounds = L.latLngBounds(
            [bounds.getSouth() - latDiff * bufferFactor, bounds.getWest() - lngDiff * bufferFactor],
            [bounds.getNorth() + latDiff * bufferFactor, bounds.getEast() + lngDiff * bufferFactor]
        );

        const filtered = data.features.filter(feature => {
            if (!feature.geometry || !feature.geometry.coordinates) return false;

            const coords = feature.geometry.coordinates;
            if (feature.geometry.type === 'Point') {
                return bufferedBounds.contains([coords[1], coords[0]]);
            } else if (feature.geometry.type === 'LineString') {
                // Check if any point of the line is within bounds
                return coords.some(coord => bufferedBounds.contains([coord[1], coord[0]]));
            }
            return true; // Include other geometry types
        });

        return {
            type: data.type,
            features: filtered
        };
    }

    /**
     * Create Leaflet layer group for data
     * @param {string} layerName Name of the layer
     * @param {Object} data GeoJSON data
     * @returns {L.LayerGroup} Leaflet layer group
     */
    createLayerGroup(layerName, data) {
        // Special handling for parking meters (use marker clustering)
        if (layerName === 'parkingMeters') {
            return this.createMetersLayer(data);
        }

        // Use custom Canvas layer for street sweeping (best performance + z-ordering)
        if (USE_CANVAS_LAYER && layerName === 'streetSweeping' && data.features) {
            return this.createCanvasStreetLayer(data);
        }

        // Use VectorGrid for large street sweeping dataset (much more memory efficient)
        if (USE_VECTORGRID && layerName === 'streetSweeping' && data.features && data.features.length > 1000) {
            return this.createVectorGridLayer(layerName, data);
        }

        // Render all features (no viewport filtering - Canvas renderer handles 38K efficiently)
        let processedData = data;

        // For street sweeping, transform coordinates to show both sides as parallel lines
        // Cache offset coordinates on features to avoid recalculating on every viewport refresh
        if (layerName === 'streetSweeping' && processedData.features) {
            // Check if we already calculated offsets (cached on data object)
            if (!data._offsetsCalculated) {
                console.log(`Calculating offsets for ${data.features.length} street sweeping features (one-time)...`);
                let offsetCount = 0;

                for (const feature of data.features) {
                    // Skip features without valid LineString geometry
                    if (!feature.geometry ||
                        feature.geometry.type !== 'LineString' ||
                        !feature.geometry.coordinates) continue;

                    // Calculate and cache offset coordinates on the feature
                    const offsetCoords = this.offsetLineForSide(
                        feature.geometry.coordinates,
                        feature
                    );

                    // Store offset coords in a separate property (don't modify original)
                    // Check that we got valid offset coords back
                    if (offsetCoords && offsetCoords.length >= 2 &&
                        offsetCoords[0][0] !== feature.geometry.coordinates[0][0]) {
                        feature._offsetCoords = offsetCoords;
                        offsetCount++;
                    }
                }

                data._offsetsCalculated = true;
                console.log(`✓ Cached ${offsetCount} offset calculations`);
            }

            // Filter out invalid features and apply cached offsets
            const validFeatures = processedData.features.filter(f => f.geometry && f.geometry.type);

            // Create lightweight wrapper using cached offset coords
            processedData = {
                type: processedData.type,
                features: validFeatures.map(feature => {
                    if (feature._offsetCoords) {
                        // Use cached offset - create minimal geometry wrapper
                        return {
                            type: 'Feature',
                            properties: feature.properties,
                            geometry: {
                                type: 'LineString',
                                coordinates: feature._offsetCoords
                            }
                        };
                    }
                    return feature;
                })
            };
        }

        // Create GeoJSON layer with styling
        // All layers use the same 'dataPane' for proper Canvas hit testing
        const geoJsonLayer = L.geoJSON(processedData, {
            pane: 'dataPane',
            interactive: true,  // Explicitly enable interactivity for Canvas renderer
            bubblingMouseEvents: false,  // Prevent events from bubbling to map
            style: (feature) => this.getFeatureStyle(layerName, feature),
            pointToLayer: (feature, latlng) => {
                return L.circleMarker(latlng, this.getPointStyle(layerName, feature));
            },
            onEachFeature: (feature, layer) => {
                this.addFeatureInteractions(layerName, feature, layer);
            }
        });

        // Update feature count in UI
        if (processedData.features) {
            this.updateFeatureCount(layerName, processedData.features.length);
        }

        return geoJsonLayer;
    }

    /**
     * Create VectorGrid.Slicer layer for efficient rendering of large datasets
     * This avoids creating per-feature Leaflet layer objects, dramatically reducing memory.
     *
     * @param {string} layerName Name of the layer
     * @param {Object} data GeoJSON FeatureCollection
     * @returns {L.VectorGrid.Slicer} VectorGrid layer
     */
    createVectorGridLayer(layerName, data) {
        console.log(`Creating VectorGrid layer for ${layerName} (${data.features.length} features)...`);
        const startTime = performance.now();

        // Pre-process: apply coordinate offsets for L/R sides
        // We need to do this before passing to VectorGrid since it slices the data
        if (!data._offsetsCalculated) {
            console.log('  Calculating coordinate offsets...');
            for (const feature of data.features) {
                if (!feature.geometry ||
                    feature.geometry.type !== 'LineString' ||
                    !feature.geometry.coordinates) continue;

                const offsetCoords = this.offsetLineForSide(
                    feature.geometry.coordinates,
                    feature
                );

                if (offsetCoords && offsetCoords.length >= 2 &&
                    offsetCoords[0][0] !== feature.geometry.coordinates[0][0]) {
                    // Apply offset directly to geometry for VectorGrid
                    feature.geometry.coordinates = offsetCoords;
                }
            }
            data._offsetsCalculated = true;
        }

        // Reference to this for use in callbacks
        const self = this;

        // Create the VectorGrid.Slicer layer
        // It slices GeoJSON into vector tiles client-side for efficient rendering
        const vectorGrid = L.vectorGrid.slicer(data, {
            // Rendering options
            rendererFactory: L.canvas.tile,  // Use Canvas renderer
            maxZoom: 20,
            tolerance: 3,       // Simplification tolerance (higher = more simplified)
            extent: 4096,       // Tile extent
            buffer: 64,         // Tile buffer for line rendering at edges
            indexMaxZoom: 14,   // Max zoom for spatial index
            indexMaxPoints: 100000,

            // Layer is named 'sliced' by default in VectorGrid.Slicer
            vectorTileLayerStyles: {
                sliced: function(properties, zoom) {
                    // Check if feature is filtered out
                    const filters = self.activeFilters.get('streetSweeping');
                    if (filters && !self.matchesFilters(properties, filters)) {
                        // Hidden: return invisible style
                        return { opacity: 0, fill: false };
                    }

                    // Get color using existing logic
                    const color = self.getStreetSweepingColor(properties);

                    // Zoom-dependent line weight
                    let weight;
                    if (zoom < 14) weight = 2;
                    else if (zoom < 16) weight = 3;
                    else if (zoom < 18) weight = 4;
                    else weight = 5;

                    return {
                        color: color,
                        weight: weight,
                        opacity: 0.85,
                        fill: false
                    };
                }
            },

            // Enable interactivity
            interactive: true,

            // Assign unique ID to each feature for event handling
            getFeatureId: function(feature) {
                // Use a combination of properties to create unique ID
                // or use index if available
                const p = feature.properties;
                return `${p.d || 0}_${p.s || 0}_${p.n || ''}_${p.sd || ''}`;
            },

            pane: 'dataPane'
        });

        // Add click handler
        vectorGrid.on('click', function(e) {
            if (!e.layer || !e.layer.properties) return;

            const properties = e.layer.properties;
            const color = self.getStreetSweepingColor(properties);
            const content = self.createCompactStreetPopup('streetSweeping', properties, color);

            L.popup({ className: 'street-popup', closeButton: true })
                .setLatLng(e.latlng)
                .setContent(content)
                .openOn(self.map);
        });

        // Add hover effects (only at high zoom where they're visible)
        vectorGrid.on('mouseover', function(e) {
            if (self.map.getZoom() >= 15 && e.layer) {
                // Highlight the feature
                vectorGrid.setFeatureStyle(e.layer.properties._featureId || 0, {
                    color: self.getStreetSweepingColor(e.layer.properties),
                    weight: 6,
                    opacity: 1
                });
            }
        });

        vectorGrid.on('mouseout', function(e) {
            if (e.layer) {
                // Reset to default style
                vectorGrid.resetFeatureStyle(e.layer.properties._featureId || 0);
            }
        });

        // Update feature count
        this.updateFeatureCount(layerName, data.features.length);

        const elapsed = (performance.now() - startTime).toFixed(0);
        console.log(`✓ VectorGrid layer created in ${elapsed}ms`);

        // Store reference for style updates
        this._vectorGridLayer = vectorGrid;

        return vectorGrid;
    }

    /**
     * Redraw VectorGrid layer (call after style function changes)
     */
    redrawVectorGrid() {
        if (this._vectorGridLayer) {
            this._vectorGridLayer.redraw();
        }
    }

    /**
     * Create custom Canvas layer for street sweeping
     * Uses R-tree indexing and two-pass rendering for z-ordering
     * @param {Object} data GeoJSON FeatureCollection
     * @returns {CanvasStreetLayer} Custom canvas layer
     */
    createCanvasStreetLayer(data) {
        console.log(`Creating CanvasStreetLayer for ${data.features.length} features...`);

        const self = this;

        const layer = new CanvasStreetLayer({
            // Color function - uses smart view colors by default
            colorFn: (props) => this.getStreetSweepingColor(props),

            // Popup content function
            popupFn: (props, color) => this.createCompactStreetPopup('streetSweeping', props, color)
        });

        // Load data
        layer.setData(data);

        // Store reference for color updates
        this._canvasStreetLayer = layer;

        // Update feature count
        this.updateFeatureCount('streetSweeping', layer.getTotalCount());

        return layer;
    }

    /**
     * Get the custom canvas street layer (if active)
     * @returns {CanvasStreetLayer|null}
     */
    getCanvasStreetLayer() {
        return this._canvasStreetLayer || null;
    }

    /**
     * Set the color function for the canvas street layer
     * @param {Function} colorFn (props) => color string
     */
    setStreetSweepingColorFunction(colorFn) {
        if (this._canvasStreetLayer) {
            this._canvasStreetLayer.setColorFunction(colorFn);
        }
    }

    /**
     * Refresh colors on the canvas street layer
     */
    refreshStreetSweepingColors() {
        if (this._canvasStreetLayer) {
            this._canvasStreetLayer.refreshColors();
        }
    }

    /**
     * Offset line coordinates to show both sides of street as parallel lines
     * Uses slim key: sd=side
     * @param {Array} coords GeoJSON coordinate array [[lng, lat], ...]
     * @param {Object} feature GeoJSON feature (slim format)
     * @returns {Array} GeoJSON coordinate array [[lng, lat], ...]
     */
    offsetLineForSide(coords, feature) {
        // Guard: return early if coords is null/undefined or too short
        if (!coords || coords.length < 2) {
            return coords;
        }

        const side = feature.properties.sd; // 'L' or 'R' (slim key)
        const offsetMeters = 3; // 3 meters offset from centerline

        // If no side info, return as-is
        if (!side) {
            return coords;
        }

        // Convert to LatLng for calculations
        const latLngs = coords.map(coord => L.latLng(coord[1], coord[0]));

        // Offset each point perpendicular to its direction
        const offsetCoords = [];

        for (let i = 0; i < latLngs.length; i++) {
            const current = latLngs[i];

            // Calculate perpendicular offset direction
            let bearing;
            if (i === 0) {
                // First point: use direction to next point
                bearing = this.calculateBearing(current, latLngs[i + 1]);
            } else if (i === latLngs.length - 1) {
                // Last point: use direction from previous point
                bearing = this.calculateBearing(latLngs[i - 1], current);
            } else {
                // Middle point: average of directions
                const bearing1 = this.calculateBearing(latLngs[i - 1], current);
                const bearing2 = this.calculateBearing(current, latLngs[i + 1]);
                bearing = (bearing1 + bearing2) / 2;
            }

            // Perpendicular bearing (90 degrees right for 'R', left for 'L')
            const perpBearing = bearing + (side === 'R' ? 90 : -90);

            // Calculate offset point
            const offsetPoint = this.destinationPoint(current, offsetMeters, perpBearing);

            // Convert back to GeoJSON format [lng, lat]
            offsetCoords.push([offsetPoint.lng, offsetPoint.lat]);
        }

        return offsetCoords;
    }

    /**
     * Calculate bearing between two points (in degrees)
     * @param {L.LatLng} from Starting point
     * @param {L.LatLng} to Ending point
     * @returns {number} Bearing in degrees
     */
    calculateBearing(from, to) {
        const lat1 = from.lat * Math.PI / 180;
        const lat2 = to.lat * Math.PI / 180;
        const dLng = (to.lng - from.lng) * Math.PI / 180;

        const y = Math.sin(dLng) * Math.cos(lat2);
        const x = Math.cos(lat1) * Math.sin(lat2) -
                  Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);

        const bearing = Math.atan2(y, x) * 180 / Math.PI;
        return (bearing + 360) % 360;
    }

    /**
     * Calculate destination point given distance and bearing
     * @param {L.LatLng} point Starting point
     * @param {number} distanceMeters Distance in meters
     * @param {number} bearing Bearing in degrees
     * @returns {L.LatLng} Destination point
     */
    destinationPoint(point, distanceMeters, bearing) {
        const earthRadius = 6371000; // meters
        const lat1 = point.lat * Math.PI / 180;
        const lng1 = point.lng * Math.PI / 180;
        const bearingRad = bearing * Math.PI / 180;

        const lat2 = Math.asin(
            Math.sin(lat1) * Math.cos(distanceMeters / earthRadius) +
            Math.cos(lat1) * Math.sin(distanceMeters / earthRadius) * Math.cos(bearingRad)
        );

        const lng2 = lng1 + Math.atan2(
            Math.sin(bearingRad) * Math.sin(distanceMeters / earthRadius) * Math.cos(lat1),
            Math.cos(distanceMeters / earthRadius) - Math.sin(lat1) * Math.sin(lat2)
        );

        return L.latLng(lat2 * 180 / Math.PI, lng2 * 180 / Math.PI);
    }

    /**
     * Create clustered marker layer for parking meters
     * @param {Object} data GeoJSON data
     * @returns {L.MarkerClusterGroup} Clustered marker layer
     */
    createMetersLayer(data) {
        const clusterGroup = L.markerClusterGroup({
            maxClusterRadius: 50,
            spiderfyOnMaxZoom: true,
            showCoverageOnHover: false,
            zoomToBoundsOnClick: true
        });

        if (!data.features) return clusterGroup;

        data.features.forEach(feature => {
            const coords = feature.geometry.coordinates;
            const marker = L.marker([coords[1], coords[0]], {
                icon: this.getMeterIcon()
            });

            // Add popup
            marker.bindPopup(() => this.createMeterPopup(feature.properties));

            clusterGroup.addLayer(marker);
        });

        // Update feature count
        this.updateFeatureCount('parkingMeters', data.features.length);

        return clusterGroup;
    }

    /**
     * Get pooled street sweeping style by color (for bulk assignment)
     * Use this instead of getFeatureStyle when you already know the color
     * @param {string} color Color hex code (#ff0000, #ffa500, #ffff00, #81c784, #808080)
     * @returns {Object} Pooled style object (frozen)
     */
    getPooledSweepingStyle(color) {
        const zoomBucket = getZoomBucket(this.map.getZoom());
        return getPooledSweepingStyle(color, zoomBucket);
    }

    /**
     * Get style for a feature (uses pooled style objects to avoid allocations)
     * @param {string} layerName Name of the layer
     * @param {Object} feature GeoJSON feature
     * @returns {Object} Leaflet style options (frozen, do not modify!)
     */
    getFeatureStyle(layerName, feature) {
        const props = feature.properties;
        const zoomBucket = getZoomBucket(this.map.getZoom());

        switch (layerName) {
            case 'parkingRegulations': {
                // RPP zones need unique colors per zone, so we can't pool these
                // But there are only ~30 zones, so this is fine
                const color = this.getRPPZoneColor(props);
                return {
                    color: color,
                    weight: 3,
                    opacity: 0.8,
                    fillOpacity: 0.2,
                    fillColor: color
                };
            }

            case 'streetSweeping': {
                // Use pooled style object (no allocation!)
                const color = this.getStreetSweepingColor(props);
                return getPooledSweepingStyle(color, zoomBucket);
            }

            case 'blueZones': {
                // Use pooled style object (no allocation!)
                return BLUE_ZONE_STYLE_POOL[zoomBucket];
            }

            default:
                return DEFAULT_STYLE;
        }
    }

    /**
     * Get point marker style
     * @param {string} layerName Name of the layer
     * @param {Object} feature GeoJSON feature
     * @returns {Object} Leaflet circle marker options
     */
    getPointStyle(layerName, feature) {
        return {
            radius: 6,
            fillColor: '#3388ff',
            color: '#fff',
            weight: 1,
            opacity: 1,
            fillOpacity: 0.8
        };
    }

    /**
     * Get color for street sweeping based on day of week
     * Uses slim key: d=dayIndex (0=Sunday, 1=Monday, ..., 6=Saturday, 7=Holiday)
     * @param {Object} props Feature properties (slim format)
     * @returns {string} Color hex code
     */
    getStreetSweepingColor(props) {
        // Colors indexed by dayIndex (0=Sun, 1=Mon, ..., 6=Sat, 7=Holiday)
        const dayColors = [
            '#f032e6',      // 0 = Sunday - Magenta
            '#e6194B',      // 1 = Monday - Red
            '#f58231',      // 2 = Tuesday - Orange
            '#ffe119',      // 3 = Wednesday - Yellow
            '#3cb44b',      // 4 = Thursday - Green
            '#4363d8',      // 5 = Friday - Blue
            '#911eb4',      // 6 = Saturday - Purple
            '#00ced1'       // 7 = Holiday - Dark Turquoise
        ];

        const dayIndex = props.d;
        if (dayIndex !== undefined && dayIndex >= 0 && dayIndex <= 7) {
            return dayColors[dayIndex];
        }

        return '#888888';  // Gray for missing data
    }

    /**
     * Get color for RPP zone
     * Uses slim key: z=zone
     * @param {Object} props Feature properties (slim format)
     * @returns {string} Color hex code
     */
    getRPPZoneColor(props) {
        return this.getZoneColorByName(props.z);
    }

    /**
     * Get zone color by zone name
     * @param {string} zoneName Zone letter (A-Z, AA, etc.)
     * @returns {string} Color hex code
     */
    getZoneColorByName(zoneName) {
        const zoneColors = {
            'A': '#e6194B',      // Red
            'B': '#f58231',      // Orange
            'C': '#ffe119',      // Yellow
            'D': '#bfef45',      // Lime
            'E': '#3cb44b',      // Green
            'F': '#42d4f4',      // Cyan
            'G': '#4363d8',      // Blue
            'H': '#911eb4',      // Purple
            'I': '#f032e6',      // Magenta
            'J': '#fabed4',      // Pink
            'K': '#469990',      // Teal
            'L': '#dcbeff',      // Lavender
            'M': '#9A6324',      // Brown
            'N': '#fffac8',      // Beige
            'O': '#800000',      // Maroon
            'P': '#aaffc3',      // Mint
            'Q': '#808000',      // Olive
            'R': '#ffd8b1',      // Apricot
            'S': '#000075',      // Navy
            'T': '#a9a9a9',      // Grey
            'U': '#e6beff',      // Lilac
            'V': '#aa6e28',      // Tan
            'W': '#4b0082',      // Indigo
            'X': '#ff69b4',      // Hot Pink
            'Y': '#00ced1',      // Dark Turquoise
            'Z': '#ff6347',      // Tomato
            'AA': '#FF1493',     // Deep Pink
            'BB': '#32CD32',     // Lime Green
            'CC': '#FF8C00',     // Dark Orange
            'DD': '#9370DB',     // Medium Purple
            'EE': '#20B2AA',     // Light Sea Green
            'FF': '#DC143C',     // Crimson
            'HV': '#8B4513'      // Saddle Brown
        };

        if (zoneName && zoneColors[zoneName]) {
            return zoneColors[zoneName];
        }

        return '#3388ff';  // Default blue for unknown zones
    }

    /**
     * Get custom icon for parking meter
     * @returns {L.DivIcon} Custom marker icon
     */
    getMeterIcon() {
        return L.divIcon({
            className: 'meter-icon',
            html: '<div style="width: 10px; height: 10px; background: #2196F3; border: 2px solid white; border-radius: 50%;"></div>',
            iconSize: [14, 14],
            iconAnchor: [7, 7]
        });
    }

    /**
     * Add interactions (click, hover) to a feature
     * Uses shared bound handlers instead of per-feature closures to save memory.
     * Feature data is retrieved from e.target.feature in the handlers.
     *
     * @param {string} layerName Name of the layer
     * @param {Object} feature GeoJSON feature
     * @param {L.Layer} layer Leaflet layer
     */
    addFeatureInteractions(layerName, feature, layer) {
        // Store layerName on the layer for handler access (small string, not a closure)
        layer._layerName = layerName;

        if (layerName === 'parkingRegulations') {
            // Zones: click for popup, hover for highlight
            layer.on('click', this._onZoneClick);
            layer.on('mouseover', this._onZoneMouseover);
            layer.on('mouseout', this._onZoneMouseout);
        } else {
            // Streets/blue zones: click for popup
            layer.on('click', this._onFeatureClick);

            // Skip hover effects for street sweeping at low zoom (not visible anyway)
            const zoom = this.map.getZoom();
            if (layerName !== 'streetSweeping' || zoom >= 15) {
                layer.on('mouseover', this._onFeatureMouseover);
                layer.on('mouseout', this._onFeatureMouseout);
            }
        }
    }

    // =========================================================================
    // Shared Event Handlers (bound once in constructor, no per-feature closures)
    // =========================================================================

    /** Handle zone click - show popup (but prioritize street segments) */
    _onZoneClick(e) {
        console.log('=== Zone click ===');
        console.log('  latlng:', e.latlng);
        console.log('  _canvasStreetLayer:', !!this._canvasStreetLayer);

        const layer = e.target;

        // ALWAYS check for street segments first, even if zone is filtered
        // This ensures streets are clickable even when zones are hidden
        if (this._canvasStreetLayer) {
            const segment = this._canvasStreetLayer._hitTestLatLng(e.latlng);
            console.log('  street segment found:', !!segment);
            if (segment) {
                // Show street popup instead of zone popup
                const content = this.createCompactStreetPopup('streetSweeping', segment.props, segment.color);
                L.popup({ className: 'street-popup', closeButton: true })
                    .setLatLng(e.latlng)
                    .setContent(content)
                    .openOn(this.map);
                return;
            }
        }

        // No street segment found - check if zone is filtered before showing zone popup
        if (layer._isFiltered) {
            console.log('  layer is filtered, no street found, ignoring');
            return;
        }

        // Show zone popup
        const feature = layer.feature;
        const zoneColor = this.getZoneColorByName(feature.properties.z);
        const content = this.createZoneHoverPopup(feature.properties, zoneColor);

        const popup = L.popup({ className: 'zone-popup', closeButton: true })
            .setLatLng(e.latlng)
            .setContent(content);

        setTimeout(() => popup.openOn(this.map), 0);
    }

    /** Handle zone mouseover - highlight */
    _onZoneMouseover(e) {
        const layer = e.target;
        if (!layer._isFiltered) {
            layer.setStyle({ weight: 4, opacity: 1, fillOpacity: 0.4 });
        }
    }

    /** Handle zone mouseout - restore style */
    _onZoneMouseout(e) {
        const layer = e.target;
        const feature = layer.feature;
        const layerName = layer._layerName;
        const baseStyle = this.getFeatureStyle(layerName, feature);

        if (layer._isFiltered) {
            layer.setStyle({ ...baseStyle, opacity: 0, fillOpacity: 0 });
        } else {
            layer.setStyle(baseStyle);
        }
    }

    /** Handle street/feature click - show popup */
    _onFeatureClick(e) {
        const layer = e.target;
        const feature = layer.feature;
        const layerName = layer._layerName;

        const featureColor = this.getFeatureStyle(layerName, feature).color;
        const content = this.createCompactStreetPopup(layerName, feature.properties, featureColor);

        const popup = L.popup({ className: 'street-popup', closeButton: true })
            .setLatLng(e.latlng)
            .setContent(content);

        setTimeout(() => popup.openOn(this.map), 0);
    }

    /** Handle street/feature mouseover - highlight */
    _onFeatureMouseover(e) {
        const layer = e.target;
        if (!layer._isFiltered) {
            // Save current style before highlighting (for restore on mouseout)
            layer._preHoverStyle = {
                color: layer.options.color,
                weight: layer.options.weight,
                opacity: layer.options.opacity
            };
            layer.setStyle({ weight: 6, opacity: 1 });
        }
    }

    /** Handle street/feature mouseout - restore style */
    _onFeatureMouseout(e) {
        const layer = e.target;
        if (layer._isFiltered) return;

        // Restore to pre-hover state
        if (layer._preHoverStyle) {
            layer.setStyle(layer._preHoverStyle);
        }
    }

    /**
     * Create popup content for a feature
     * @param {string} layerName Name of the layer
     * @param {Object} props Feature properties
     * @returns {string} HTML content
     */
    createFeaturePopup(layerName, props) {
        switch (layerName) {
            case 'parkingRegulations':
                return this.createRegulationsPopup(props);

            case 'streetSweeping':
                return this.createSweepingPopup(props);

            case 'blueZones':
                return this.createBlueZonePopup(props);

            default:
                return `<div class="popup-content"><pre>${JSON.stringify(props, null, 2)}</pre></div>`;
        }
    }

    /**
     * Create popup for parking regulations
     * Uses slim keys: z=zone, hr=hrLimit
     * @param {Object} props Feature properties (slim format)
     * @returns {string} HTML content
     */
    createRegulationsPopup(props) {
        return `
            <div class="popup-content">
                <h3>Residential Parking Permit Zone ${props.z || ''}</h3>
                ${props.hr ? `<p><strong>Time Limit:</strong> ${props.hr} hour${props.hr > 1 ? 's' : ''}</p>` : ''}
            </div>
        `;
    }

    /**
     * Create compact hover popup for zones
     * Uses slim keys: z=zone, hr=hrLimit
     * @param {Object} props Feature properties (slim format)
     * @param {string} zoneColor Color for the zone border
     * @returns {string} HTML content
     */
    createZoneHoverPopup(props, zoneColor) {
        const zoneName = props.z;
        const timeLimit = props.hr ? `${props.hr}hr limit` : '';

        return `
            <div class="zone-hover-popup" style="border-color: ${zoneColor}">
                <strong>RPP Zone ${zoneName || '?'}</strong>
                ${timeLimit ? `<div class="zone-time-info">${timeLimit}</div>` : ''}
            </div>
        `;
    }

    /**
     * Create popup for street sweeping
     * Uses slim keys: n=streetName, d=dayIndex, s=startMin, e=endMin
     * @param {Object} props Feature properties (slim format)
     * @returns {string} HTML content
     */
    createSweepingPopup(props) {
        const day = formatDayName(props.d);
        const fromHour = formatTime(props.s);
        const toHour = formatTime(props.e);
        const timeRange = fromHour || toHour ? `${fromHour} - ${toHour}` : '';

        return `
            <div class="popup-content">
                <h3>Street Cleaning</h3>
                ${props.n ? `<p><strong>Street:</strong> ${props.n}</p>` : ''}
                ${day ? `<p><strong>Day:</strong> ${day}</p>` : ''}
                ${timeRange ? `<p><strong>Time:</strong> ${timeRange}</p>` : ''}
            </div>
        `;
    }

    /**
     * Create popup for blue zone (accessible parking)
     * Uses slim keys: ad=address, dt=siteDetail, lg=legend, sl=spaceLength
     * @param {Object} props Feature properties (slim format)
     * @returns {string} HTML content
     */
    createBlueZonePopup(props) {
        return `
            <div class="popup-content">
                <h3>Accessible Parking (Blue Zone)</h3>
                ${props.ad ? `<p><strong>Address:</strong> ${props.ad}</p>` : ''}
                ${props.dt ? `<p><strong>Location:</strong> ${props.dt}</p>` : ''}
                ${props.lg ? `<p><strong>Sign:</strong> ${props.lg}</p>` : ''}
                ${props.sl ? `<p><strong>Space Length:</strong> ${props.sl} ft</p>` : ''}
            </div>
        `;
    }

    /**
     * Create compact popup for street features (sweeping, blue zones)
     * Single-line dense format with color bar, matching zone popup style
     *
     * Uses slim property keys directly (no remapping):
     *   Street sweeping: n=streetName, d=dayIndex, s=startMin, e=endMin, sd=side
     *   Blue zones: ad=address, dt=siteDetail, sl=spaceLength
     *
     * @param {string} layerName Name of the layer
     * @param {Object} props Feature properties (slim format)
     * @param {string} color Feature color for the left border
     * @returns {string} HTML content
     */
    createCompactStreetPopup(layerName, props, color) {
        if (layerName === 'streetSweeping') {
            // Slim keys: n=streetName, d=dayIndex, s=startMin, e=endMin, sd=side, z=zone, hr=hrLimit
            const streetName = props.n || 'Street Cleaning';
            // Derive human-readable values on-demand
            const day = formatDayName(props.d);
            const fromHour = formatTime(props.s);
            const toHour = formatTime(props.e);
            const timeRange = fromHour && toHour ? `${fromHour}–${toHour}` : '';
            const side = props.sd === 'L' ? 'Left' : props.sd === 'R' ? 'Right' : '';

            // Combine info on one line: "Street Name · Day · Time · Side"
            const info = [day, timeRange, side].filter(Boolean).join(' · ');

            // RPP zone info (if segment is in an RPP zone)
            // props.z may be comma-separated if in multiple zones (e.g., "A,B")
            let rppInfo = '';
            if (props.z) {
                const zones = props.z.split(',');
                const hrLimit = props.hr || 2;
                const zoneLabel = zones.length > 1 ? 'RPP Zones' : 'RPP Zone';
                const zoneList = zones.join(', ');
                rppInfo = `<div class="street-rpp-info">${zoneLabel} ${zoneList} · ${hrLimit}hr limit</div>`;
            }

            return `
                <div class="street-hover-popup" style="border-color: ${color}">
                    <strong>${streetName}</strong>
                    ${info ? `<div class="street-time-info">${info}</div>` : ''}
                    ${rppInfo}
                </div>
            `;
        } else if (layerName === 'blueZones') {
            // Slim keys: ad=address, dt=siteDetail, sl=spaceLength
            const address = props.ad || 'Blue Zone';
            const detail = props.dt || '';
            const length = props.sl ? `${props.sl}ft` : '';

            const info = [detail, length].filter(Boolean).join(' · ');

            return `
                <div class="street-hover-popup" style="border-color: ${color}">
                    <strong>${address}</strong>
                    ${info ? `<div class="street-time-info">${info}</div>` : ''}
                </div>
            `;
        }

        // Fallback for other layers
        return this.createFeaturePopup(layerName, props);
    }

    /**
     * Create popup for parking meter
     * Uses slim keys: n=streetName, mt=meterType, r=rates
     * @param {Object} props Feature properties (slim format)
     * @returns {string} HTML content
     */
    createMeterPopup(props) {
        return `
            <div class="popup-content">
                <h3>Parking Meter</h3>
                ${props.n ? `<p><strong>Street:</strong> ${props.n}</p>` : ''}
                ${props.mt ? `<p><strong>Type:</strong> ${props.mt}</p>` : ''}
                ${props.r ? `<p><strong>Rates:</strong> ${props.r}</p>` : ''}
            </div>
        `;
    }

    /**
     * Update feature count in UI
     * @param {string} layerName Name of the layer
     * @param {number} count Number of features
     */
    updateFeatureCount(layerName, count) {
        const countEl = document.querySelector(`[data-count="${layerName}"]`);
        if (countEl) {
            countEl.textContent = `(${count.toLocaleString()})`;
        }
    }

    /**
     * Apply filters to a layer
     * @param {string} layerName Name of the layer
     * @param {Object} filters Filter criteria
     */
    applyFilters(layerName, filters) {
        console.log(`Applying filters to ${layerName}:`, filters);

        this.activeFilters.set(layerName, filters);

        const layerGroup = this.layerGroups.get(layerName);
        if (!layerGroup) return;

        // CanvasStreetLayer: use setFilter method
        if (this._canvasStreetLayer && layerGroup === this._canvasStreetLayer) {
            const self = this;
            if (!filters || Object.keys(filters).length === 0) {
                this._canvasStreetLayer.clearFilter();
            } else {
                this._canvasStreetLayer.setFilter((props) => this.matchesFilters(props, filters));
            }
            this.updateFeatureCount(layerName, this._canvasStreetLayer.getVisibleCount());
            return;
        }

        // VectorGrid: just redraw - the style function checks filters
        if (layerGroup.redraw && !layerGroup.eachLayer) {
            this.redrawVectorGrid();
            // Count visible features from source data
            const data = this.layers.get(layerName);
            if (data && data.features) {
                const visibleCount = data.features.filter(f =>
                    this.matchesFilters(f.properties, filters)
                ).length;
                this.updateFeatureCount(layerName, visibleCount);
            }
            return;
        }

        // L.geoJSON: iterate layers
        let visibleCount = 0;

        layerGroup.eachLayer((layer) => {
            if (layer.feature) {
                const shouldShow = this.matchesFilters(layer.feature.properties, filters);

                if (shouldShow) {
                    // Restore full original style for visible features
                    const baseStyle = this.getFeatureStyle(layerName, layer.feature);
                    layer.setStyle(baseStyle);
                    layer._isFiltered = false;
                    visibleCount++;
                } else {
                    // Hide filtered-out features by setting opacity to 0
                    // Keep the base style but make it invisible
                    const baseStyle = this.getFeatureStyle(layerName, layer.feature);
                    layer.setStyle({ ...baseStyle, opacity: 0, fillOpacity: 0 });
                    layer._isFiltered = true;
                }
            }
        });

        // Update feature count
        this.updateFeatureCount(layerName, visibleCount);
    }

    /**
     * Check if feature properties match filter criteria
     * @param {Object} props Feature properties
     * @param {Object} filters Filter criteria
     * @returns {boolean} True if matches
     */
    matchesFilters(props, filters) {
        // If no filters, show everything
        if (!filters || Object.keys(filters).length === 0) {
            return true;
        }

        // Check each filter criterion
        for (const [key, value] of Object.entries(filters)) {
            if (value === null || value === undefined || value === '') {
                continue;
            }

            const propValue = props[key];

            // Handle array values (multi-select)
            if (Array.isArray(value)) {
                // Empty array means "none selected" = hide all
                if (value.length === 0) {
                    return false;
                }

                // For weekday matching, compare day indices
                // Filter values are strings like "0", "1", ..., "7"
                // Props.d is the day index (0=Sun, 1=Mon, ..., 6=Sat, 7=Holiday)
                if (key === 'weekday') {
                    const dayIndex = props.d;
                    if (dayIndex === undefined || dayIndex === null) {
                        // No day data - filter out
                        return false;
                    }
                    // Convert day index to string for comparison with checkbox values
                    if (!value.includes(String(dayIndex))) {
                        return false;
                    }
                } else if (!value.includes(propValue)) {
                    return false;
                }
            } else {
                // Handle single value
                if (propValue !== value) {
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * Get layer data if already loaded
     * @param {string} layerName Name of the layer
     * @returns {Object|null} Layer data or null
     */
    getLayerData(layerName) {
        return this.layers.get(layerName) || null;
    }

    /**
     * Check if layer is currently visible
     * @param {string} layerName Name of the layer
     * @returns {boolean} True if visible
     */
    isLayerVisible(layerName) {
        const layerGroup = this.layerGroups.get(layerName);
        return layerGroup && this.map.hasLayer(layerGroup);
    }

    /**
     * Clear all filters on a layer
     * @param {string} layerName Name of the layer
     */
    clearFilters(layerName) {
        this.activeFilters.delete(layerName);

        const layerGroup = this.layerGroups.get(layerName);
        if (!layerGroup) return;

        // CanvasStreetLayer: use clearFilter method
        if (this._canvasStreetLayer && layerGroup === this._canvasStreetLayer) {
            this._canvasStreetLayer.clearFilter();
            this.updateFeatureCount(layerName, this._canvasStreetLayer.getTotalCount());
            return;
        }

        // VectorGrid: just redraw - no filters means all visible
        if (layerGroup.redraw && !layerGroup.eachLayer) {
            this.redrawVectorGrid();
            const data = this.layers.get(layerName);
            if (data && data.features) {
                this.updateFeatureCount(layerName, data.features.length);
            }
            return;
        }

        // L.geoJSON: iterate layers
        let totalCount = 0;

        layerGroup.eachLayer((layer) => {
            if (layer.feature) {
                const style = this.getFeatureStyle(layerName, layer.feature);
                layer.setStyle(style);
                layer._isFiltered = false;
                totalCount++;
            }
        });

        // Update feature count
        this.updateFeatureCount(layerName, totalCount);
    }
}
