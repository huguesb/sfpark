/**
 * Map initialization and configuration
 * Sets up Leaflet map with OpenStreetMap tiles and SF Bay Area bounds
 */

// San Francisco Bay Area bounds
export const SF_BOUNDS = L.latLngBounds(
    L.latLng(37.70, -122.53),  // Southwest corner
    L.latLng(37.84, -122.35)   // Northeast corner
);

// Default center (SF City Hall)
export const SF_CENTER = [37.7749, -122.4194];
export const DEFAULT_ZOOM = 13;

/**
 * Initialize and configure the Leaflet map
 * @returns {L.Map} Configured Leaflet map instance
 */
export function initializeMap() {
    // Create canvas renderer with tolerance for easier click/tap targeting
    const canvasRenderer = L.canvas({
        tolerance: 10  // 10px tolerance for hit testing (helps with thin lines and touch)
    });

    const map = L.map('map', {
        center: SF_CENTER,
        zoom: DEFAULT_ZOOM,
        maxBounds: SF_BOUNDS,
        maxBoundsViscosity: 1.0,  // Hard boundary - can't drag outside
        minZoom: 11,              // Prevent zooming out too far
        maxZoom: 18,              // Maximum detail level
        zoomControl: true,        // Show zoom controls
        preferCanvas: true,       // Use Canvas renderer for better performance with many features
        renderer: canvasRenderer  // Canvas renderer with tolerance
    });

    // Add CartoDB Voyager tile layer (very minimal, streets and labels only, no building detail)
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
        bounds: SF_BOUNDS,
        maxZoom: 19,
        subdomains: 'abcd'
    }).addTo(map);

    // Add just the street labels on top
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png', {
        bounds: SF_BOUNDS,
        maxZoom: 19,
        subdomains: 'abcd'
    }).addTo(map);

    // Add scale control
    L.control.scale({
        imperial: true,
        metric: false,
        position: 'bottomleft'
    }).addTo(map);

    return map;
}
