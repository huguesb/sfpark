/**
 * Utility functions for the SF Park application
 * Includes formatting, geocoding, and data transformation helpers
 */

/**
 * Format a date/time string
 * @param {Date|string|number} date Date to format
 * @returns {string} Formatted date string
 */
export function formatDate(date) {
    const d = new Date(date);
    return d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
}

/**
 * Format a time string
 * @param {Date|string|number} date Date to format
 * @returns {string} Formatted time string
 */
export function formatTime(date) {
    const d = new Date(date);
    return d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
    });
}

/**
 * Convert parking meters JSON data to GeoJSON format
 * @param {Array} metersData Array of meter objects
 * @returns {Object} GeoJSON FeatureCollection
 */
export function metersToGeoJSON(metersData) {
    const features = metersData
        .filter(meter => meter.latitude && meter.longitude)
        .map(meter => ({
            type: 'Feature',
            geometry: {
                type: 'Point',
                coordinates: [
                    parseFloat(meter.longitude),
                    parseFloat(meter.latitude)
                ]
            },
            properties: { ...meter }
        }));

    return {
        type: 'FeatureCollection',
        features
    };
}

/**
 * Build Nominatim geocoding URL
 * @param {string} query Search query
 * @returns {string} Geocoding URL
 */
export function buildGeocodingURL(query) {
    const params = new URLSearchParams({
        q: `${query}, San Francisco, CA`,
        format: 'json',
        limit: '5',
        bounded: '1',
        viewbox: '-122.52,37.71,-122.35,37.83', // SF bounds
        addressdetails: '1'
    });

    return `https://nominatim.openstreetmap.org/search?${params.toString()}`;
}

/**
 * Debounce a function
 * @param {Function} func Function to debounce
 * @param {number} wait Wait time in milliseconds
 * @returns {Function} Debounced function
 */
export function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

/**
 * Extract unique values from GeoJSON features
 * @param {Object} geojson GeoJSON FeatureCollection
 * @param {string} propertyPath Path to property (e.g., 'zone' or 'properties.zone')
 * @returns {Array} Array of unique values
 */
export function extractUniqueValues(geojson, propertyPath) {
    const values = new Set();

    if (!geojson || !geojson.features) {
        return [];
    }

    geojson.features.forEach(feature => {
        const value = getNestedProperty(feature, propertyPath);
        if (value !== undefined && value !== null) {
            values.add(value);
        }
    });

    return Array.from(values).sort();
}

/**
 * Get nested property from object
 * @param {Object} obj Object to get property from
 * @param {string} path Property path (e.g., 'properties.zone')
 * @returns {*} Property value
 */
function getNestedProperty(obj, path) {
    return path.split('.').reduce((current, key) => current?.[key], obj);
}

/**
 * Check if a point is within SF bounds
 * @param {number} lat Latitude
 * @param {number} lng Longitude
 * @returns {boolean} True if within SF bounds
 */
export function isWithinSFBounds(lat, lng) {
    return lat >= 37.70 && lat <= 37.84 && lng >= -122.53 && lng <= -122.35;
}

/**
 * Calculate distance between two points (haversine formula)
 * @param {number} lat1 Latitude of point 1
 * @param {number} lng1 Longitude of point 1
 * @param {number} lat2 Latitude of point 2
 * @param {number} lng2 Longitude of point 2
 * @returns {number} Distance in meters
 */
export function calculateDistance(lat1, lng1, lat2, lng2) {
    const R = 6371e3; // Earth's radius in meters
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lng2 - lng1) * Math.PI / 180;

    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) *
        Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
}
