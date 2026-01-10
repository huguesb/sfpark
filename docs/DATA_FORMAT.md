# SF Park Munged Data Format

This document specifies the pre-processed data format served by the sfpark-gen tool.

## Overview

The sfpark-gen CLI tool fetches raw data from DataSF and SFMTA APIs, processes it to reduce size and enable faster client-side rendering, then outputs a single JSON file.

## File Structure

```json
{
  "version": 1,
  "generated_at": "2026-01-09T12:00:00Z",
  "layers": {
    "streetSweeping": { ... },
    "parkingMeters": { ... },
    "rppZones": { ... },
    "blueZones": { ... }
  }
}
```

## Layer Specifications

### streetSweeping

Street sweeping schedule data with pre-parsed day/time values.

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": {
        "type": "LineString",
        "coordinates": [[-122.404388, 37.789012], ...]
      },
      "properties": {
        "dayIndex": 1,
        "startMin": 540,
        "endMin": 1080,
        "streetName": "Market St",
        "side": "L"
      }
    }
  ]
}
```

| Property | Type | Description |
|----------|------|-------------|
| `dayIndex` | int | Day of week: 0=Sunday, 1=Monday, ..., 6=Saturday |
| `startMin` | int | Sweeping start time in minutes since midnight (e.g., 540 = 9:00 AM) |
| `endMin` | int | Sweeping end time in minutes since midnight (e.g., 1080 = 6:00 PM) |
| `streetName` | string | Street name |
| `side` | string | "L" (left) or "R" (right) side of street |

### parkingMeters

Parking meter locations with essential properties.

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": {
        "type": "Point",
        "coordinates": [-122.404388, 37.789012]
      },
      "properties": {
        "streetName": "Market St",
        "rates": "$2.00/hr",
        "active": true,
        "meterType": "SS"
      }
    }
  ]
}
```

| Property | Type | Description |
|----------|------|-------------|
| `streetName` | string | Street name |
| `rates` | string | Meter rate description |
| `active` | bool | Whether meter is active |
| `meterType` | string | Meter type code |

### rppZones

Residential Permit Parking zone boundaries (convex hull polygons).

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": {
        "type": "Polygon",
        "coordinates": [[[-122.4, 37.78], [-122.41, 37.79], ...]]
      },
      "properties": {
        "zone": "G",
        "regulation": "2-HR PARKING 8AM-6PM MON-FRI",
        "days": "Mon-Fri",
        "hours": "8AM-6PM",
        "hrLimit": "2",
        "segmentCount": 245
      }
    }
  ]
}
```

| Property | Type | Description |
|----------|------|-------------|
| `zone` | string | Zone letter (A-Z, AA, BB, etc.) |
| `regulation` | string | Full regulation text |
| `days` | string | Days when restriction applies |
| `hours` | string | Hours when restriction applies |
| `hrLimit` | string | Hour limit |
| `segmentCount` | int | Number of street segments in this zone |

### blueZones

Accessible parking (blue zone) locations.

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": {
        "type": "Point",
        "coordinates": [-122.404388, 37.789012]
      },
      "properties": {
        "address": "123 Market St",
        "siteDetail": "In front of building",
        "legend": "Blue Zone",
        "spaceLength": 20,
        "statusCode": "A"
      }
    }
  ]
}
```

---

## Transformations Applied

### Field Stripping

Only essential fields are kept to reduce data size.

| Layer | Raw Fields | Kept Fields | Reduction |
|-------|-----------|-------------|-----------|
| streetSweeping | 30+ | 5 | ~80% |
| parkingMeters | 20+ | 4 | ~80% |
| rppZones | 11 | 7 | ~35% |
| blueZones | 15+ | 5 | ~65% |

### Coordinate Precision

Coordinates are rounded to 6 decimal places (~0.1 meter accuracy).

```
Before: -122.40438799899999
After:  -122.404388
```

This saves 40-50% of coordinate storage with negligible accuracy loss.

### Time Parsing

Time strings are pre-parsed to minutes since midnight:

| Raw Format | Parsed Format | Example |
|-----------|---------------|---------|
| `"9AM"` | `startMin: 540` | 9 × 60 = 540 |
| `"0930"` | `startMin: 570` | 9 × 60 + 30 = 570 |
| `"6PM"` | `endMin: 1080` | 18 × 60 = 1080 |

**Rationale:** Eliminates regex parsing on every render (~10x faster color calculation).

### Day Parsing

Day names are pre-parsed to day index:

| Raw Format | Parsed Format |
|-----------|---------------|
| `"Sunday"` | `dayIndex: 0` |
| `"Monday"` | `dayIndex: 1` |
| `"Tuesday"` | `dayIndex: 2` |
| ... | ... |
| `"Saturday"` | `dayIndex: 6` |

**Rationale:** Enables direct integer comparison instead of string matching.

### RPP Zone Aggregation

Raw data contains ~6,400 individual street segments. We aggregate them:

1. Group segments by zone (RPPAREA1, RPPAREA2, RPPAREA3)
2. Collect all coordinate points for each zone
3. Compute convex hull polygon using Graham scan algorithm
4. Output ~30-50 zone boundary polygons

**Rationale:** 95% size reduction while preserving zone boundary visualization.

---

## Size Comparison

| Stage | Size | Notes |
|-------|------|-------|
| Raw APIs (4 requests) | ~10.8 MB | Street sweeping, meters, RPP, blue zones |
| Munged JSON | ~2 MB | Single file, all layers |
| Gzipped (nginx) | ~500 KB | On-the-fly compression |

---

## Performance Rationale

### Why pre-parse times to integers?

The client-side color calculation runs for every street sweeping feature (~37,878).

**Before (string parsing):**
```javascript
// Called 37,878 times per render
parseTime("9AM")  // regex match, string manipulation
```
Total: 400-800ms

**After (integer comparison):**
```javascript
// Called 37,878 times per render
feature.startMin < currentMin  // simple integer comparison
```
Total: 30-50ms

**Speedup: 10-20x**

### Why not pre-compute all 168 color states?

Each feature could have one of 168 possible states (7 days × 24 hours).

- Pre-computing would add: 37,878 features × 168 bytes = **6.4 MB**
- Integer comparison is fast enough: ~30-50ms
- Not worth 3x size increase for marginal speedup

### Why convex hull for RPP zones?

- Raw: 6,427 individual street segments (~6 MB)
- Aggregated: ~30 zone polygons (~300 KB)
- User only needs zone boundaries, not individual streets
- **95% size reduction** with no functionality loss

---

## Client Usage

The client should:

1. Fetch `/data.json` (browser handles ETag caching automatically)
2. Parse JSON (already in optimal format)
3. Use pre-parsed integer values directly:

```javascript
// Color calculation with pre-parsed data
function getColor(feature, currentDayIndex, currentMinutes) {
    const { dayIndex, startMin, endMin } = feature.properties;

    if (dayIndex === currentDayIndex) {
        if (currentMinutes >= endMin) {
            return '#00ff00';  // Green: Already happened today
        } else {
            return '#ff0000';  // Red: Happening today
        }
    }

    // Check tomorrow morning
    const tomorrowIndex = (currentDayIndex + 1) % 7;
    if (dayIndex === tomorrowIndex && startMin < 720) {  // Before noon
        return '#ffff00';  // Yellow: Tomorrow morning
    }

    return '#00ff00';  // Green: Not today or tomorrow morning
}
```

---

## Caching Strategy

### Server Side (nginx)

```nginx
add_header Cache-Control "no-cache";
etag on;
```

- `no-cache`: Client always validates freshness (not "don't cache")
- ETag: nginx generates from file inode/mtime/size

### Client Side (browser)

```javascript
// Browser handles ETag automatically
const response = await fetch('/data.json');
// 304 Not Modified: uses cached copy (0 bytes transferred)
// 200 OK: new data available (updates cache)
const data = await response.json();
```

**Result:** Always fresh data, but minimal bandwidth when unchanged.
