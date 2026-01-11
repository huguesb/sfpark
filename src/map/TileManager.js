/**
 * TileManager - Handles tile fetching and caching for vector tiles (PMTiles)
 *
 * Uses PMTiles format for efficient byte-range fetching of vector tiles.
 * Implements LRU cache to minimize network requests.
 */

const DEFAULT_CACHE_SIZE = 150; // Number of tiles to keep in memory
const TILE_SIZE = 256;

export class TileManager {
    /**
     * @param {string} pmtilesUrl URL to the PMTiles file
     * @param {Object} options Configuration options
     * @param {number} options.cacheSize Max tiles to cache in memory
     */
    constructor(pmtilesUrl, options = {}) {
        this.pmtilesUrl = pmtilesUrl;
        this.cacheSize = options.cacheSize || DEFAULT_CACHE_SIZE;

        // LRU cache: Map preserves insertion order, we use access order
        this._cache = new Map(); // key -> { data, layers }
        this._loading = new Map(); // key -> Promise

        // PMTiles header (fetched on first request)
        this._header = null;
        this._headerPromise = null;

        // Directory entries for tile lookup
        this._rootDir = null;
        this._leafDirs = new Map();

        // Change listeners (called when tiles load)
        this._listeners = [];
    }

    /**
     * Get a tile by coordinates (returns cached data or null if loading)
     * @param {number} z Zoom level
     * @param {number} x Tile X
     * @param {number} y Tile Y
     * @returns {Object|null} Parsed tile data or null if not ready
     */
    getTile(z, x, y) {
        const key = `${z}/${x}/${y}`;

        // Check cache first
        if (this._cache.has(key)) {
            // Move to end (most recently used)
            const data = this._cache.get(key);
            this._cache.delete(key);
            this._cache.set(key, data);
            return data;
        }

        // Start loading if not already
        if (!this._loading.has(key)) {
            this._loadTile(z, x, y);
        }

        return null;
    }

    /**
     * Preload tiles for a viewport
     * @param {Object} visibleTiles From ViewportController.getVisibleTiles()
     */
    preloadTiles(visibleTiles) {
        const { minX, maxX, minY, maxY, z } = visibleTiles;

        for (let x = minX; x <= maxX; x++) {
            for (let y = minY; y <= maxY; y++) {
                this.getTile(z, x, y);
            }
        }
    }

    /**
     * Load a tile from PMTiles
     * @private
     */
    async _loadTile(z, x, y) {
        const key = `${z}/${x}/${y}`;

        const promise = (async () => {
            try {
                // Ensure header is loaded
                await this._ensureHeader();

                // Find tile in directory
                const tileId = this._zxyToTileId(z, x, y);
                const entry = await this._findTileEntry(tileId);

                if (!entry) {
                    // Tile doesn't exist in this tileset
                    return { layers: {} };
                }

                // Fetch tile data
                const response = await fetch(this.pmtilesUrl, {
                    headers: {
                        'Range': `bytes=${entry.offset}-${entry.offset + entry.length - 1}`
                    }
                });

                if (!response.ok) {
                    throw new Error(`Failed to fetch tile: ${response.status}`);
                }

                let data = await response.arrayBuffer();

                // Decompress if needed (PMTiles uses gzip by default)
                if (this._header.tileCompression === 2) { // gzip
                    data = await this._decompress(data);
                }

                // Parse MVT (Mapbox Vector Tile)
                const layers = this._parseMVT(new Uint8Array(data));

                const tileData = { layers };
                this._addToCache(key, tileData);
                this._notifyChange();

                return tileData;
            } catch (err) {
                console.warn(`Failed to load tile ${key}:`, err);
                return { layers: {} };
            } finally {
                this._loading.delete(key);
            }
        })();

        this._loading.set(key, promise);
        return promise;
    }

    /**
     * Ensure PMTiles header is loaded
     * @private
     */
    async _ensureHeader() {
        if (this._header) return;

        if (!this._headerPromise) {
            this._headerPromise = this._loadHeader();
        }

        await this._headerPromise;
    }

    /**
     * Load PMTiles header and root directory
     * @private
     */
    async _loadHeader() {
        // Fetch first 127 bytes for header
        const response = await fetch(this.pmtilesUrl, {
            headers: { 'Range': 'bytes=0-126' }
        });

        const buffer = await response.arrayBuffer();
        const view = new DataView(buffer);

        // Parse header (PMTiles v3 format)
        const magic = view.getUint16(0, true);
        if (magic !== 0x4D50) { // "PM"
            throw new Error('Invalid PMTiles file');
        }

        this._header = {
            version: view.getUint8(2),
            rootDirOffset: Number(view.getBigUint64(3, true)),
            rootDirLength: Number(view.getBigUint64(11, true)),
            jsonMetadataOffset: Number(view.getBigUint64(19, true)),
            jsonMetadataLength: Number(view.getBigUint64(27, true)),
            leafDirOffset: Number(view.getBigUint64(35, true)),
            leafDirLength: Number(view.getBigUint64(43, true)),
            tileDataOffset: Number(view.getBigUint64(51, true)),
            tileDataLength: Number(view.getBigUint64(59, true)),
            numAddressedTiles: Number(view.getBigUint64(67, true)),
            numTileEntries: Number(view.getBigUint64(75, true)),
            numTileContents: Number(view.getBigUint64(83, true)),
            clustered: view.getUint8(91) === 1,
            internalCompression: view.getUint8(92),
            tileCompression: view.getUint8(93),
            tileType: view.getUint8(94),
            minZoom: view.getUint8(95),
            maxZoom: view.getUint8(96),
            minLon: view.getInt32(97, true) / 10000000,
            minLat: view.getInt32(101, true) / 10000000,
            maxLon: view.getInt32(105, true) / 10000000,
            maxLat: view.getInt32(109, true) / 10000000,
            centerZoom: view.getUint8(113),
            centerLon: view.getInt32(114, true) / 10000000,
            centerLat: view.getInt32(118, true) / 10000000
        };

        // Load root directory
        await this._loadRootDirectory();
    }

    /**
     * Load root directory entries
     * @private
     */
    async _loadRootDirectory() {
        const { rootDirOffset, rootDirLength, internalCompression } = this._header;

        const response = await fetch(this.pmtilesUrl, {
            headers: {
                'Range': `bytes=${rootDirOffset}-${rootDirOffset + rootDirLength - 1}`
            }
        });

        let data = await response.arrayBuffer();

        if (internalCompression === 2) { // gzip
            data = await this._decompress(data);
        }

        this._rootDir = this._parseDirectory(new Uint8Array(data));
    }

    /**
     * Find tile entry in directory structure
     * @private
     */
    async _findTileEntry(tileId) {
        // Binary search in root directory
        let entry = this._binarySearch(this._rootDir, tileId);

        if (!entry) return null;

        // If it's a leaf directory reference, load and search it
        if (entry.runLength === 0) {
            const leafKey = `${entry.offset}:${entry.length}`;

            if (!this._leafDirs.has(leafKey)) {
                const response = await fetch(this.pmtilesUrl, {
                    headers: {
                        'Range': `bytes=${this._header.leafDirOffset + entry.offset}-${this._header.leafDirOffset + entry.offset + entry.length - 1}`
                    }
                });

                let data = await response.arrayBuffer();

                if (this._header.internalCompression === 2) {
                    data = await this._decompress(data);
                }

                this._leafDirs.set(leafKey, this._parseDirectory(new Uint8Array(data)));
            }

            entry = this._binarySearch(this._leafDirs.get(leafKey), tileId);
        }

        if (!entry) return null;

        return {
            offset: this._header.tileDataOffset + entry.offset,
            length: entry.length
        };
    }

    /**
     * Binary search for tile in directory
     * @private
     */
    _binarySearch(entries, tileId) {
        let lo = 0;
        let hi = entries.length - 1;

        while (lo <= hi) {
            const mid = (lo + hi) >>> 1;
            const entry = entries[mid];

            if (tileId < entry.tileId) {
                hi = mid - 1;
            } else if (tileId >= entry.tileId + entry.runLength && entry.runLength > 0) {
                lo = mid + 1;
            } else {
                return entry;
            }
        }

        return null;
    }

    /**
     * Parse directory entries from buffer
     * @private
     */
    _parseDirectory(data) {
        const entries = [];
        let pos = 0;

        // Read number of entries (varint)
        const numEntries = this._readVarint(data, { pos: 0 }).value;
        pos = this._readVarint(data, { pos: 0 }).newPos;

        // Read tile IDs (delta-encoded varints)
        let lastTileId = 0;
        const tileIds = [];
        for (let i = 0; i < numEntries; i++) {
            const result = this._readVarint(data, { pos });
            lastTileId += result.value;
            tileIds.push(lastTileId);
            pos = result.newPos;
        }

        // Read run lengths
        const runLengths = [];
        for (let i = 0; i < numEntries; i++) {
            const result = this._readVarint(data, { pos });
            runLengths.push(result.value);
            pos = result.newPos;
        }

        // Read lengths
        const lengths = [];
        for (let i = 0; i < numEntries; i++) {
            const result = this._readVarint(data, { pos });
            lengths.push(result.value);
            pos = result.newPos;
        }

        // Read offsets (delta-encoded)
        let lastOffset = 0;
        for (let i = 0; i < numEntries; i++) {
            const result = this._readVarint(data, { pos });
            const offsetDelta = result.value;

            // Offset can be 0 for run-length > 1 (shared tile data)
            if (offsetDelta === 0 && i > 0) {
                entries.push({
                    tileId: tileIds[i],
                    runLength: runLengths[i],
                    length: lengths[i],
                    offset: lastOffset
                });
            } else {
                lastOffset += offsetDelta;
                entries.push({
                    tileId: tileIds[i],
                    runLength: runLengths[i],
                    length: lengths[i],
                    offset: lastOffset - lengths[i] // Offset points to start
                });
            }
            pos = result.newPos;
        }

        return entries;
    }

    /**
     * Read varint from buffer
     * @private
     */
    _readVarint(data, state) {
        let value = 0;
        let shift = 0;
        let pos = state.pos;

        while (true) {
            const byte = data[pos++];
            value |= (byte & 0x7F) << shift;
            if ((byte & 0x80) === 0) break;
            shift += 7;
        }

        return { value, newPos: pos };
    }

    /**
     * Convert z/x/y to Hilbert tile ID
     * @private
     */
    _zxyToTileId(z, x, y) {
        if (z === 0) return 0;

        // Calculate base for this zoom level
        let acc = 0;
        for (let i = 0; i < z; i++) {
            acc += (1 << i) * (1 << i);
        }

        // Hilbert curve position within zoom level
        const n = 1 << z;
        let rx, ry, s, d = 0;
        let tx = x, ty = y;

        for (s = n / 2; s > 0; s = Math.floor(s / 2)) {
            rx = (tx & s) > 0 ? 1 : 0;
            ry = (ty & s) > 0 ? 1 : 0;
            d += s * s * ((3 * rx) ^ ry);

            // Rotate
            if (ry === 0) {
                if (rx === 1) {
                    tx = s - 1 - tx;
                    ty = s - 1 - ty;
                }
                [tx, ty] = [ty, tx];
            }
        }

        return acc + d;
    }

    /**
     * Decompress gzip data using DecompressionStream
     * @private
     */
    async _decompress(data) {
        const ds = new DecompressionStream('gzip');
        const blob = new Blob([data]);
        const stream = blob.stream().pipeThrough(ds);
        const result = await new Response(stream).arrayBuffer();
        return result;
    }

    /**
     * Parse Mapbox Vector Tile (MVT) protobuf
     * @private
     */
    _parseMVT(data) {
        const layers = {};
        let pos = 0;

        while (pos < data.length) {
            const tag = this._readVarint(data, { pos });
            pos = tag.newPos;

            const fieldNum = tag.value >>> 3;
            const wireType = tag.value & 0x7;

            if (fieldNum === 3 && wireType === 2) { // Layer (length-delimited)
                const lenResult = this._readVarint(data, { pos });
                pos = lenResult.newPos;
                const layerEnd = pos + lenResult.value;

                const layer = this._parseLayer(data.subarray(pos, layerEnd));
                if (layer.name) {
                    layers[layer.name] = layer;
                }

                pos = layerEnd;
            } else {
                // Skip unknown fields
                pos = this._skipField(data, pos, wireType);
            }
        }

        return layers;
    }

    /**
     * Parse a single layer from MVT
     * @private
     */
    _parseLayer(data) {
        const layer = {
            name: '',
            features: [],
            keys: [],
            values: [],
            extent: 4096
        };

        let pos = 0;

        while (pos < data.length) {
            const tag = this._readVarint(data, { pos });
            pos = tag.newPos;

            const fieldNum = tag.value >>> 3;
            const wireType = tag.value & 0x7;

            switch (fieldNum) {
                case 1: // name (string)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        layer.name = new TextDecoder().decode(data.subarray(pos, pos + lenResult.value));
                        pos += lenResult.value;
                    }
                    break;

                case 2: // features (repeated)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        const featureEnd = pos + lenResult.value;

                        const feature = this._parseFeature(data.subarray(pos, featureEnd), layer);
                        if (feature) {
                            layer.features.push(feature);
                        }

                        pos = featureEnd;
                    }
                    break;

                case 3: // keys (repeated string)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        layer.keys.push(new TextDecoder().decode(data.subarray(pos, pos + lenResult.value)));
                        pos += lenResult.value;
                    }
                    break;

                case 4: // values (repeated)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        layer.values.push(this._parseValue(data.subarray(pos, pos + lenResult.value)));
                        pos += lenResult.value;
                    }
                    break;

                case 5: // extent (uint32)
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        layer.extent = result.value;
                        pos = result.newPos;
                    }
                    break;

                default:
                    pos = this._skipField(data, pos, wireType);
            }
        }

        return layer;
    }

    /**
     * Parse a feature from MVT
     * @private
     */
    _parseFeature(data, layer) {
        const feature = {
            id: null,
            type: 0,
            properties: {},
            geometry: []
        };

        let pos = 0;
        let tags = [];
        let geometryData = null;

        while (pos < data.length) {
            const tag = this._readVarint(data, { pos });
            pos = tag.newPos;

            const fieldNum = tag.value >>> 3;
            const wireType = tag.value & 0x7;

            switch (fieldNum) {
                case 1: // id
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        feature.id = result.value;
                        pos = result.newPos;
                    }
                    break;

                case 2: // tags (packed uint32)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        const tagsEnd = pos + lenResult.value;

                        while (pos < tagsEnd) {
                            const result = this._readVarint(data, { pos });
                            tags.push(result.value);
                            pos = result.newPos;
                        }
                    }
                    break;

                case 3: // type
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        feature.type = result.value;
                        pos = result.newPos;
                    }
                    break;

                case 4: // geometry (packed uint32)
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        geometryData = data.subarray(pos, pos + lenResult.value);
                        pos += lenResult.value;
                    }
                    break;

                default:
                    pos = this._skipField(data, pos, wireType);
            }
        }

        // Decode tags to properties
        for (let i = 0; i < tags.length; i += 2) {
            const keyIdx = tags[i];
            const valIdx = tags[i + 1];
            if (keyIdx < layer.keys.length && valIdx < layer.values.length) {
                feature.properties[layer.keys[keyIdx]] = layer.values[valIdx];
            }
        }

        // Decode geometry
        if (geometryData) {
            feature.geometry = this._decodeGeometry(geometryData, feature.type, layer.extent);
        }

        return feature;
    }

    /**
     * Parse a value from MVT
     * @private
     */
    _parseValue(data) {
        let pos = 0;

        while (pos < data.length) {
            const tag = this._readVarint(data, { pos });
            pos = tag.newPos;

            const fieldNum = tag.value >>> 3;
            const wireType = tag.value & 0x7;

            switch (fieldNum) {
                case 1: // string_value
                    if (wireType === 2) {
                        const lenResult = this._readVarint(data, { pos });
                        pos = lenResult.newPos;
                        return new TextDecoder().decode(data.subarray(pos, pos + lenResult.value));
                    }
                    break;

                case 2: // float_value
                    if (wireType === 5) {
                        const view = new DataView(data.buffer, data.byteOffset + pos, 4);
                        return view.getFloat32(0, true);
                    }
                    break;

                case 3: // double_value
                    if (wireType === 1) {
                        const view = new DataView(data.buffer, data.byteOffset + pos, 8);
                        return view.getFloat64(0, true);
                    }
                    break;

                case 4: // int_value
                case 5: // uint_value
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        return result.value;
                    }
                    break;

                case 6: // sint_value (zigzag)
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        return (result.value >>> 1) ^ -(result.value & 1);
                    }
                    break;

                case 7: // bool_value
                    if (wireType === 0) {
                        const result = this._readVarint(data, { pos });
                        return result.value !== 0;
                    }
                    break;
            }

            pos = this._skipField(data, pos, wireType);
        }

        return null;
    }

    /**
     * Decode geometry commands to coordinates
     * @private
     */
    _decodeGeometry(data, type, extent) {
        const geometry = [];
        let pos = 0;
        let x = 0, y = 0;
        let currentRing = [];

        while (pos < data.length) {
            const cmdResult = this._readVarint(data, { pos });
            pos = cmdResult.newPos;

            const cmd = cmdResult.value & 0x7;
            const count = cmdResult.value >>> 3;

            for (let i = 0; i < count; i++) {
                if (cmd === 1) { // MoveTo
                    if (currentRing.length > 0) {
                        geometry.push(currentRing);
                        currentRing = [];
                    }

                    const dxResult = this._readVarint(data, { pos });
                    pos = dxResult.newPos;
                    const dyResult = this._readVarint(data, { pos });
                    pos = dyResult.newPos;

                    // Zigzag decode
                    x += (dxResult.value >>> 1) ^ -(dxResult.value & 1);
                    y += (dyResult.value >>> 1) ^ -(dyResult.value & 1);

                    currentRing.push({ x: x / extent, y: y / extent });
                } else if (cmd === 2) { // LineTo
                    const dxResult = this._readVarint(data, { pos });
                    pos = dxResult.newPos;
                    const dyResult = this._readVarint(data, { pos });
                    pos = dyResult.newPos;

                    x += (dxResult.value >>> 1) ^ -(dxResult.value & 1);
                    y += (dyResult.value >>> 1) ^ -(dyResult.value & 1);

                    currentRing.push({ x: x / extent, y: y / extent });
                } else if (cmd === 7) { // ClosePath
                    if (currentRing.length > 0) {
                        currentRing.push({ ...currentRing[0] }); // Close the ring
                    }
                }
            }
        }

        if (currentRing.length > 0) {
            geometry.push(currentRing);
        }

        return geometry;
    }

    /**
     * Skip an unknown protobuf field
     * @private
     */
    _skipField(data, pos, wireType) {
        switch (wireType) {
            case 0: // Varint
                while (data[pos++] & 0x80);
                return pos;
            case 1: // 64-bit
                return pos + 8;
            case 2: // Length-delimited
                const lenResult = this._readVarint(data, { pos });
                return lenResult.newPos + lenResult.value;
            case 5: // 32-bit
                return pos + 4;
            default:
                return pos;
        }
    }

    /**
     * Add tile to cache with LRU eviction
     * @private
     */
    _addToCache(key, data) {
        // Evict oldest if at capacity
        if (this._cache.size >= this.cacheSize) {
            const oldestKey = this._cache.keys().next().value;
            this._cache.delete(oldestKey);
        }

        this._cache.set(key, data);
    }

    /**
     * Register a listener for tile load events
     * @param {Function} callback Called when tiles load
     * @returns {Function} Unsubscribe function
     */
    onChange(callback) {
        this._listeners.push(callback);
        return () => {
            const idx = this._listeners.indexOf(callback);
            if (idx >= 0) this._listeners.splice(idx, 1);
        };
    }

    _notifyChange() {
        for (const listener of this._listeners) {
            listener();
        }
    }

    /**
     * Clear the tile cache
     */
    clearCache() {
        this._cache.clear();
        this._loading.clear();
    }

    /**
     * Get cache statistics
     * @returns {{cached: number, loading: number}}
     */
    getStats() {
        return {
            cached: this._cache.size,
            loading: this._loading.size
        };
    }
}
