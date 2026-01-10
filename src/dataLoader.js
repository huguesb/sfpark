/**
 * Data loader with dual caching (memory + localStorage)
 * Fetches pre-processed parking data from the proxy server.
 *
 * The proxy serves a single JSON file with all layers pre-processed:
 * - Times pre-parsed to integers (no regex needed)
 * - Coordinates reduced to 6 decimal places
 * - RPP zones aggregated to convex hull polygons
 *
 * See docs/DATA_FORMAT.md for the full specification.
 */

export class DataLoader {
    constructor() {
        this.memoryCache = new Map();
        this.CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours
        this.STORAGE_PREFIX = 'sfpark_';
        this.CACHE_VERSION = 'v10'; // Increment to invalidate old cache (v10 = pre-processed format)
        this.MAX_RETRIES = 3;
        this.RETRY_DELAY = 1000; // 1 second, will use exponential backoff

        // Pre-processed data endpoint (served by nginx with ETag caching)
        // Browser automatically handles 304 Not Modified responses
        // Slim format: smaller, faster parsing
        this.PROXY_URL = 'https://app.betakappaphi.com/sfpark/data.json';

        // Cached pre-processed data (all layers in one object)
        this.preprocessedData = null;

        // Clear old version caches on init
        this.clearOldVersionCaches();
    }

    /**
     * Fetch data with caching and fallback
     * @param {string} key Cache key
     * @param {string} url API endpoint URL
     * @returns {Promise<Object>} Fetched or cached data
     */
    async fetchWithCache(key, url) {
        // Skip localStorage for large datasets (parkingRegulations is ~6MB)
        const skipLocalStorage = key === 'parkingRegulations';

        // 1. Check memory cache
        const memoryData = this.getFromMemoryCache(key);
        if (memoryData && !this.isExpired(memoryData.timestamp)) {
            console.log(`Using memory cache for ${key}`);
            return memoryData.data;
        }

        // 2. Check localStorage cache (skip for large datasets)
        let storageData = null;
        if (!skipLocalStorage) {
            storageData = this.loadFromStorage(key);
            if (storageData && !this.isExpired(storageData.timestamp)) {
                console.log(`Using localStorage cache for ${key}`);
                // Also store in memory for faster access
                this.saveToMemoryCache(key, storageData.data, storageData.timestamp);
                return storageData.data;
            }
        }

        // 3. Fetch from network
        try {
            console.log(`Fetching ${key} from network...`);
            const data = await this.fetchWithRetry(url);

            // 4. Store in both caches (or memory only for large datasets)
            const timestamp = Date.now();
            this.saveToMemoryCache(key, data, timestamp);

            if (!skipLocalStorage) {
                this.saveToStorage(key, data, timestamp);
            } else {
                console.log(`Skipping localStorage for ${key} (too large, memory only)`);
            }

            return data;

        } catch (error) {
            console.error(`Failed to fetch ${key}:`, error);

            // 5. Try to use stale cache as fallback
            if (storageData) {
                console.warn(`Using stale localStorage cache for ${key}`);
                this.showStaleDataWarning();
                return { ...storageData.data, isStale: true };
            }

            throw new Error(`Failed to load ${key} data: ${error.message}`);
        }
    }

    /**
     * Fetch with retry logic and exponential backoff
     * @param {string} url URL to fetch
     * @returns {Promise<Object>} Fetched data
     */
    async fetchWithRetry(url) {
        let lastError;

        for (let attempt = 0; attempt < this.MAX_RETRIES; attempt++) {
            try {
                const response = await this.fetchWithTimeout(url, 15000);

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                }

                const data = await response.json();
                return data;

            } catch (error) {
                lastError = error;
                console.warn(`Fetch attempt ${attempt + 1} failed:`, error.message);

                // Wait before retrying (exponential backoff)
                if (attempt < this.MAX_RETRIES - 1) {
                    const delay = this.RETRY_DELAY * Math.pow(2, attempt);
                    console.log(`Retrying in ${delay}ms...`);
                    await this.sleep(delay);
                }
            }
        }

        throw lastError;
    }

    /**
     * Fetch with timeout
     * @param {string} url URL to fetch
     * @param {number} timeout Timeout in milliseconds
     * @returns {Promise<Response>} Fetch response
     */
    async fetchWithTimeout(url, timeout) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        try {
            return await fetch(url, { signal: controller.signal });
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Get data from memory cache
     * @param {string} key Cache key
     * @returns {Object|null} Cached data or null
     */
    getFromMemoryCache(key) {
        return this.memoryCache.get(key) || null;
    }

    /**
     * Save data to memory cache
     * @param {string} key Cache key
     * @param {Object} data Data to cache
     * @param {number} timestamp Timestamp
     */
    saveToMemoryCache(key, data, timestamp) {
        this.memoryCache.set(key, { data, timestamp });
    }

    /**
     * Get versioned cache key
     * @param {string} key Base cache key
     * @returns {string} Versioned cache key
     */
    getVersionedKey(key) {
        return `${this.STORAGE_PREFIX}${this.CACHE_VERSION}_${key}`;
    }

    /**
     * Load data from localStorage
     * @param {string} key Cache key
     * @returns {Object|null} Cached data or null
     */
    loadFromStorage(key) {
        try {
            const item = localStorage.getItem(this.getVersionedKey(key));
            if (!item) return null;

            return JSON.parse(item);
        } catch (error) {
            console.error(`Failed to load from localStorage: ${error.message}`);
            return null;
        }
    }

    /**
     * Compress GeoJSON data by removing unnecessary fields and reducing coordinate precision
     * @param {string} layerName Name of the layer
     * @param {Object} data GeoJSON data
     * @returns {Object} Compressed GeoJSON data
     */
    compressGeoJSON(layerName, data) {
        if (!data || !data.features) return data;

        // Define essential fields for each layer
        const essentialFields = {
            streetSweeping: ['weekday', 'street_name', 'streetname', 'fromhour', 'tohour', 'cnnrightleft'],
            parkingRegulations: ['RPPAREA1', 'RPPAREA2', 'RPPAREA3', 'REGULATION', 'DAYS', 'HOURS', 'HRLIMIT', 'FROM_TIME', 'TO_TIME', 'EXCEPTIONS'],
            blueZones: ['ADDRESS', 'SITEDETAIL', 'LEGEND', 'SPACELENGTH', 'STATUS_CODE'],
            parkingMeters: ['street_name', 'rates', 'active_meter_flag', 'meter_type']
        };

        const fields = essentialFields[layerName];
        if (!fields) return data; // No compression for unknown layers

        const compressed = {
            type: data.type,
            features: data.features.map(feature => {
                // Strip properties to only essential fields
                const newProps = {};
                fields.forEach(field => {
                    if (feature.properties && feature.properties[field] !== undefined) {
                        newProps[field] = feature.properties[field];
                    }
                });

                // Reduce coordinate precision to save space (6 decimals ~= 0.1m precision)
                let geometry = feature.geometry;
                if (geometry && geometry.coordinates) {
                    geometry = this.reduceCoordinatePrecision(geometry);
                }

                return {
                    type: feature.type,
                    geometry: geometry,
                    properties: newProps
                };
            })
        };

        const originalSize = JSON.stringify(data).length;
        const compressedSize = JSON.stringify(compressed).length;
        const reduction = ((1 - compressedSize / originalSize) * 100).toFixed(1);
        console.log(`Compressed ${layerName}: ${(originalSize/1024).toFixed(0)}KB → ${(compressedSize/1024).toFixed(0)}KB (${reduction}% reduction)`);

        return compressed;
    }

    /**
     * Reduce coordinate precision to save space
     * @param {Object} geometry GeoJSON geometry
     * @returns {Object} Geometry with reduced precision
     */
    reduceCoordinatePrecision(geometry) {
        const round = (num) => Math.round(num * 1000000) / 1000000; // 6 decimal places

        if (geometry.type === 'Point') {
            return {
                type: geometry.type,
                coordinates: [round(geometry.coordinates[0]), round(geometry.coordinates[1])]
            };
        } else if (geometry.type === 'LineString') {
            return {
                type: geometry.type,
                coordinates: geometry.coordinates.map(coord => [round(coord[0]), round(coord[1])])
            };
        } else if (geometry.type === 'Polygon') {
            return {
                type: geometry.type,
                coordinates: geometry.coordinates.map(ring =>
                    ring.map(coord => [round(coord[0]), round(coord[1])])
                )
            };
        }

        return geometry;
    }

    /**
     * Save data to localStorage
     * @param {string} key Cache key
     * @param {Object} data Data to cache
     * @param {number} timestamp Timestamp
     */
    saveToStorage(key, data, timestamp) {
        try {
            // Compress data before storing
            const compressedData = this.compressGeoJSON(key, data);
            const item = JSON.stringify({ data: compressedData, timestamp });
            localStorage.setItem(this.getVersionedKey(key), item);
        } catch (error) {
            if (error.name === 'QuotaExceededError') {
                console.warn('localStorage quota exceeded, using memory cache only');
                // Don't retry - just keep data in memory cache
                // This gracefully degrades to memory-only cache
            } else {
                console.error('Failed to save to localStorage:', error);
            }
        }
    }

    /**
     * Check if cached data is expired
     * @param {number} timestamp Cache timestamp
     * @returns {boolean} True if expired
     */
    isExpired(timestamp) {
        return Date.now() - timestamp > this.CACHE_DURATION;
    }

    /**
     * Clear old version caches from localStorage
     */
    clearOldVersionCaches() {
        const currentVersionPrefix = `${this.STORAGE_PREFIX}${this.CACHE_VERSION}_`;
        const keysToRemove = [];

        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            // Remove old sfpark_ keys that don't match current version
            if (key && key.startsWith(this.STORAGE_PREFIX) && !key.startsWith(currentVersionPrefix)) {
                keysToRemove.push(key);
            }
        }

        if (keysToRemove.length > 0) {
            console.log(`Clearing ${keysToRemove.length} old cache entries...`);
            keysToRemove.forEach(key => localStorage.removeItem(key));
        }
    }

    /**
     * Clear oldest cache entry from localStorage
     */
    clearOldestCache() {
        let oldestKey = null;
        let oldestTime = Infinity;

        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(this.STORAGE_PREFIX)) {
                try {
                    const item = JSON.parse(localStorage.getItem(key));
                    if (item.timestamp < oldestTime) {
                        oldestTime = item.timestamp;
                        oldestKey = key;
                    }
                } catch (error) {
                    // Invalid item, remove it
                    localStorage.removeItem(key);
                }
            }
        }

        if (oldestKey) {
            console.log(`Removing oldest cache entry: ${oldestKey}`);
            localStorage.removeItem(oldestKey);
        }
    }

    /**
     * Clear all cached data
     */
    clearAllCache() {
        // Clear memory cache
        this.memoryCache.clear();

        // Clear localStorage cache
        const keysToRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(this.STORAGE_PREFIX)) {
                keysToRemove.push(key);
            }
        }

        keysToRemove.forEach(key => localStorage.removeItem(key));
        console.log(`Cleared ${keysToRemove.length} cache entries`);
    }

    /**
     * Show stale data warning in UI
     */
    showStaleDataWarning() {
        const warning = document.getElementById('stale-data-warning');
        if (warning) {
            warning.classList.remove('hidden');
        }
    }

    /**
     * Hide stale data warning in UI
     */
    hideStaleDataWarning() {
        const warning = document.getElementById('stale-data-warning');
        if (warning) {
            warning.classList.add('hidden');
        }
    }

    /**
     * Sleep for specified milliseconds
     * @param {number} ms Milliseconds to sleep
     * @returns {Promise<void>}
     */
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Fetch all pre-processed data from the proxy server
     * Uses promise deduplication to prevent parallel fetches
     * @returns {Promise<Object>} Pre-processed data with all layers
     */
    async fetchPreprocessedData() {
        // If already cached, return immediately
        if (this.preprocessedData) {
            return this.preprocessedData;
        }

        // If fetch is in progress, wait for it (prevents duplicate requests)
        if (this._fetchInProgress) {
            return this._fetchInProgress;
        }

        // Start fetch and store promise for concurrent callers
        this._fetchInProgress = this._doFetchPreprocessedData();

        try {
            const data = await this._fetchInProgress;
            this.preprocessedData = data;
            return data;
        } finally {
            this._fetchInProgress = null;
        }
    }

    /**
     * Internal: Actually perform the fetch
     */
    async _doFetchPreprocessedData() {
        console.log('Fetching pre-processed data from proxy...');
        const startTime = performance.now();

        // Browser automatically handles ETag caching:
        // - First request: 200 OK with data
        // - Subsequent requests: sends If-None-Match header
        // - If unchanged: 304 Not Modified (browser uses cached copy)
        // - If changed: 200 OK with new data
        const response = await this.fetchWithTimeout(this.PROXY_URL, 15000);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();

        const elapsed = (performance.now() - startTime).toFixed(0);
        console.log(`✓ Pre-processed data loaded in ${elapsed}ms (version: ${data.v || data.version})`);

        return data;
    }

    /**
     * Get a specific layer from pre-processed data
     * Handles both slim format (v=1, l.sw) and GeoJSON format (version=1, layers.streetSweeping)
     * @param {string} layerName Layer name (streetSweeping, parkingMeters, rppZones, blueZones)
     * @returns {Promise<Object>} GeoJSON-compatible data for the layer
     */
    async getLayer(layerName) {
        const data = await this.fetchPreprocessedData();

        // Map layer names to slim format keys
        const slimKeys = {
            streetSweeping: 'sw',
            parkingMeters: 'pm',
            rppZones: 'rpp',
            blueZones: 'bz'
        };

        // Check for slim format (has 'l' instead of 'layers')
        const layers = data.l || data.layers;
        if (!layers) return null;

        // Get layer data (try slim key first, then full name)
        const slimKey = slimKeys[layerName];
        let layerData = layers[slimKey] || layers[layerName];
        if (!layerData) return null;

        // Handle street sweeping day-bucketed format
        // New format: { "0": [...], "1": [...], ..., "6": [...], "n": [...] }
        // where keys are day indices and "n" is for features with no day
        if (layerName === 'streetSweeping' && !Array.isArray(layerData) && typeof layerData === 'object') {
            return this.convertDayBucketedToGeoJSON(layerData);
        }

        // If slim format (array of features), convert to GeoJSON-like structure
        if (Array.isArray(layerData)) {
            return this.convertSlimToGeoJSON(layerName, layerData);
        }

        return layerData;
    }

    /**
     * Convert day-bucketed street sweeping format to GeoJSON
     * Stores the day buckets for efficient color calculation
     * @param {Object} bucketedData Object with day keys ("0"-"6", "n")
     * @returns {Object} GeoJSON-like FeatureCollection with _dayBuckets metadata
     */
    convertDayBucketedToGeoJSON(bucketedData) {
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const allFeatures = [];
        const dayBuckets = {}; // Store feature index ranges per day

        // Process each day bucket
        for (const [dayKey, features] of Object.entries(bucketedData)) {
            if (!features || !Array.isArray(features)) continue;

            const startIndex = allFeatures.length;

            for (const f of features) {
                const props = {};

                // Keep pre-parsed integers for fast color calculation
                if (f.d !== undefined) props.dayIndex = f.d;
                if (f.s !== undefined) props.startMin = f.s;
                if (f.e !== undefined) props.endMin = f.e;
                if (f.n) props.streetName = f.n;
                if (f.sd) props.side = f.sd;

                // Derive human-readable values for popups
                if (f.d !== undefined) props.weekday = dayNames[f.d];
                if (f.s !== undefined) props.fromhour = this.formatHour(f.s);
                if (f.e !== undefined) props.tohour = this.formatHour(f.e);

                allFeatures.push({
                    type: 'Feature',
                    geometry: { type: 'LineString', coordinates: f.c },
                    properties: props
                });
            }

            const endIndex = allFeatures.length;
            if (endIndex > startIndex) {
                dayBuckets[dayKey] = { start: startIndex, end: endIndex };
            }
        }

        console.log(`  Day buckets: ${Object.keys(dayBuckets).filter(k => k !== 'n').map(k => `${dayNames[k] || 'No day'}: ${dayBuckets[k].end - dayBuckets[k].start}`).join(', ')}`);

        return {
            type: 'FeatureCollection',
            features: allFeatures,
            _dayBuckets: dayBuckets // Metadata for smartView to use
        };
    }

    /**
     * Convert slim format features to GeoJSON-compatible format
     * @param {string} layerName Layer name
     * @param {Array} features Slim format features
     * @returns {Object} GeoJSON-like FeatureCollection
     */
    convertSlimToGeoJSON(layerName, features) {
        const geomTypes = { 'L': 'LineString', 'P': 'Point', 'Y': 'Polygon' };
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

        const converted = features.map(f => {
            const geomType = geomTypes[f.g] || f.g;
            const props = {};

            // Map slim keys to full property names based on layer
            if (layerName === 'streetSweeping') {
                // Keep pre-parsed integers for fast color calculation
                if (f.d !== undefined) props.dayIndex = f.d;
                if (f.s !== undefined) props.startMin = f.s;
                if (f.e !== undefined) props.endMin = f.e;
                if (f.n) props.streetName = f.n;
                if (f.sd) props.side = f.sd;
                // Derive human-readable values for popups
                if (f.d !== undefined) props.weekday = dayNames[f.d];
                if (f.s !== undefined) props.fromhour = this.formatHour(f.s);
                if (f.e !== undefined) props.tohour = this.formatHour(f.e);
            } else if (layerName === 'parkingMeters') {
                if (f.n) props.streetName = f.n;
                if (f.r) props.rates = f.r;
                if (f.a !== undefined) props.active = f.a;
                if (f.mt) props.meterType = f.mt;
            } else if (layerName === 'rppZones') {
                if (f.z) props.zone = f.z;
                if (f.hr !== undefined) props.hrLimit = f.hr;
            } else if (layerName === 'blueZones') {
                if (f.ad) props.address = f.ad;
                if (f.lg) props.legend = f.lg;
                if (f.dt) props.siteDetail = f.dt;
                if (f.sl !== undefined) props.spaceLength = f.sl;
            }

            return {
                type: 'Feature',
                geometry: { type: geomType, coordinates: f.c },
                properties: props
            };
        });

        return {
            type: 'FeatureCollection',
            features: converted
        };
    }

    /**
     * Format minutes since midnight to human-readable hour string
     * @param {number} minutes Minutes since midnight
     * @returns {string} Formatted time like "9AM" or "6PM"
     */
    formatHour(minutes) {
        const hour = Math.floor(minutes / 60);
        if (hour === 0) return '12AM';
        if (hour === 12) return '12PM';
        if (hour < 12) return `${hour}AM`;
        return `${hour - 12}PM`;
    }

    /**
     * Fetch parking regulations data (RPP zones)
     * Now uses pre-processed convex hull polygons from the proxy
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchParkingRegulations() {
        const layer = await this.getLayer('rppZones');
        if (layer) {
            console.log(`✓ RPP zones: ${layer.features?.length || 0} zone polygons (pre-aggregated)`);
            return layer;
        }

        // Fallback to direct API if proxy unavailable
        console.warn('Falling back to direct API for parking regulations...');
        const baseUrl = 'https://services.sfmta.com/arcgis/rest/services/Parking/parkingregulations_timelimited/MapServer/0/query';
        const url = `${baseUrl}?where=1=1&outFields=OBJECTID,RPPAREA1,RPPAREA2,RPPAREA3,REGULATION,DAYS,HOURS,HRLIMIT,FROM_TIME,TO_TIME,EXCEPTIONS&f=geojson&resultRecordCount=10000`;
        const rawData = await this.fetchWithCache('parkingRegulations', url);
        return this.aggregateRPPZones(rawData);
    }

    /**
     * Aggregate RPP street segments into zone convex hull polygons
     * @param {Object} data Raw GeoJSON with street segments
     * @returns {Object} GeoJSON with zone polygons
     */
    aggregateRPPZones(data) {
        if (!data || !data.features) return data;

        console.log(`Aggregating ${data.features.length} RPP segments into zones...`);

        // Group features by ALL RPP zones (not just primary)
        // A street can be in multiple zones, so we create overlapping polygons
        const zones = new Map();

        for (const feature of data.features) {
            const props = feature.properties;

            // Collect all zones for this feature
            const featureZones = [];
            for (const field of ['RPPAREA1', 'RPPAREA2', 'RPPAREA3']) {
                const zone = props?.[field]?.trim();
                if (zone && zone !== ' ' && zone !== 'None') {
                    featureZones.push(zone);
                }
            }

            // Add this feature to all its zones
            for (const zone of featureZones) {
                if (!zones.has(zone)) {
                    zones.set(zone, {
                        points: [],
                        props: {
                            RPPAREA1: zone,
                            REGULATION: props.REGULATION,
                            DAYS: props.DAYS,
                            HOURS: props.HOURS,
                            HRLIMIT: props.HRLIMIT,
                            FROM_TIME: props.FROM_TIME,
                            TO_TIME: props.TO_TIME,
                            EXCEPTIONS: props.EXCEPTIONS
                        },
                        segmentCount: 0
                    });
                }

                const zoneData = zones.get(zone);
                zoneData.segmentCount++;

                // Collect all points from this feature
                const coords = feature.geometry.coordinates;
                if (feature.geometry.type === 'LineString') {
                    for (const [lng, lat] of coords) {
                        zoneData.points.push({ lng, lat });
                    }
                }
            }
        }

        // Create convex hull polygon for each zone
        const zoneFeatures = [];
        for (const [zoneName, zoneData] of zones) {
            // Compute convex hull from points
            const hull = this.convexHull(zoneData.points);

            if (hull.length < 3) {
                console.warn(`Zone ${zoneName} has insufficient points for polygon`);
                continue;
            }

            const polygon = {
                type: 'Feature',
                properties: {
                    ...zoneData.props,
                    zone: zoneName,
                    segmentCount: zoneData.segmentCount
                },
                geometry: {
                    type: 'Polygon',
                    coordinates: [hull.map(p => [p.lng, p.lat])]
                }
            };

            zoneFeatures.push(polygon);
        }

        console.log(`✓ Created ${zoneFeatures.length} RPP zone polygons from ${data.features.length} segments (overlapping zones supported)`);

        return {
            type: 'FeatureCollection',
            features: zoneFeatures
        };
    }

    /**
     * Compute convex hull using Graham scan algorithm
     * @param {Array} points Array of {lng, lat} points
     * @returns {Array} Points forming convex hull (clockwise)
     */
    convexHull(points) {
        if (points.length < 3) return points;

        // Find the point with lowest lat (bottom-most), tie-break with lowest lng
        let start = points[0];
        for (const p of points) {
            if (p.lat < start.lat || (p.lat === start.lat && p.lng < start.lng)) {
                start = p;
            }
        }

        // Sort points by polar angle with respect to start point
        const sorted = points.filter(p => p !== start).sort((a, b) => {
            const angleA = Math.atan2(a.lat - start.lat, a.lng - start.lng);
            const angleB = Math.atan2(b.lat - start.lat, b.lng - start.lng);
            if (angleA !== angleB) return angleA - angleB;
            // If same angle, closer point first
            const distA = Math.hypot(a.lng - start.lng, a.lat - start.lat);
            const distB = Math.hypot(b.lng - start.lng, b.lat - start.lat);
            return distA - distB;
        });

        // Graham scan
        const hull = [start];

        for (const point of sorted) {
            // Remove points that make a right turn
            while (hull.length > 1 && this.crossProduct(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) {
                hull.pop();
            }
            hull.push(point);
        }

        // Close the polygon
        hull.push(hull[0]);

        return hull;
    }

    /**
     * Calculate cross product for three points (to determine turn direction)
     * @param {Object} o Origin point
     * @param {Object} a Point A
     * @param {Object} b Point B
     * @returns {number} Cross product (>0 = left turn, <0 = right turn, 0 = collinear)
     */
    crossProduct(o, a, b) {
        return (a.lng - o.lng) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lng - o.lng);
    }

    /**
     * Fetch street sweeping data
     * Now uses pre-processed data with pre-parsed day/time integers
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchStreetSweeping() {
        const layer = await this.getLayer('streetSweeping');
        if (layer) {
            console.log(`✓ Street sweeping: ${layer.features?.length || 0} features (pre-processed)`);
            return layer;
        }

        // Fallback to direct API if proxy unavailable
        console.warn('Falling back to direct API for street sweeping...');
        const url = 'https://data.sfgov.org/resource/yhqp-riqs.geojson?$limit=50000';
        return this.fetchWithCache('streetSweeping', url);
    }

    /**
     * Fetch parking meters data
     * Now uses pre-processed GeoJSON data
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchParkingMeters() {
        const layer = await this.getLayer('parkingMeters');
        if (layer) {
            console.log(`✓ Parking meters: ${layer.features?.length || 0} features (pre-processed)`);
            return layer;
        }

        // Fallback to direct API if proxy unavailable
        console.warn('Falling back to direct API for parking meters...');
        const url = 'https://data.sfgov.org/resource/8vzz-qzz9.json?$limit=50000';
        return this.fetchWithCache('parkingMeters', url);
    }

    /**
     * Fetch blue zones (accessible parking) data
     * Now uses pre-processed data
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchBlueZones() {
        const layer = await this.getLayer('blueZones');
        if (layer) {
            console.log(`✓ Blue zones: ${layer.features?.length || 0} features (pre-processed)`);
            return layer;
        }

        // Fallback to direct API if proxy unavailable
        console.warn('Falling back to direct API for blue zones...');
        const baseUrl = 'https://services.sfmta.com/arcgis/rest/services/Parking/parking/MapServer/1/query';
        const params = new URLSearchParams({
            where: '1=1',
            outFields: '*',
            f: 'geojson',
            resultRecordCount: '5000'
        });
        const url = `${baseUrl}?${params.toString()}`;
        return this.fetchWithCache('blueZones', url);
    }

    /**
     * Prefetch all data layers in the background
     * Call this on page load to have data ready when user enables layers
     * @param {Function} onLayerReady Optional callback when each layer is ready (layerName, hasValidData) => void
     */
    async prefetchAllLayers(onLayerReady = null) {
        console.log('Prefetching data layers in background...');

        // Fire all requests in parallel (non-blocking)
        const layers = [
            { name: 'streetSweeping', fetch: () => this.fetchStreetSweeping() },
            { name: 'parkingRegulations', fetch: () => this.fetchParkingRegulations() },
            { name: 'parkingMeters', fetch: () => this.fetchParkingMeters() },
            { name: 'blueZones', fetch: () => this.fetchBlueZones() }
        ];

        const promises = layers.map(({ name, fetch }) =>
            fetch()
                .then(data => {
                    console.log(`✓ ${name} prefetched`);

                    // Check if data has valid features
                    let hasValidData = true;
                    if (data && data.features) {
                        const validFeatures = data.features.filter(f => f.geometry && f.geometry.type);
                        hasValidData = validFeatures.length > 0;

                        if (!hasValidData) {
                            console.warn(`⚠ ${name} has no valid geographic data (${data.features.length} features, 0 valid)`);
                        }
                    }

                    if (onLayerReady) {
                        onLayerReady(name, hasValidData);
                    }

                    return { name, hasValidData };
                })
                .catch(error => {
                    // Handle individual layer fetch failures gracefully
                    console.error(`✗ ${name} prefetch failed:`, error.message);
                    if (onLayerReady) {
                        onLayerReady(name, false);
                    }
                    return { name, hasValidData: false, error: true };
                })
        );

        // Don't wait for completion - let them load in background
        Promise.all(promises).then(results => {
            const validLayers = results.filter(r => r.hasValidData).length;
            const failedLayers = results.filter(r => r.error).length;
            if (failedLayers > 0) {
                console.warn(`⚠ ${failedLayers} layer(s) failed to load`);
            }
            console.log(`✓ Data prefetch complete (${validLayers}/${results.length} layers ready)`);
        });
    }
}
