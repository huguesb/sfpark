# SF Park - San Francisco Street Cleaning & Parking Visualization

A lightweight web application to visualize San Francisco street cleaning schedules and parking permit zones.

## Features

- **Interactive Map**: Custom canvas-based map with smooth pan/zoom
- **Street Cleaning**: ~22K segments color-coded by day of week
- **RPP Zones**: Parking permit zones (A-Z) with filtering
- **GPS-Aware**: Auto-centers on your location
- **Address Search**: Find any SF address via Nominatim
- **Smart View**: Date-aware defaults highlighting today's cleaning schedule

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Frontend (Static HTML/CSS/JS)                          │
│  - Custom canvas map (src/map/SFParkMap.js)             │
│  - R-tree spatial index for hit testing                 │
│  - Smart View controller for UX                         │
└─────────────────────────────────────────────────────────┘
                          │
                          ▼
┌─────────────────────────────────────────────────────────┐
│  Backend (Go)                                           │
│  - Fetches raw data from SFMTA/DataSF                   │
│  - Merges duplicate segments                            │
│  - Outputs data.json.gz (served statically)             │
└─────────────────────────────────────────────────────────┘
```

## Tech Stack

- **Map**: Custom canvas implementation (no external map library)
- **Tiles**: CartoDB Positron (muted basemap)
- **Spatial Index**: rbush (R-tree)
- **Data Processing**: Go backend
- **Data Format**: Version 3 - merged segments with schedules array, Float64Array + base64 coordinates

## Project Structure

```
sfpark/
├── index.html
├── styles.css
├── src/
│   ├── main.js              # App initialization
│   ├── map/
│   │   ├── SFParkMap.js     # Custom canvas map
│   │   ├── SFParkMapAdapter.js
│   │   ├── CustomLayerManager.js
│   │   ├── ViewportController.js
│   │   └── TileManager.js
│   ├── dataLoader.js        # Data fetching & decoding
│   ├── smartView.js         # Smart View controller
│   └── ui.js                # UI controls
├── cmd/sfpark-gen/          # Go data generator
├── internal/process/        # Go data processing
└── data.json.gz             # Pre-processed data
```

## Development

### Regenerate Data

```bash
go build ./cmd/sfpark-gen
./sfpark-gen
# Produces data.json.gz
```

### Data Format

Street sweeping segments use a compact format:
- `n`: Street name
- `sd`: Side (L/R)
- `sc`: Schedules array `[{d: dayIndex, s: startMinutes, e: endMinutes}, ...]`
- `c`: Base64-encoded Float64Array coordinates
- `z`: RPP zone (if applicable)

## Browser Support

- Chrome/Edge 90+
- Firefox 89+
- Safari 14+

## Data Sources

- Street Sweeping: SFMTA ArcGIS REST API
- RPP Zones: SF Open Data

---

**Built for San Francisco residents**
