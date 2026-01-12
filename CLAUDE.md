# Claude Code Notes

## Environment Constraints
- Running in a sandbox - cannot access local servers, private networks, or deploy
- Only modify this repo; may read sibling repos in ~/repos if relevant
- Web search is available

## Development Workflow
- **Never start a local HTTP server** - user cannot access it through the sandbox
- Deploy happens through `wdc` script (see ~/repos/bkp-infra)
- Do not attempt to deploy or access running services directly
- **Build process**: `build.sh` generates all content under `dist/` (gitignored, auto-generated). Ignore `dist/` unless specifically investigating build issues.

## Architecture
- **Backend**: Scheduled data refresh, served statically via nginx. Runs on node "buro"
- **Frontend**: Static HTML/CSS/JS, served statically via nginx. Runs on a VPS
- Data generation: `go build ./cmd/sfpark-gen && ./sfpark-gen` produces `data.json.gz` and `data.json.br`
- Brotli compression: ~20% smaller than gzip, supported by 96% of browsers

## Tech Stack
- Custom map implementation (no Leaflet) - see `src/map/SFParkMap.js`
- Go backend for data processing - see `internal/process/`
- Data format version 3: merged street segments with schedules array
- Basemap format version 3: int32 quantized coords + SF land polygon
- Float64Array + base64 encoding for main data coordinates
- Int32 quantized coords for basemap (50% smaller)

## Data Format Versioning
- Any change to the data format must be mirrored between frontend and backend
- Bump version number to ensure smooth transition (backend in `cmd/sfpark-gen/main.go`, frontend in `src/dataLoader.js`)

## Testing Changes
- Build Go: `go build ./cmd/sfpark-gen/`
- Regenerate data: `./sfpark-gen`
- User will deploy and test themselves

## Binary Coordinate Encoding

### Main Data (float64)
Coordinates are stored as base64-encoded little-endian float64 pairs for compact transfer and efficient memory use.

**Encoding (Go)**: `process.go:encodeCoords()`
- Input: `[][]float64` of `[x, y]` world coordinates (Web Mercator, 0-256 at zoom 0)
- Output: base64 string of packed float64 pairs (16 bytes per point)
- Format: `[x0, y0, x1, y1, ...]` as little-endian float64s

**Decoding (JS)**: `dataLoader.js:decodeCoords()`
- Input: base64 string
- Output: `Float64Array` with flat `[x, y, x, y, ...]` layout
- Benefits: Single allocation, no GC pressure from per-point arrays, better cache locality

### Basemap Data (int32 quantized)
Basemap coordinates use int32 quantization for 50% size reduction with sub-millimeter precision.

**Quantization parameters** (must match in Go and JS):
```
Origin: (40.0, 98.0) in world coords
Scale: 2^24 = 16,777,216
```

**Encoding (Go)**: `process.go:encodeInt32Coords()`
- Converts world coords to int32: `ix = int32((x - 40.0) * 2^24)`
- Output: base64 string of packed int32 pairs (8 bytes per point vs 16 for float64)

**Decoding (JS)**: `dataLoader.js:decodeInt32Coords()`
- Input: base64 string
- Output: `Float64Array` with dequantized world coordinates
- Dequantization: `x = 40.0 + ix / 2^24`

**Precision**: The scale factor of 2^24 gives ~0.015mm precision at world coord scale, far exceeding map display needs.

## Basemap Fill-Invert Coastline
The basemap uses a "fill-invert" approach for clean sea/land distinction:
1. Fill entire canvas with water color (light blue)
2. Draw SF land polygon on top (light gray)
3. Draw water bodies (lakes, bays) on top of land
4. Draw parks, then roads

This avoids the complexity of assembling OSM coastline ways into polygons.

## Day Index Mapping
Days are stored as integers 0-7 for compact storage and fast lookup:
```
0 = Sunday    4 = Thursday
1 = Monday    5 = Friday
2 = Tuesday   6 = Saturday
3 = Wednesday 7 = Holiday (special schedules)
```
Used in: `process.go:dayIndex`, `CustomLayerManager.js:DAY_COLORS`

The `_dayIndex` map in street sweeping data provides O(1) lookup: `ix["1"]` returns array of feature indices with Monday schedules.

## RPP Zone Convex Hulls
Street segments are tagged with their containing RPP zone(s) for permit-aware filtering.

**Hull computation** (`convexhull.go`):
1. Collect all LineString coordinates from parking regulations with zone tags
2. Compute convex hull using Graham scan algorithm
3. Store hull as polygon for spatial queries

**Zone tagging** (`process.go:FindContainingZones`):
- For each street segment, check if ALL points lie within any zone's hull
- Uses ray-casting point-in-polygon test
- If segment spans multiple zones, stores comma-separated sorted list (e.g., "A,B")
- Stores minimum hour limit among all containing zones

**Performance note**: O(segments × zones × hull_vertices) per data generation. Acceptable for batch processing (~38k segments, ~40 zones). Not optimized with spatial index since it only runs server-side during data generation.
