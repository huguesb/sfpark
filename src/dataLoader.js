/**
 * Data loader with dual caching (memory + localStorage)
 * Fetches parking data from DataSF APIs with offline fallback support
 */

export class DataLoader {
    constructor() {
        this.memoryCache = new Map();
        this.CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours
        this.STORAGE_PREFIX = 'sfpark_';
        this.CACHE_VERSION = 'v4'; // Increment to invalidate old cache
        this.MAX_RETRIES = 3;
        this.RETRY_DELAY = 1000; // 1 second, will use exponential backoff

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
        // 1. Check memory cache
        const memoryData = this.getFromMemoryCache(key);
        if (memoryData && !this.isExpired(memoryData.timestamp)) {
            console.log(`Using memory cache for ${key}`);
            return memoryData.data;
        }

        // 2. Check localStorage cache
        const storageData = this.loadFromStorage(key);
        if (storageData && !this.isExpired(storageData.timestamp)) {
            console.log(`Using localStorage cache for ${key}`);
            // Also store in memory for faster access
            this.saveToMemoryCache(key, storageData.data, storageData.timestamp);
            return storageData.data;
        }

        // 3. Fetch from network
        try {
            console.log(`Fetching ${key} from network...`);
            const data = await this.fetchWithRetry(url);

            // 4. Store in both caches
            const timestamp = Date.now();
            this.saveToMemoryCache(key, data, timestamp);
            this.saveToStorage(key, data, timestamp);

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
            const item = JSON.stringify({ data, timestamp });
            localStorage.setItem(this.getVersionedKey(key), item);
        } catch (error) {
            if (error.name === 'QuotaExceededError') {
                console.warn('localStorage quota exceeded, clearing old cache...');
                this.clearOldestCache();

                // Retry once after clearing
                try {
                    const item = JSON.stringify({ data, timestamp });
                    localStorage.setItem(this.STORAGE_PREFIX + key, item);
                } catch (retryError) {
                    console.error('Failed to save to localStorage after clearing:', retryError);
                }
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
     * Fetch parking regulations data from SFMTA ArcGIS API
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchParkingRegulations() {
        // SFMTA ArcGIS REST API - time-limited parking with RPP exemptions
        // Filter for records that have RPP zone assignments
        const baseUrl = 'https://services.sfmta.com/arcgis/rest/services/Parking/parkingregulations_timelimited/MapServer/0/query';
        const params = new URLSearchParams({
            where: "(RPPAREA1 IS NOT NULL AND RPPAREA1 != ' ') OR (RPPAREA2 IS NOT NULL AND RPPAREA2 != ' ') OR (RPPAREA3 IS NOT NULL AND RPPAREA3 != ' ')",
            outFields: '*',
            f: 'geojson',
            resultRecordCount: '5000'
        });
        const url = `${baseUrl}?${params.toString()}`;
        return this.fetchWithCache('parkingRegulations', url);
    }

    /**
     * Fetch street sweeping data
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchStreetSweeping() {
        // Total: ~37,878 records - need higher limit!
        const url = 'https://data.sfgov.org/resource/yhqp-riqs.geojson?$limit=50000';
        return this.fetchWithCache('streetSweeping', url);
    }

    /**
     * Fetch parking meters data
     * @returns {Promise<Object>} JSON data (will be converted to GeoJSON)
     */
    async fetchParkingMeters() {
        // Total: ~38,356 records - need higher limit!
        const url = 'https://data.sfgov.org/resource/8vzz-qzz9.json?$limit=50000';
        return this.fetchWithCache('parkingMeters', url);
    }

    /**
     * Fetch blue zones (accessible parking) data from SFMTA ArcGIS API
     * @returns {Promise<Object>} GeoJSON data
     */
    async fetchBlueZones() {
        // SFMTA ArcGIS REST API - accessible parking layer (layer 1)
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
            fetch().then(data => {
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
        );

        // Don't wait for completion - let them load in background
        Promise.all(promises)
            .then(results => {
                const validLayers = results.filter(r => r.hasValidData).length;
                console.log(`✓ All data layers prefetched (${validLayers}/${results.length} have valid data)`);
            })
            .catch(error => console.warn('Some prefetch requests failed:', error));
    }
}
