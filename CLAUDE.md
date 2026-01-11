# Claude Code Notes

## Environment Constraints
- Running in a sandbox - cannot access local servers, private networks, or deploy
- Only modify this repo; may read sibling repos in ~/repos if relevant
- Web search is available

## Development Workflow
- **Never start a local HTTP server** - user cannot access it through the sandbox
- Deploy happens through `wdc` script (see ~/repos/bkp-infra)
- Do not attempt to deploy or access running services directly

## Architecture
- **Backend**: Scheduled data refresh, served statically via nginx. Runs on node "buro"
- **Frontend**: Static HTML/CSS/JS, served statically via nginx. Runs on a VPS
- Data generation: `go build ./cmd/sfpark-gen && ./sfpark-gen` produces `data.json.gz`

## Tech Stack
- Custom map implementation (no Leaflet) - see `src/map/SFParkMap.js`
- Go backend for data processing - see `internal/process/`
- Data format version 3: merged street segments with schedules array
- Float64Array + base64 encoding for coordinates

## Data Format Versioning
- Any change to the data format must be mirrored between frontend and backend
- Bump version number to ensure smooth transition (backend in `cmd/sfpark-gen/main.go`, frontend in `src/dataLoader.js`)

## Testing Changes
- Build Go: `go build ./cmd/sfpark-gen/`
- Regenerate data: `./sfpark-gen`
- User will deploy and test themselves

## Binary Coordinate Encoding
Coordinates are stored as base64-encoded little-endian float64 pairs for compact transfer and efficient memory use.

**Encoding (Go)**: `process.go:encodeCoords()`
- Input: `[][]float64` of `[x, y]` world coordinates (Web Mercator, 0-256 at zoom 0)
- Output: base64 string of packed float64 pairs (16 bytes per point)
- Format: `[x0, y0, x1, y1, ...]` as little-endian float64s

**Decoding (JS)**: `dataLoader.js:decodeCoords()`
- Input: base64 string
- Output: `Float64Array` with flat `[x, y, x, y, ...]` layout
- Benefits: Single allocation, no GC pressure from per-point arrays, better cache locality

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
