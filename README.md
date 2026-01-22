# SF Park - San Francisco Street Cleaning & Parking Visualization

A lightweight web application to visualize San Francisco street cleaning schedules and parking permit zones.

## Features

- **Interactive Map**: Custom canvas-based map with smooth pan/zoom
- **Street Cleaning**: ~22K segments color-coded by day of week
- **RPP Zones**: Residential parking permit zones with filtering
- **Blue Zones**: Accessible parking locations
- **GPS-Aware**: Auto-centers on your location
- **Address Search**: Find any SF address via Nominatim
- **Smart View**: Date-aware defaults highlighting today's cleaning schedule

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Frontend (Static HTML/CSS/JS)                              │
│  - Canvas 2D renderer (default) or WebGL (?webgl=1)         │
│  - R-tree spatial index for hit testing                     │
│  - Smart View controller for UX                             │
└─────────────────────────────────────────────────────────────┘
                          │
                          ▼
┌─────────────────────────────────────────────────────────────┐
│  Data Generator (Go)                                        │
│  - Fetches from DataSF, SFMTA, OSM APIs                     │
│  - ETag caching with SHA256 validation                      │
│  - Skips generation when all inputs unchanged               │
│  - Outputs data.json.gz/br (served statically via nginx)    │
└─────────────────────────────────────────────────────────────┘
```

## Tech Stack

- **Rendering**: Custom map with Canvas 2D (default) or WebGL backend (`?webgl=1`)
- **Basemap**: OSM data via Overpass API (roads, parks, water, coastline)
- **Spatial Index**: rbush (R-tree) for client-side hit testing
- **Data Processing**: Go backend with parallel fetching
- **Compression**: Brotli (~20% smaller than gzip), gzip fallback
- **Coordinates**: Int32 quantized (8 bytes/point vs 16 for float64)

## Project Structure

```
sfpark/
├── index.html              # Main HTML
├── styles.css              # Styles
├── src/
│   ├── main.js             # App initialization
│   ├── dataLoader.js       # Data fetching & binary decoding
│   ├── smartView.js        # Smart View controller
│   ├── ui.js               # UI controls
│   ├── utils.js            # Utility functions
│   └── map/
│       ├── SFParkMapBase.js      # Shared map logic (layers, hit testing)
│       ├── SFParkMap.js          # Canvas 2D renderer (default)
│       ├── SFParkMapWebGL.js     # WebGL renderer (?webgl=1)
│       ├── WebGLRenderer.js      # WebGL drawing primitives
│       ├── ViewportController.js # Pan/zoom gestures
│       └── CustomLayerManager.js # Layer visibility
├── cmd/sfpark-gen/         # Go data generator CLI
├── internal/
│   ├── fetch/              # HTTP fetching with ETag cache
│   └── process/            # Data processing & spatial ops
├── deploy/
│   └── refresh-data.sh     # Scheduled data refresh script
├── build.sh                # Build script (Go + JS bundling)
└── dist/                   # Build output (gitignored)
```

## Development

### Build

```bash
./build.sh
# Produces dist/ with:
#   - sfpark-gen (Go binary)
#   - www/ (HTML, CSS, bundled JS)
#   - refresh-data.sh
```

### Regenerate Data

```bash
go build ./cmd/sfpark-gen
./sfpark-gen -output ./data
# Produces data.json, data.json.gz, data.json.br
```

With basemap regeneration:
```bash
./sfpark-gen -output ./data -basemap
# Also produces data-basemap.json.gz/br
```

### Data Caching

The generator uses ETag-based conditional requests to avoid re-downloading unchanged data. When all inputs return 304 Not Modified and match the previous generation, it skips processing entirely.

Generation metadata is embedded in the output JSON (`"g"` field) for self-describing builds.

## Data Format

### Main Data (v6)

Street sweeping segments use a compact format:
- `n`: Street name
- `sd`: Side (L/R)
- `sc`: Schedules array `[{d: dayIndex, s: startMinutes, e: endMinutes, h: holidayContinuation}, ...]`
- `c`: Base64-encoded int32 coordinates (quantized Web Mercator)
- `z`: RPP zone (if applicable)

Day index: 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat, 7=Holiday

### Basemap (v5)

OSM-derived basemap with the same int32 quantized coordinate encoding:
- Roads by type (motorway, primary, secondary, etc.)
- Parks and recreation areas
- Water bodies
- SF land polygon (fill-invert rendering for clean coastline)

### Coordinate Quantization

All coordinates use int32 quantization for 50% size reduction:
- Origin: (40.0, 98.0) in Web Mercator world coords
- Scale: 2^24 (~0.015mm precision, far exceeds display needs)
- 8 bytes/point vs 16 bytes for float64

## Data Sources

| Layer | Source | API |
|-------|--------|-----|
| Street Sweeping | DataSF | Socrata GeoJSON |
| Parking Meters | DataSF | Socrata JSON |
| Parking Regulations | SFMTA | ArcGIS REST |
| Blue Zones | SFMTA | ArcGIS REST |
| Basemap | OpenStreetMap | Overpass API |

## Browser Support

- Chrome/Edge 90+
- Firefox 89+
- Safari 14+

---

**Built for San Francisco residents**
