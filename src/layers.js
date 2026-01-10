/**
 * Layer manager for handling map data layers
 * Manages layer visibility, styling, and filtering
 */

import { metersToGeoJSON } from './utils.js';

export class LayerManager {
    constructor(map, dataLoader) {
        this.map = map;
        this.dataLoader = dataLoader;
        this.layers = new Map(); // Stores loaded data
        this.layerGroups = new Map(); // Stores Leaflet layer groups
        this.activeFilters = new Map(); // Stores active filters per layer
        this.viewportRefreshTimer = null; // Debounce timer for viewport updates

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
     */
    refreshViewportFilteredLayers() {
        // Prevent concurrent refreshes
        if (this._isRefreshing) return;

        // Only refresh streetSweeping layer if it's visible and uses viewport filtering
        const streetSweepingLayer = this.layerGroups.get('streetSweeping');
        if (!streetSweepingLayer) return;

        const data = this.layers.get('streetSweeping');
        if (!data || !data.features || data.features.length <= 10000) return;

        this._isRefreshing = true;

        try {
            console.log('Refreshing street sweeping layer for new viewport...');

            // Remove old layer safely
            if (this.map.hasLayer(streetSweepingLayer)) {
                this.map.removeLayer(streetSweepingLayer);
            }

            // Create new layer with updated viewport
            const newLayer = this.createLayerGroup('streetSweeping', data);
            this.layerGroups.set('streetSweeping', newLayer);
            this.map.addLayer(newLayer);
        } catch (error) {
            console.error('Error refreshing viewport layers:', error);
        } finally {
            this._isRefreshing = false;
        }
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
     * Called when zoom level changes
     */
    updateZoomDependentStyles() {
        const zoomDependentLayers = ['streetSweeping', 'blueZones'];

        for (const layerName of zoomDependentLayers) {
            const layerGroup = this.layerGroups.get(layerName);
            if (!layerGroup || !this.map.hasLayer(layerGroup)) continue;

            layerGroup.eachLayer((layer) => {
                if (layer.feature && !layer._isFiltered) {
                    const style = this.getFeatureStyle(layerName, layer.feature);
                    layer.setStyle(style);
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
            this.map.removeLayer(layerGroup);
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
     * @param {Object} data GeoJSON data
     * @param {L.LatLngBounds} bounds Map bounds
     * @param {number} bufferFactor Buffer multiplier (1.5 = 50% extra on each side)
     * @returns {Object} Filtered GeoJSON
     */
    filterByViewport(data, bounds, bufferFactor = 2.0) {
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

        // For large datasets, only render features in viewport
        let processedData = data;
        if (layerName === 'streetSweeping' && data.features && data.features.length > 10000) {
            const bounds = this.map.getBounds();
            const originalCount = data.features.length;
            processedData = this.filterByViewport(data, bounds);
            console.log(`Viewport filtering: ${originalCount} → ${processedData.features.length} features (${((processedData.features.length/originalCount)*100).toFixed(1)}%)`);
        }

        // For street sweeping, transform coordinates to show both sides as parallel lines
        if (layerName === 'streetSweeping' && processedData.features) {
            console.log(`Offsetting ${processedData.features.length} street sweeping features...`);
            let offsetCount = 0;
            let skippedCount = 0;
            processedData = {
                ...processedData,
                features: processedData.features
                    .filter(feature => {
                        // Skip features with null or missing geometry
                        if (!feature.geometry || !feature.geometry.type) {
                            skippedCount++;
                            return false;
                        }
                        return true;
                    })
                    .map(feature => {
                        if (feature.geometry.type === 'LineString') {
                            const offsetCoords = this.offsetLineForSide(
                                feature.geometry.coordinates,
                                feature
                            );
                            // Check if coordinates actually changed
                            const hasOffset = offsetCoords[0][0] !== feature.geometry.coordinates[0][0];
                            if (hasOffset) offsetCount++;
                            return {
                                ...feature,
                                geometry: {
                                    ...feature.geometry,
                                    coordinates: offsetCoords
                                }
                            };
                        }
                        return feature;
                    })
            };
            if (skippedCount > 0) {
                console.log(`Skipped ${skippedCount} features with null geometry`);
            }
            console.log(`✓ Offset ${offsetCount} features (${(offsetCount/processedData.features.length*100).toFixed(1)}%)`);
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
     * Offset line coordinates to show both sides of street as parallel lines
     * @param {Array} coords GeoJSON coordinate array [[lng, lat], ...]
     * @param {Object} feature GeoJSON feature
     * @returns {Array} GeoJSON coordinate array [[lng, lat], ...]
     */
    offsetLineForSide(coords, feature) {
        const side = feature.properties.cnnrightleft; // 'L' or 'R'
        const offsetMeters = 3; // 3 meters offset from centerline

        // If no side info or only 1 point, return as-is
        if (!side || coords.length < 2) {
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
     * Get style for a feature
     * @param {string} layerName Name of the layer
     * @param {Object} feature GeoJSON feature
     * @returns {Object} Leaflet style options
     */
    getFeatureStyle(layerName, feature) {
        const props = feature.properties;

        switch (layerName) {
            case 'parkingRegulations': {
                // Use RPP zone color if available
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
                // Thicker strokes at higher zoom for easier clicking
                const zoom = this.map.getZoom();
                const weight = zoom >= 18 ? 6 : zoom >= 16 ? 5 : zoom >= 14 ? 4 : 3;
                return {
                    color: this.getStreetSweepingColor(props),
                    weight: weight,
                    opacity: 0.85
                };
            }

            case 'blueZones': {
                const zoom = this.map.getZoom();
                const weight = zoom >= 18 ? 5 : zoom >= 16 ? 4 : zoom >= 14 ? 3 : 2;
                return {
                    color: '#0066cc',
                    weight: weight,
                    opacity: 0.85,
                    fillColor: '#0066cc',
                    fillOpacity: 0.3
                };
            }

            default:
                return {
                    color: '#666',
                    weight: 2,
                    opacity: 0.6
                };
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
     * @param {Object} props Feature properties
     * @returns {string} Color hex code
     */
    getStreetSweepingColor(props) {
        const dayColors = {
            'Mon': '#e6194B',      // Red
            'Tue': '#f58231',      // Orange
            'Wed': '#ffe119',      // Yellow
            'Thu': '#3cb44b',      // Green
            'Fri': '#4363d8',      // Blue
            'Sat': '#911eb4',      // Purple
            'Sun': '#f032e6',      // Magenta
            'Hol': '#888888'       // Gray for Holiday
        };

        // SF data uses abbreviated day names: Mon, Tues, Wed, Thu, Fri, Sat, Sun, Holiday
        const weekday = props.weekday;
        if (weekday) {
            const day = weekday.substring(0, 3);
            return dayColors[day] || '#888888';
        }

        return '#888888';  // Gray for missing data
    }

    /**
     * Get color for RPP zone
     * @param {Object} props Feature properties
     * @returns {string} Color hex code
     */
    getRPPZoneColor(props) {
        // Get zone from aggregated data (zone) or raw data (RPPAREA1)
        const zone = (props.zone || props.RPPAREA1)?.trim();
        return this.getZoneColorByName(zone);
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
     * @param {string} layerName Name of the layer
     * @param {Object} feature GeoJSON feature
     * @param {L.Layer} layer Leaflet layer
     */
    addFeatureInteractions(layerName, feature, layer) {
        if (layerName === 'parkingRegulations') {
            // Zones: Use click/tap for popup (works on mobile and desktop)
            layer.on('click', (e) => {
                console.log('Zone click event fired', feature.properties.zone || feature.properties.RPPAREA1);

                // Don't show popup for filtered-out zones
                if (layer._isFiltered) {
                    console.log('Zone is filtered, skipping popup');
                    return;
                }

                // Get zone color for border styling
                const zoneName = feature.properties.zone || feature.properties.RPPAREA1?.trim();
                const zoneColor = this.getZoneColorByName(zoneName);

                // Create popup content with zone color
                const content = this.createZoneHoverPopup(feature.properties, zoneColor);
                console.log('Opening zone popup at', e.latlng);

                const popup = L.popup({
                    className: 'zone-popup',
                    closeButton: true
                })
                    .setLatLng(e.latlng)
                    .setContent(content);

                // Use setTimeout to avoid potential timing issues with touch events
                setTimeout(() => popup.openOn(this.map), 0);
            });

            // Simple hover highlight (desktop only, not critical for mobile)
            layer.on('mouseover', () => {
                if (!layer._isFiltered) {
                    layer.setStyle({
                        weight: 4,
                        opacity: 1,
                        fillOpacity: 0.4
                    });
                }
            });

            layer.on('mouseout', () => {
                // Restore appropriate style based on filter state
                const baseStyle = this.getFeatureStyle(layerName, feature);
                if (layer._isFiltered) {
                    layer.setStyle({ ...baseStyle, opacity: 0, fillOpacity: 0 });
                } else {
                    layer.setStyle(baseStyle);
                }
            });
        } else {
            // Other layers: Use click popup with smart placement
            layer.on('click', (e) => {
                console.log('Street click event fired', layerName, feature.properties.street_name || feature.properties.streetname);

                // Get feature color for the color bar
                const featureColor = this.getFeatureStyle(layerName, feature).color;

                // Calculate smart popup placement based on viewport position
                const point = this.map.latLngToContainerPoint(e.latlng);
                const mapSize = this.map.getSize();

                // Calculate available space in each direction
                const spaceTop = point.y;
                const spaceBottom = mapSize.y - point.y;
                const spaceLeft = point.x;
                const spaceRight = mapSize.x - point.x;

                // Determine best placement direction
                let className = 'street-popup';
                let offset = [0, 0];

                // Find direction with most space
                const maxSpace = Math.max(spaceTop, spaceBottom, spaceLeft, spaceRight);
                if (maxSpace === spaceBottom && spaceBottom > 80) {
                    className += ' popup-below';
                    offset = [0, 10];
                } else if (maxSpace === spaceLeft && spaceLeft > 150) {
                    className += ' popup-left';
                    offset = [-10, 0];
                } else if (maxSpace === spaceRight && spaceRight > 150) {
                    className += ' popup-right';
                    offset = [10, 0];
                } else {
                    // Default: above
                    offset = [0, -10];
                }

                const content = this.createCompactStreetPopup(layerName, feature.properties, featureColor);
                console.log('Opening street popup at', e.latlng);

                const popup = L.popup({
                    className: className,
                    closeButton: true,
                    offset: offset,
                    autoPan: true,
                    autoPanPadding: [20, 20]
                })
                    .setLatLng(e.latlng)
                    .setContent(content);

                // Use setTimeout to avoid potential timing issues with touch events
                setTimeout(() => popup.openOn(this.map), 0);
            });

            // Add hover effect
            layer.on('mouseover', () => {
                // Don't highlight filtered-out features
                if (!layer._isFiltered) {
                    layer.setStyle({
                        weight: 4,
                        opacity: 1,
                        fillOpacity: 0.4
                    });
                }
            });

            layer.on('mouseout', () => {
                // Restore appropriate style based on filter state
                const baseStyle = this.getFeatureStyle(layerName, feature);
                if (layer._isFiltered) {
                    layer.setStyle({ ...baseStyle, opacity: 0, fillOpacity: 0 });
                } else {
                    layer.setStyle(baseStyle);
                }
            });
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
     * @param {Object} props Feature properties
     * @returns {string} HTML content
     */
    createRegulationsPopup(props) {
        // Use zone field (aggregated) or build from RPPAREA fields (raw data)
        const zoneName = props.zone || props.RPPAREA1?.trim();

        return `
            <div class="popup-content">
                <h3>Residential Parking Permit Zone ${zoneName || ''}</h3>
                ${props.segmentCount ? `<p><strong>Street Segments:</strong> ${props.segmentCount}</p>` : ''}
                ${props.REGULATION ? `<p><strong>Regulation:</strong> ${props.REGULATION}</p>` : ''}
                ${props.HRLIMIT ? `<p><strong>Time Limit:</strong> ${props.HRLIMIT} hour${props.HRLIMIT > 1 ? 's' : ''}</p>` : ''}
                ${props.FROM_TIME && props.TO_TIME ? `<p><strong>Hours:</strong> ${props.FROM_TIME} - ${props.TO_TIME}</p>` : ''}
                ${props.DAYS ? `<p><strong>Days:</strong> ${props.DAYS}</p>` : ''}
                ${props.EXCEPTIONS ? `<p class="text-small"><em>${props.EXCEPTIONS}</em></p>` : ''}
            </div>
        `;
    }

    /**
     * Create compact hover popup for zones
     * @param {Object} props Feature properties
     * @param {string} zoneColor Color for the zone border
     * @returns {string} HTML content
     */
    createZoneHoverPopup(props, zoneColor) {
        const zoneName = props.zone || props.RPPAREA1?.trim();
        const timeLimit = props.HRLIMIT ? `${props.HRLIMIT}hr limit` : '';
        const hours = props.FROM_TIME && props.TO_TIME ? `${props.FROM_TIME}–${props.TO_TIME}` : '';
        const days = props.DAYS || '';

        // Combine time info on one line
        const timeInfo = [timeLimit, hours, days].filter(Boolean).join(' · ');

        return `
            <div class="zone-hover-popup" style="border-color: ${zoneColor}">
                <strong>RPP Zone ${zoneName || '?'}</strong>
                ${timeInfo ? `<div class="zone-time-info">${timeInfo}</div>` : ''}
            </div>
        `;
    }

    /**
     * Create popup for street sweeping
     * @param {Object} props Feature properties
     * @returns {string} HTML content
     */
    createSweepingPopup(props) {
        return `
            <div class="popup-content">
                <h3>Street Cleaning</h3>
                ${props.street_name || props.streetname ? `<p><strong>Street:</strong> ${props.street_name || props.streetname}</p>` : ''}
                ${props.weekday ? `<p><strong>Day:</strong> ${props.weekday}</p>` : ''}
                ${props.fromhour || props.tohour ? `<p><strong>Time:</strong> ${props.fromhour || ''} - ${props.tohour || ''}</p>` : ''}
            </div>
        `;
    }

    /**
     * Create popup for blue zone (accessible parking)
     * @param {Object} props Feature properties
     * @returns {string} HTML content
     */
    createBlueZonePopup(props) {
        return `
            <div class="popup-content">
                <h3>Accessible Parking (Blue Zone)</h3>
                ${props.ADDRESS ? `<p><strong>Address:</strong> ${props.ADDRESS}</p>` : ''}
                ${props.SITEDETAIL ? `<p><strong>Location:</strong> ${props.SITEDETAIL}</p>` : ''}
                ${props.LEGEND ? `<p><strong>Sign:</strong> ${props.LEGEND}</p>` : ''}
                ${props.SPACELENGTH ? `<p><strong>Space Length:</strong> ${props.SPACELENGTH} ft</p>` : ''}
                ${props.STATUS_CODE ? `<p><strong>Status:</strong> ${props.STATUS_CODE}</p>` : ''}
            </div>
        `;
    }

    /**
     * Create compact popup for street features (sweeping, blue zones)
     * Single-line dense format with color bar, matching zone popup style
     * @param {string} layerName Name of the layer
     * @param {Object} props Feature properties
     * @param {string} color Feature color for the left border
     * @returns {string} HTML content
     */
    createCompactStreetPopup(layerName, props, color) {
        if (layerName === 'streetSweeping') {
            const streetName = props.street_name || props.streetname || 'Street Cleaning';
            const day = props.weekday || '';
            const fromHour = props.fromhour || '';
            const toHour = props.tohour || '';
            const timeRange = fromHour && toHour ? `${fromHour}–${toHour}` : '';
            const side = props.cnnrightleft === 'L' ? 'Left' : props.cnnrightleft === 'R' ? 'Right' : '';

            // Combine info on one line: "Street Name · Day · Time · Side"
            const info = [day, timeRange, side].filter(Boolean).join(' · ');

            return `
                <div class="street-hover-popup" style="border-color: ${color}">
                    <strong>${streetName}</strong>
                    ${info ? `<div class="street-time-info">${info}</div>` : ''}
                </div>
            `;
        } else if (layerName === 'blueZones') {
            const address = props.ADDRESS || 'Blue Zone';
            const detail = props.SITEDETAIL || '';
            const length = props.SPACELENGTH ? `${props.SPACELENGTH}ft` : '';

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
     * @param {Object} props Feature properties
     * @returns {string} HTML content
     */
    createMeterPopup(props) {
        return `
            <div class="popup-content">
                <h3>Parking Meter</h3>
                ${props.street_name ? `<p><strong>Street:</strong> ${props.street_name}</p>` : ''}
                ${props.cap_color ? `<p><strong>Cap Color:</strong> ${props.cap_color}</p>` : ''}
                ${props.meter_type ? `<p><strong>Type:</strong> ${props.meter_type}</p>` : ''}
                ${props.post_id ? `<p><strong>Post ID:</strong> ${props.post_id}</p>` : ''}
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
                if (value.length > 0) {
                    // For weekday matching, check if day name starts with any of the filter values
                    // Note: SF data uses abbreviated day names (Mon, Tues, Wed, etc.)
                    if (key === 'weekday') {
                        if (!propValue) {
                            // No weekday data - filter out
                            return false;
                        }
                        const matches = value.some(day =>
                            propValue.toLowerCase().startsWith(day.toLowerCase().substring(0, 3))
                        );
                        if (!matches) return false;
                    } else if (!value.includes(propValue)) {
                        return false;
                    }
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
