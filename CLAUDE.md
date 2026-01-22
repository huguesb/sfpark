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
- **Backend**: Scheduled data refresh via `deploy/refresh-data.sh`, served statically via nginx. Runs on node "buro"
- **Frontend**: Static HTML/CSS/JS, served statically via nginx. Runs on a VPS
- Data generation: `go build ./cmd/sfpark-gen && ./sfpark-gen` produces `data.json.gz` and `data.json.br`
- Brotli compression: ~20% smaller than gzip, supported by 96% of browsers

## Tech Stack
- Custom map with Canvas 2D (default) or WebGL (`?webgl=1`) - see `src/map/`
- Go backend for data processing - see `internal/process/` and `internal/fetch/`
- Data format version 6: merged street segments with schedules array, holiday continuation flag
- Basemap format version 5: multiple land polygons (SF mainland + Treasure Island/YBI)
- All coordinates use int32 quantization (8 bytes/point vs 16 for float64)

## Data Format Versioning
- Any change to the data format must be mirrored between frontend and backend
- Bump version number to ensure smooth transition (backend in `cmd/sfpark-gen/main.go`, frontend in `src/dataLoader.js`)

## Testing Changes
- Build Go: `go build ./cmd/sfpark-gen/`
- Regenerate data: `./sfpark-gen`
- User will deploy and test themselves

## ETag Caching & Skip-Generation

The data generator uses ETag-based conditional requests to minimize network traffic and processing time.

**Cache location**: `.cache/` directory contains:
- `metadata.json`: ETag and SHA256 hash for each data source
- `{source-name}.json`: Cached response data

**Skip-generation logic** (`internal/fetch/fetch.go:CanSkipGeneration`):
1. Load `GenerationRecord` embedded in existing output file (`"g"` field)
2. Check if VCS revision and data version match current binary
3. Check if cached input hashes match previous generation
4. Send conditional GET requests (If-None-Match) to all data sources
5. If all return 304 Not Modified → skip generation entirely

**GenerationRecord** (embedded in output JSON):
```json
{
  "g": {
    "vcs_rev": "abc1234",
    "data_version": 6,
    "input_hashes": {
      "street-sweeping": "sha256...",
      "parking-meters": "sha256...",
      "parking-regulations": "sha256...",
      "blue-zones": "sha256..."
    }
  }
}
```

## Binary Coordinate Encoding

All coordinates (main data and basemap) use int32 quantization for 50% size reduction.

**Quantization parameters** (must match in Go and JS):
```
Origin: (40.0, 98.0) in world coords (Web Mercator, 0-256 at zoom 0)
Scale: 2^24 = 16,777,216
Precision: ~0.015mm (far exceeds display needs)
```

**Encoding (Go)**: `process.go:encodeCoords()`
- Input: `[][]float64` of `[x, y]` world coordinates
- Quantization: `ix = int32((x - 40.0) * 2^24)`
- Output: base64 string of packed int32 pairs (8 bytes per point)

**Decoding (JS)**: `dataLoader.js:decodeCoords()`
- Input: base64 string
- Output: `Int32Array` with flat `[qx, qy, qx, qy, ...]` quantized coordinates
- Dequantization happens at render time in ViewportController

## Basemap Fill-Invert Coastline
The basemap uses a "fill-invert" approach for clean sea/land distinction:
1. Fill entire canvas with water color (light blue)
2. Draw SF land polygon(s) on top (light gray) - includes mainland + Treasure Island/YBI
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
- Uses bounding box pre-filter for 2x speedup (skip zones whose bbox doesn't contain segment)
- Uses ray-casting point-in-polygon test for precise check
- If segment spans multiple zones, stores comma-separated sorted list (e.g., "A,B")
- Stores minimum hour limit among all containing zones

**Performance**: Bounding box optimization reduces checks significantly. Full dataset processes in ~20ms.
