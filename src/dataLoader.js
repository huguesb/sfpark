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
        this.CACHE_VERSION = 'v11'; // Increment to invalidate old cache (v11 = binary coords)
        this.MAX_RETRIES = 3;
        this.RETRY_DELAY = 1000; // 1 second, will use exponential backoff

        // Expected data format versions (must match server-side)
        // Version 3: merged street segments with schedules array + day index
        this.EXPECTED_DATA_VERSION = 3;
        this.EXPECTED_BASEMAP_VERSION = 2;

        // Pre-processed data endpoint (served by nginx with ETag caching)
        // Browser automatically handles 304 Not Modified responses
        // Host-relative URLs allow main/staging switch
        this.PROXY_URL = '/sfpark/data.json';
        this.BASEMAP_URL = '/sfpark/data-basemap.json';

        // Cached pre-processed data (all layers in one object)
        this.preprocessedData = null;
        this.basemapData = null;

        // Clear old version caches on init
        this.clearOldVersionCaches();
    }

    /**
     * Decode base64-encoded little-endian float64 pairs to Float64Array
     * Input: base64 string encoding [x0,y0,x1,y1,...] as float64 pairs
     * Output: Float64Array with flat [x0,y0,x1,y1,...] layout
     *
     * Using a contiguous typed array instead of nested arrays reduces:
     * - Memory overhead (no per-point array object)
     * - GC pressure (single allocation vs thousands)
     * - Pointer chasing (better cache locality)
     *
     * @param {string} base64 Base64-encoded coords
     * @returns {Float64Array} Flat array of [x,y,x,y,...] coordinates
     */
    decodeCoords(base64) {
        // Decode base64 to binary
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }

        // Create Float64Array view over the buffer
        // Note: We need to copy because the original buffer may not be aligned
        const floats = new Float64Array(bytes.length / 8);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < floats.length; i++) {
            floats[i] = view.getFloat64(i * 8, true); // true = little-endian
        }

        return floats;
    }

    /**
     * Decode base64-encoded single point to [x, y]
     * @param {string} base64 Base64-encoded point
     * @returns {Float64Array} [x, y] as Float64Array(2)
     */
    decodePoint(base64) {
        return this.decodeCoords(base64); // Returns Float64Array([x, y])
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
     * Save data to localStorage
     * @param {string} key Cache key
     * @param {Object} data Data to cache
     * @param {number} timestamp Timestamp
     */
    saveToStorage(key, data, timestamp) {
        try {
            // Data is already optimized from the proxy
            const item = JSON.stringify({ data, timestamp });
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
     * Show version mismatch warning in UI
     * @param {string} dataType 'data' or 'basemap'
     * @param {number} serverVersion Version from server
     * @param {number} expectedVersion Version expected by client
     */
    showVersionMismatchWarning(dataType, serverVersion, expectedVersion) {
        console.error(`Version mismatch for ${dataType}: server v${serverVersion}, expected v${expectedVersion}`);

        // Try to show existing warning element if it exists
        const warning = document.getElementById('version-mismatch-warning');
        if (warning) {
            warning.classList.remove('hidden');
            return;
        }

        // Otherwise create a toast notification
        const toast = document.createElement('div');
        toast.id = 'version-mismatch-warning';
        toast.style.cssText = `
            position: fixed;
            bottom: 20px;
            left: 50%;
            transform: translateX(-50%);
            background: #dc3545;
            color: white;
            padding: 12px 24px;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            z-index: 10000;
            font-family: system-ui, sans-serif;
            font-size: 14px;
            text-align: center;
        `;
        toast.innerHTML = `
            <strong>Update Required</strong><br>
            Data format has changed. Please <a href="javascript:location.reload()" style="color: white; text-decoration: underline;">refresh the page</a>.
        `;
        document.body.appendChild(toast);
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

        // Verify data format version matches expected
        const serverVersion = data.v || data.version;
        if (serverVersion !== this.EXPECTED_DATA_VERSION) {
            const error = new Error(
                `Data format version mismatch: server has v${serverVersion}, client expects v${this.EXPECTED_DATA_VERSION}. ` +
                `Please refresh the page or clear your browser cache.`
            );
            error.isVersionMismatch = true;
            this.showVersionMismatchWarning('data', serverVersion, this.EXPECTED_DATA_VERSION);
            throw error;
        }

        const elapsed = (performance.now() - startTime).toFixed(0);
        console.log(`✓ Pre-processed data loaded in ${elapsed}ms (version: ${serverVersion})`);

        return data;
    }

    /**
     * Get a specific layer from pre-processed data (v3 format)
     * @param {string} layerName Layer name (streetSweeping, parkingMeters, rppZones, blueZones)
     * @returns {Promise<Object>} Decoded layer data
     */
    async getLayer(layerName) {
        const data = await this.fetchPreprocessedData();

        const slimKeys = {
            streetSweeping: 'sw',
            parkingMeters: 'pm',
            rppZones: 'rpp',
            blueZones: 'bz'
        };

        const layers = data.l;
        if (!layers) return null;

        const slimKey = slimKeys[layerName];
        const layerData = layers[slimKey];
        if (!layerData) return null;

        // Street sweeping: merged format with schedules array
        if (layerName === 'streetSweeping') {
            return this.convertMergedStreetSweeping(layerData);
        }

        // Other layers: array of slim features
        if (Array.isArray(layerData)) {
            return this.decodeSlimFeatures(layerName, layerData);
        }

        return layerData;
    }

    /**
     * Convert merged street sweeping format
     *
     * Merged format has:
     * - f: array of features with sc (schedules) array
     * - ix: day index mapping day -> feature indices
     *
     * Output: simple array with decoded coords + properties
     * Simple format - just the data we need
     *
     * @param {Object} mergedData Object with f and ix properties
     * @returns {Object} {features: [...], _dayIndex: {...}}
     */
    convertMergedStreetSweeping(mergedData) {
        const { f: rawFeatures, ix: dayIndex } = mergedData;

        // Simple format: decode coords, keep properties flat
        const features = rawFeatures.map(mf => ({
            coords: this.decodeCoords(mf.c),  // Float64Array
            sc: mf.sc,   // schedules array
            n: mf.n,     // street name
            sd: mf.sd,   // side (L/R)
            z: mf.z,     // RPP zone(s)
            hr: mf.hr    // hour limit
        }));

        // Log stats
        const multiDay = features.filter(f => f.sc.length > 1).length;
        const totalSchedules = features.reduce((sum, f) => sum + f.sc.length, 0);
        console.log(`  Merged street sweeping: ${features.length} segments (${multiDay} multi-day, ${totalSchedules} total schedules)`);

        return {
            features,
            _dayIndex: dayIndex
        };
    }

    /**
     * Decode slim format features
     * Used for: parkingMeters, rppZones, blueZones (NOT streetSweeping)
     *
     * Output format:
     *   Points (P): {x, y, ...props} - world coordinates
     *   Polygons (Y): {rings: [Float64Array], ...props} - world coordinates
     *
     * @param {string} layerName Layer name
     * @param {Array} features Slim format features
     * @returns {Object} {features: [...]}
     */
    decodeSlimFeatures(layerName, features) {
        const converted = features.map(f => {
            const geomType = f.g;

            if (geomType === 'P') {
                // Point: decode to x, y world coords
                const coords = this.decodePoint(f.c);
                return { x: coords[0], y: coords[1], ...f, c: undefined, g: undefined };
            } else if (geomType === 'Y') {
                // Polygon: decode ring coords
                const ring = this.decodeCoords(f.c);
                return { rings: [ring], ...f, c: undefined, g: undefined };
            } else {
                // LineString: decode coords
                const coords = this.decodeCoords(f.c);
                return { coords, ...f, c: undefined, g: undefined };
            }
        });

        return { features: converted };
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
     * @returns {Promise<Object>} {features: [{rings, z, hr, ...}]}
     */
    async fetchParkingRegulations() {
        const layer = await this.getLayer('rppZones');
        if (layer) {
            console.log(`✓ RPP zones: ${layer.features?.length || 0} polygons`);
            return layer;
        }
        throw new Error('Failed to load RPP zones');
    }

    /**
     * Fetch street sweeping data
     * @returns {Promise<Object>} {features: [{coords, sc, n, sd, ...}], _dayIndex}
     */
    async fetchStreetSweeping() {
        const layer = await this.getLayer('streetSweeping');
        if (layer) {
            console.log(`✓ Street sweeping: ${layer.features?.length || 0} segments`);
            return layer;
        }
        throw new Error('Failed to load street sweeping');
    }

    /**
     * Fetch parking meters data
     * @returns {Promise<Object>} {features: [{x, y, n, r, a, mt, ...}]}
     */
    async fetchParkingMeters() {
        const layer = await this.getLayer('parkingMeters');
        if (layer) {
            console.log(`✓ Parking meters: ${layer.features?.length || 0} points`);
            return layer;
        }
        throw new Error('Failed to load parking meters');
    }

    /**
     * Fetch blue zones (accessible parking) data
     * @returns {Promise<Object>} {features: [{x, y, ad, lg, dt, sl, ...}]}
     */
    async fetchBlueZones() {
        const layer = await this.getLayer('blueZones');
        if (layer) {
            console.log(`✓ Blue zones: ${layer.features?.length || 0} points`);
            return layer;
        }
        throw new Error('Failed to load blue zones');
    }

    /**
     * Fetch basemap data (OSM roads, parks, water)
     * @returns {Promise<Object>} Basemap data with roads, parks, water arrays
     */
    async fetchBasemap() {
        // Return cached if available
        if (this.basemapData) {
            return this.basemapData;
        }

        // Check for in-flight request
        if (this._basemapFetchInProgress) {
            return this._basemapFetchInProgress;
        }

        this._basemapFetchInProgress = (async () => {
            console.log('Fetching basemap data...');
            const startTime = performance.now();

            const response = await this.fetchWithTimeout(this.BASEMAP_URL, 30000);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const data = await response.json();

            // Verify basemap format version matches expected
            const serverVersion = data.v;
            if (serverVersion !== this.EXPECTED_BASEMAP_VERSION) {
                const error = new Error(
                    `Basemap format version mismatch: server has v${serverVersion}, client expects v${this.EXPECTED_BASEMAP_VERSION}. ` +
                    `Please refresh the page or clear your browser cache.`
                );
                error.isVersionMismatch = true;
                this.showVersionMismatchWarning('basemap', serverVersion, this.EXPECTED_BASEMAP_VERSION);
                throw error;
            }

            // Decode base64 coords for all basemap features
            const decodeFeatures = (features) => {
                if (!features) return [];
                return features.map(f => ({
                    ...f,
                    c: this.decodeCoords(f.c)
                }));
            };

            const decoded = {
                v: data.v,
                r: decodeFeatures(data.r),
                p: decodeFeatures(data.p),
                w: decodeFeatures(data.w)
            };

            const elapsed = (performance.now() - startTime).toFixed(0);
            console.log(`✓ Basemap loaded: ${decoded.r?.length || 0} roads, ${decoded.p?.length || 0} parks, ${decoded.w?.length || 0} water in ${elapsed}ms`);

            this.basemapData = decoded;
            return decoded;
        })();

        try {
            return await this._basemapFetchInProgress;
        } finally {
            this._basemapFetchInProgress = null;
        }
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
                        // Validate based on feature type:
                        // - Streets: f.coords (Float64Array)
                        // - Points: f.x defined
                        // - Polygons: f.rings
                        const validFeatures = data.features.filter(f =>
                            (f.coords && f.coords.length >= 4) ||
                            (f.x !== undefined && f.y !== undefined) ||
                            (f.rings && f.rings.length > 0)
                        );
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
