/**
 * Data loader for SF Park parking data
 *
 * Loads a single pre-processed JSON file containing all layers:
 * - Times pre-parsed to integers (no regex needed)
 * - Coordinates encoded as base64 int32 (quantized) for efficient transfer
 * - RPP zones aggregated to convex hull polygons
 *
 * See CLAUDE.md for data format details.
 */

import { showErrorToast } from './utils.js';

// Quantization parameters (must match server-side process.go)
// Exported for use in rendering transforms
export const QUANT_ORIGIN_X = 40.0;
export const QUANT_ORIGIN_Y = 98.0;
// 2^24 = 16,777,216 gives ~0.015mm precision at world coordinate scale (0-256 at zoom 0)
// This is far more than needed for map display (~1-2m) but ensures no visible quantization artifacts
// Uses full range of positive int32 (2^31 / 256 ≈ 2^24) for optimal storage efficiency
export const QUANT_SCALE = 1 << 24;

// Network timeout constants
const TIMEOUT_DATA_FETCH = 15000;    // 15s for main data (street sweeping, meters, zones) - typically ~200KB compressed
const TIMEOUT_BASEMAP_FETCH = 30000; // 30s for basemap (OSM roads, parks, water) - larger file, can be slower

export class DataLoader {
    constructor() {
        // Expected data format versions (must match server-side)
        // Version 6: holiday continuation flag in schedules
        this.EXPECTED_DATA_VERSION = 6;
        // Version 5: multiple land polygons from OSM boundary (SF mainland + TI/YBI)
        this.EXPECTED_BASEMAP_VERSION = 5;

        // Pre-processed data endpoint (served by nginx with ETag caching)
        // Browser automatically handles 304 Not Modified responses
        // Brotli-compressed (~20% smaller than gzip), supported by all modern browsers
        this.DATA_URL = '/sfpark/data.json.br';
        this.BASEMAP_URL = '/sfpark/data-basemap.json.br';

        // Retry settings
        this.MAX_RETRIES = 3;
        this.RETRY_DELAY = 1000; // 1 second base delay, will use exponential backoff

        // Cached data (memory only - browser handles HTTP caching via ETag)
        this.preprocessedData = null;
        this.basemapData = null;
        this._decodedLayers = new Map(); // Cache decoded layer data

        // In-flight request promises (prevents duplicate concurrent fetches)
        this._dataFetchInProgress = null;
        this._basemapFetchInProgress = null;

        // Track load errors for UI feedback
        this._dataLoadError = null;
        this._basemapLoadError = null;
    }

    /**
     * Decode base64-encoded little-endian int32 pairs to Int32Array
     *
     * ALL coordinate data (street sweeping, parking meters, blue zones, RPP zones, basemap)
     * uses int32 quantization with origin (40.0, 98.0) and scale 2^24 for:
     * - 50% size reduction vs float64 (8 bytes/point vs 16 bytes/point)
     * - Sub-millimeter precision (far exceeding map display needs)
     *
     * Coordinate systems used in this app:
     * - Lat/Lng: WGS84 geographic coordinates (degrees) - input from APIs
     * - World coords: Web Mercator projection, 0-256 at zoom 0 - standard web maps
     * - Quantized int32: World coords converted to integers for compact storage
     * - Canvas pixels: Final rendering coordinates (viewport-dependent)
     *
     * Input: base64 string encoding [qx0,qy0,qx1,qy1,...] as int32 pairs (quantized world coords)
     * Output: Int32Array with flat [qx,qy,qx,qy,...] quantized coordinates
     *
     * Coordinates stay quantized - dequantization to world coords happens at render time
     * using pre-computed transform constants for efficiency.
     *
     * Using a contiguous typed array instead of nested arrays reduces:
     * - Memory overhead (no per-point array object, 4 bytes vs 8 per value)
     * - GC pressure (single allocation vs thousands)
     * - Pointer chasing (better cache locality)
     *
     * @param {string} base64 Base64-encoded int32 coords (quantized world coordinate system)
     * @returns {Int32Array} Flat array of [qx,qy,qx,qy,...] quantized coordinates
     */
    decodeCoords(base64) {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        // Return Int32Array directly - coords stay quantized
        return new Int32Array(bytes.buffer);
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
     * Fetch with retry logic and exponential backoff
     * @param {string} url URL to fetch
     * @param {number} timeout Request timeout in ms
     * @returns {Promise<Object>} Parsed JSON data
     */
    async fetchWithRetry(url, timeout = 15000) {
        let lastError;

        for (let attempt = 0; attempt < this.MAX_RETRIES; attempt++) {
            try {
                const response = await this.fetchWithTimeout(url, timeout);

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                }

                return await response.json();

            } catch (error) {
                lastError = error;
                const isLastAttempt = attempt >= this.MAX_RETRIES - 1;

                if (error.name === 'AbortError') {
                    console.warn(`Fetch attempt ${attempt + 1} timed out`);
                } else {
                    console.warn(`Fetch attempt ${attempt + 1} failed:`, error.message);
                }

                // Wait before retrying (exponential backoff)
                if (!isLastAttempt) {
                    const delay = this.RETRY_DELAY * Math.pow(2, attempt);
                    console.log(`Retrying in ${delay}ms...`);
                    await this.sleep(delay);
                }
            }
        }

        throw lastError;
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
     * Fetch all pre-processed data from the server.
     * Uses promise deduplication to prevent parallel fetches if called multiple times.
     * @returns {Promise<Object>} Pre-processed data with all layers
     * @throws {Error} On network failure or version mismatch
     */
    async fetchPreprocessedData() {
        // Return cached if available
        if (this.preprocessedData) {
            return this.preprocessedData;
        }

        // If fetch is in progress, wait for it (prevents duplicate requests)
        if (this._dataFetchInProgress) {
            return this._dataFetchInProgress;
        }

        // Start fetch and store promise for concurrent callers
        this._dataFetchInProgress = this._doFetchPreprocessedData();

        try {
            const data = await this._dataFetchInProgress;
            this.preprocessedData = data;
            this._dataLoadError = null;
            return data;
        } catch (error) {
            this._dataLoadError = error;
            throw error;
        } finally {
            this._dataFetchInProgress = null;
        }
    }

    /**
     * Internal: Actually perform the data fetch
     */
    async _doFetchPreprocessedData() {
        __PERF__ && console.time('⏱ data:total');
        __PERF__ && console.time('⏱ data:fetch');

        const response = await this.fetchWithTimeout(this.DATA_URL, TIMEOUT_DATA_FETCH);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        const data = await response.json();

        __PERF__ && console.timeEnd('⏱ data:fetch');

        // Verify data format version matches expected
        const serverVersion = data.v || data.version;
        if (serverVersion !== this.EXPECTED_DATA_VERSION) {
            const error = new Error(
                `Data format version mismatch: server has v${serverVersion}, client expects v${this.EXPECTED_DATA_VERSION}. ` +
                `Please refresh the page.`
            );
            error.isVersionMismatch = true;
            this.showVersionMismatchWarning('data', serverVersion, this.EXPECTED_DATA_VERSION);
            throw error;
        }

        __PERF__ && console.timeEnd('⏱ data:total');
        return data;
    }

    /**
     * Fetch basemap data (OSM roads, parks, water).
     * Includes retry logic and proper error handling.
     * @returns {Promise<Object>} Basemap data with decoded coordinates
     * @throws {Error} On network failure or version mismatch
     */
    async fetchBasemap() {
        // Return cached if available
        if (this.basemapData) {
            return this.basemapData;
        }

        // If fetch is in progress, wait for it
        if (this._basemapFetchInProgress) {
            return this._basemapFetchInProgress;
        }

        this._basemapFetchInProgress = this._doFetchBasemap();

        try {
            const data = await this._basemapFetchInProgress;
            this.basemapData = data;
            this._basemapLoadError = null;
            return data;
        } catch (error) {
            this._basemapLoadError = error;
            throw error;
        } finally {
            this._basemapFetchInProgress = null;
        }
    }

    /**
     * Internal: Actually perform the basemap fetch
     */
    async _doFetchBasemap() {
        __PERF__ && console.time('⏱ basemap:total');
        __PERF__ && console.time('⏱ basemap:fetch');

        const data = await this.fetchWithRetry(this.BASEMAP_URL, TIMEOUT_BASEMAP_FETCH);

        __PERF__ && console.timeEnd('⏱ basemap:fetch');

        // Verify basemap format version
        const serverVersion = data.v;
        if (serverVersion !== this.EXPECTED_BASEMAP_VERSION) {
            const error = new Error(
                `Basemap format version mismatch: server has v${serverVersion}, client expects v${this.EXPECTED_BASEMAP_VERSION}. ` +
                `Please refresh the page.`
            );
            error.isVersionMismatch = true;
            this.showVersionMismatchWarning('basemap', serverVersion, this.EXPECTED_BASEMAP_VERSION);
            throw error;
        }

        __PERF__ && console.time('⏱ basemap:decode');

        // Decode int32 quantized coords for all basemap features
        // Coords stay as Int32Array - transform happens at render time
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
            w: decodeFeatures(data.w),
            // Decode land polygons for fill-invert coastline (array of polygons: SF mainland, TI, YBI)
            land: Array.isArray(data.land)
                ? data.land.map(poly => this.decodeCoords(poly))
                : null
        };

        __PERF__ && console.timeEnd('⏱ basemap:decode');
        __PERF__ && console.timeEnd('⏱ basemap:total');
        console.log(`  Basemap: ${decoded.r?.length || 0} roads, ${decoded.p?.length || 0} parks, ${decoded.w?.length || 0} water, land: ${decoded.land?.length || 0} polygons`);

        return decoded;
    }

    /**
     * Show version mismatch warning in UI
     * @param {string} dataType 'data' or 'basemap'
     * @param {number} serverVersion Version from server
     * @param {number} expectedVersion Version expected by client
     */
    showVersionMismatchWarning(dataType, serverVersion, expectedVersion) {
        console.error(`Version mismatch for ${dataType}: server v${serverVersion}, expected v${expectedVersion}`);
        showErrorToast('Update Required', 'Data format has changed.', { id: 'version-mismatch-warning' });
    }

    /**
     * Show data load error in UI
     * @param {string} message Error message
     */
    showLoadError(message) {
        showErrorToast('Failed to load data', message, { id: 'data-load-error' });
    }

    /**
     * Get a specific layer from pre-processed data
     * @param {string} layerName Layer name (streetSweeping, parkingMeters, rppZones, blueZones)
     * @returns {Promise<Object>} Decoded layer data
     */
    async getLayer(layerName) {
        // Return cached decoded layer if available
        if (this._decodedLayers.has(layerName)) {
            return this._decodedLayers.get(layerName);
        }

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

        let decoded;

        // Street sweeping: merged format with schedules array
        if (layerName === 'streetSweeping') {
            decoded = this.convertMergedStreetSweeping(layerData);
        }
        // Other layers: array of slim features
        else if (Array.isArray(layerData)) {
            decoded = this.decodeSlimFeatures(layerName, layerData);
        }
        else {
            decoded = layerData;
        }

        // Cache decoded result
        this._decodedLayers.set(layerName, decoded);
        return decoded;
    }

    /**
     * Convert merged street sweeping format
     *
     * Merged format has:
     * - f: array of features with sc (schedules) array
     * - ix: day index mapping day -> feature indices
     *
     * @param {Object} mergedData Object with f and ix properties
     * @returns {Object} {features: [...], _dayIndex: {...}}
     */
    convertMergedStreetSweeping(mergedData) {
        __PERF__ && console.time('⏱ streets:decode');

        const { f: rawFeatures, ix: dayIndex } = mergedData;

        // Decode coords, keep properties flat
        const features = rawFeatures.map(mf => ({
            coords: this.decodeCoords(mf.c),  // Int32Array (quantized)
            sc: mf.sc,   // schedules array
            n: mf.n,     // street name
            sd: mf.sd,   // side (L/R)
            z: mf.z,     // RPP zone(s)
            hr: mf.hr    // hour limit
        }));

        __PERF__ && console.timeEnd('⏱ streets:decode');

        // Log stats
        const multiDay = features.filter(f => f.sc.length > 1).length;
        const totalSchedules = features.reduce((sum, f) => sum + f.sc.length, 0);
        console.log(`  Streets: ${features.length} segments (${multiDay} multi-day, ${totalSchedules} schedules)`);

        return {
            features,
            _dayIndex: dayIndex
        };
    }

    /**
     * Decode slim format features
     * Used for: parkingMeters, rppZones, blueZones
     *
     * @param {string} layerName Layer name
     * @param {Array} features Slim format features
     * @returns {Object} {features: [...]}
     */
    decodeSlimFeatures(layerName, features) {
        const converted = features.map(f => {
            const geomType = f.g;

            if (geomType === 'P') {
                // Point: decode to qx, qy quantized coords
                const coords = this.decodeCoords(f.c);
                return { x: coords[0], y: coords[1], ...f, c: undefined, g: undefined };
            } else if (geomType === 'Y') {
                // Polygon: decode ring coords (Int32Array quantized)
                const ring = this.decodeCoords(f.c);
                return { rings: [ring], ...f, c: undefined, g: undefined };
            } else {
                // LineString: decode coords (Int32Array quantized)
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
            console.log(`  RPP zones: ${layer.features?.length || 0} polygons`);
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
            console.log(`  Street sweeping: ${layer.features?.length || 0} segments`);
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
            console.log(`  Parking meters: ${layer.features?.length || 0} points`);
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
            console.log(`  Blue zones: ${layer.features?.length || 0} points`);
            return layer;
        }
        throw new Error('Failed to load blue zones');
    }

    /**
     * Fetch both main data and basemap in parallel.
     * Call this early to maximize parallelism.
     * @returns {Promise<{data: Object, basemap: Object}>}
     */
    async fetchAllParallel() {
        __PERF__ && console.time('⏱ fetch:parallel');

        const [data, basemap] = await Promise.all([
            this.fetchPreprocessedData(),
            this.fetchBasemap()
        ]);

        __PERF__ && console.timeEnd('⏱ fetch:parallel');
        return { data, basemap };
    }

    /**
     * Load all data in background on page load.
     * Reports status via callback for each layer.
     * @param {Function} onLayerReady Callback: (layerName, hasValidData) => void
     */
    async loadAllData(onLayerReady = null) {
        console.log('Loading data...');

        try {
            // First load the main data file (all layers in one request)
            await this.fetchPreprocessedData();
        } catch (error) {
            console.error('Failed to load main data:', error.message);
            this.showLoadError(error.message);

            // Report all layers as failed
            if (onLayerReady) {
                ['streetSweeping', 'parkingRegulations', 'parkingMeters', 'blueZones']
                    .forEach(name => onLayerReady(name, false));
            }
            return;
        }

        // Now decode each layer and report status
        const layers = [
            { name: 'streetSweeping', fetch: () => this.fetchStreetSweeping() },
            { name: 'parkingRegulations', fetch: () => this.fetchParkingRegulations() },
            { name: 'parkingMeters', fetch: () => this.fetchParkingMeters() },
            { name: 'blueZones', fetch: () => this.fetchBlueZones() }
        ];

        for (const { name, fetch } of layers) {
            try {
                const data = await fetch();
                const hasValidData = this.validateLayerData(data);

                if (!hasValidData) {
                    console.warn(`${name} has no valid geographic data`);
                }

                if (onLayerReady) {
                    onLayerReady(name, hasValidData);
                }
            } catch (error) {
                console.error(`Failed to decode ${name}:`, error.message);
                if (onLayerReady) {
                    onLayerReady(name, false);
                }
            }
        }

        console.log('Data loading complete');
    }

    /**
     * Validate that layer data contains usable features
     * @param {Object} data Layer data with features array
     * @returns {boolean} True if data has valid features
     */
    validateLayerData(data) {
        if (!data || !data.features || data.features.length === 0) {
            return false;
        }

        // Check that at least some features have valid geometry
        const validFeatures = data.features.filter(f =>
            (f.coords && f.coords.length >= 4) ||  // LineString (2+ points)
            (f.x !== undefined && f.y !== undefined) ||  // Point
            (f.rings && f.rings.length > 0)  // Polygon
        );

        return validFeatures.length > 0;
    }

    /**
     * Check if data has been loaded successfully
     * @returns {boolean}
     */
    isDataLoaded() {
        return this.preprocessedData !== null;
    }

    /**
     * Check if basemap has been loaded successfully
     * @returns {boolean}
     */
    isBasemapLoaded() {
        return this.basemapData !== null;
    }

    /**
     * Get last data load error, if any
     * @returns {Error|null}
     */
    getDataLoadError() {
        return this._dataLoadError;
    }

    /**
     * Get last basemap load error, if any
     * @returns {Error|null}
     */
    getBasemapLoadError() {
        return this._basemapLoadError;
    }
}
