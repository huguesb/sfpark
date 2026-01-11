/**
 * SFParkMapAdapter - Adapter layer that provides a Leaflet-compatible interface
 * for the custom SFParkMap implementation.
 *
 * This allows the existing SmartViewController and LayerManager to work with
 * the new map implementation with minimal changes.
 */

import { SFParkMap } from './SFParkMap.js';

/**
 * Adapter that wraps SFParkMap to provide Leaflet-like API
 */
export class SFParkMapAdapter {
    /**
     * @param {HTMLElement} container Container element
     * @param {Object} options Map options
     */
    constructor(container, options = {}) {
        this.map = new SFParkMap(container, options);
        this._layerVisibility = new Map();
        this._layerData = new Map();
        this._listeners = new Map();

        // Zone colors (same as LayerManager)
        this._zoneColors = {
            'A': '#e6194B', 'B': '#f58231', 'C': '#ffe119', 'D': '#bfef45',
            'E': '#3cb44b', 'F': '#42d4f4', 'G': '#4363d8', 'H': '#911eb4',
            'I': '#f032e6', 'J': '#fabed4', 'K': '#469990', 'L': '#dcbeff',
            'M': '#9A6324', 'N': '#fffac8', 'O': '#800000', 'P': '#aaffc3',
            'Q': '#808000', 'R': '#ffd8b1', 'S': '#000075', 'T': '#a9a9a9',
            'U': '#e6beff', 'V': '#aa6e28', 'W': '#4b0082', 'X': '#ff69b4',
            'Y': '#00ced1', 'Z': '#ff6347', 'AA': '#FF1493', 'BB': '#32CD32',
            'CC': '#FF8C00', 'DD': '#9370DB', 'EE': '#20B2AA', 'FF': '#DC143C',
            'HV': '#8B4513'
        };

        // Street sweeping day colors
        this._dayColors = [
            '#f032e6', '#e6194B', '#f58231', '#ffe119',
            '#3cb44b', '#4363d8', '#911eb4', '#00ced1'
        ];

        // Default color function (expects new format with props.sc schedules array)
        this._streetColorFn = (props) => {
            const schedules = props.sc || [];
            if (schedules.length === 0) return '#888888';
            const d = schedules[0].d;
            return d !== undefined && d >= 0 && d <= 7 ? this._dayColors[d] : '#888888';
        };
    }

    // =========================================================================
    // Leaflet-compatible API
    // =========================================================================

    /**
     * Get current zoom level
     */
    getZoom() {
        return this.map.getZoom();
    }

    /**
     * Set zoom level
     */
    setZoom(zoom) {
        this.map.setZoom(zoom);
    }

    /**
     * Get current center
     */
    getCenter() {
        return this.map.getCenter();
    }

    /**
     * Get map bounds (returns Leaflet-like bounds object)
     */
    getBounds() {
        const b = this.map.getBounds();
        return {
            getNorth: () => b.north,
            getSouth: () => b.south,
            getEast: () => b.east,
            getWest: () => b.west,
            contains: (latlng) => {
                const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
                const lng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
                return lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
            }
        };
    }

    /**
     * Get map size
     */
    getSize() {
        return { x: this.map.viewport.width, y: this.map.viewport.height };
    }

    /**
     * Get container element
     */
    getContainer() {
        return this.map.container;
    }

    /**
     * Get pane (returns container for compatibility)
     */
    getPane(name) {
        return this.map.container;
    }

    /**
     * Create pane (no-op for compatibility)
     */
    createPane(name) {
        return this.map.container;
    }

    /**
     * Check if map has layer
     */
    hasLayer(layer) {
        return this._layerVisibility.get(layer) === true;
    }

    /**
     * Remove layer from map
     */
    removeLayer(layer) {
        this._layerVisibility.set(layer, false);
    }

    /**
     * Add event listener
     */
    on(event, handler, context) {
        if (context) handler = handler.bind(context);

        if (!this._listeners.has(event)) {
            this._listeners.set(event, []);
        }
        this._listeners.get(event).push(handler);

        // Map some events to viewport changes
        if (event === 'moveend' || event === 'zoomend' || event === 'resize') {
            this.map.viewport.onChange(() => {
                this._fireEvent(event);
            });
        }

        return this;
    }

    /**
     * Remove event listener
     */
    off(event, handler, context) {
        const handlers = this._listeners.get(event);
        if (handlers) {
            const idx = handlers.indexOf(handler);
            if (idx >= 0) handlers.splice(idx, 1);
        }
        return this;
    }

    _fireEvent(event, data) {
        const handlers = this._listeners.get(event);
        if (handlers) {
            for (const handler of handlers) {
                handler(data || {});
            }
        }
    }

    /**
     * Convert lat/lng to container point
     */
    latLngToContainerPoint(latlng) {
        const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
        const lng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
        const pt = this.map.viewport.latLngToPixel(lat, lng);
        return { x: pt.x, y: pt.y };
    }

    /**
     * Convert container point to lat/lng
     */
    containerPointToLatLng(point) {
        const x = point.x !== undefined ? point.x : point[0];
        const y = point.y !== undefined ? point.y : point[1];
        return this.map.viewport.pixelToLatLng(x, y);
    }

    // =========================================================================
    // LayerManager-compatible API
    // =========================================================================

    /**
     * Toggle layer visibility
     */
    async toggleLayer(layerName, visible) {
        this._layerVisibility.set(layerName, visible);

        if (visible && !this._layerData.has(layerName)) {
            // Layer data not loaded yet - will be set via setLayerData
            return;
        }

        if (layerName === 'streetSweeping') {
            if (visible) {
                const data = this._layerData.get(layerName);
                if (data) {
                    this.map.setStreetData(data);
                    this.map.setStreetColorFunction(this._streetColorFn);
                }
            } else {
                this.map.setStreetData(null);
            }
        } else if (layerName === 'parkingRegulations') {
            if (visible) {
                const data = this._layerData.get(layerName);
                if (data) {
                    this.map.setZoneData(data);
                    this.map.setZoneColorFunction((props) => {
                        const zone = props.z;
                        return this._zoneColors[zone] || '#3388ff';
                    });
                }
            } else {
                this.map.setZoneData(null);
            }
        } else if (layerName === 'parkingMeters') {
            if (visible) {
                const data = this._layerData.get(layerName);
                if (data) {
                    this.map.setMeterData(data);
                    this.map.setMeterColorFunction(() => '#ff6b6b');
                }
            } else {
                this.map.setMeterData(null);
            }
        } else if (layerName === 'blueZones') {
            if (visible) {
                const data = this._layerData.get(layerName);
                if (data) {
                    this.map.setBlueZoneData(data);
                    this.map.setBlueZoneColorFunction(() => '#2196f3');
                }
            } else {
                this.map.setBlueZoneData(null);
            }
        }
    }

    /**
     * Check if layer is visible
     */
    isLayerVisible(layerName) {
        return this._layerVisibility.get(layerName) === true;
    }

    /**
     * Set layer data
     */
    setLayerData(layerName, data) {
        this._layerData.set(layerName, data);

        // If layer is already visible, update it
        if (this.isLayerVisible(layerName)) {
            this.toggleLayer(layerName, true);
        }
    }

    /**
     * Get layer data
     */
    getLayerData(layerName) {
        return this._layerData.get(layerName) || null;
    }

    /**
     * Set street sweeping color function
     */
    setStreetColorFunction(colorFn) {
        this._streetColorFn = colorFn;
        this.map.setStreetColorFunction(colorFn);
    }

    /**
     * Refresh street colors
     */
    refreshStreetColors() {
        this.map.refreshStreetColors();
    }

    /**
     * Get zone color by name
     */
    getZoneColorByName(zone) {
        return this._zoneColors[zone] || '#3388ff';
    }

    /**
     * Get street sweeping color
     */
    getStreetSweepingColor(props) {
        return this._streetColorFn(props);
    }

    /**
     * Get feature style for a layer
     */
    getFeatureStyle(layerName, feature) {
        const props = feature.properties || feature;
        if (layerName === 'streetSweeping') {
            const color = this._streetColorFn(props);
            return { color, weight: 3, opacity: 0.85 };
        }
        if (layerName === 'parkingRegulations') {
            const color = this._zoneColors[props.z] || '#3388ff';
            return { color, weight: 3, opacity: 0.8, fillOpacity: 0.2, fillColor: color };
        }
        return { color: '#666', weight: 2, opacity: 0.6 };
    }

    /**
     * Get pooled sweeping style (for compatibility)
     */
    getPooledSweepingStyle(color) {
        return { color, weight: 3, opacity: 0.85 };
    }

    /**
     * Get the canvas street layer reference
     * Returns an object with compatible interface
     */
    getCanvasStreetLayer() {
        const self = this;
        return {
            setColorFunction(colorFn) {
                self._streetColorFn = colorFn;
                self.map.setStreetColorFunction(colorFn);
            },
            refreshColors() {
                self.map.refreshStreetColors();
            },
            getTotalCount() {
                return self._layerData.get('streetSweeping')?.features?.length || 0;
            },
            getVisibleCount() {
                return self._layerData.get('streetSweeping')?.features?.length || 0;
            }
        };
    }

    /**
     * Set view (center + zoom)
     */
    setView(latlng, zoom, options) {
        const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
        const lng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
        this.map.setCenter(lat, lng);
        if (zoom !== undefined) {
            this.map.setZoom(zoom);
        }
        return this;
    }

    /**
     * Fly to location (alias for setView in custom map)
     */
    flyTo(latlng, zoom, options) {
        return this.setView(latlng, zoom, options);
    }

    /**
     * Pan to location
     */
    panTo(latlng, options) {
        const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
        const lng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
        this.map.setCenter(lat, lng);
        return this;
    }

    /**
     * Add a user location marker
     */
    addUserMarker(lat, lng, accuracy) {
        this.map.setUserLocation(lat, lng, accuracy);

        // Return a mock marker object for compatibility
        const self = this;
        return {
            setLatLng: (latlng) => {
                const newLat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
                const newLng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
                self.map.setUserLocation(newLat, newLng, accuracy);
            },
            getLatLng: () => {
                const loc = self.map._userLocation;
                return loc ? { lat: loc.lat, lng: loc.lng } : null;
            },
            remove: () => {
                self.map.clearUserLocation();
            }
        };
    }

    /**
     * Show a popup at the given location
     * @param {Object|Array} latlng Location {lat, lng} or [lat, lng]
     * @param {string} content HTML content for popup
     */
    showPopup(latlng, content) {
        const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
        const lng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
        const pt = this.map.viewport.latLngToPixel(lat, lng);
        this.map._showPopup(pt.x, pt.y, content);
    }

    /**
     * Close any open popup
     */
    closePopup() {
        this.map.closePopup();
    }

    /**
     * Add a search marker at the given location
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     * @returns {Object} Marker-like object with remove() method
     */
    addSearchMarker(lat, lng) {
        // Store search marker location for rendering
        this._searchMarker = { lat, lng };
        this.map.render();

        const self = this;
        return {
            setLatLng: (latlng) => {
                const newLat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
                const newLng = Array.isArray(latlng) ? latlng[1] : latlng.lng;
                self._searchMarker = { lat: newLat, lng: newLng };
                self.map.render();
            },
            remove: () => {
                self._searchMarker = null;
                self.map.render();
            },
            bindPopup: (content) => {
                self._searchMarkerPopup = content;
                return { openPopup: () => self.showPopup({ lat, lng }, content) };
            }
        };
    }

    /**
     * Destroy the map
     */
    destroy() {
        this.map.destroy();
        this._layerVisibility.clear();
        this._layerData.clear();
        this._listeners.clear();
    }
}

/**
 * Create a map instance
 * @param {string} containerId Container element ID
 * @param {Object} options Map options
 * @returns {SFParkMapAdapter} Map instance
 */
export function createMap(containerId, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) {
        throw new Error(`Container element '${containerId}' not found`);
    }

    console.log('Using custom SFParkMap implementation');
    return new SFParkMapAdapter(container, options);
}
