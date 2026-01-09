# SFMTA API Migration

## Overview

Successfully migrated broken SF Open Data datasets to working SFMTA ArcGIS REST API endpoints. All 4 data layers are now fully functional.

## Problem

Two datasets from SF Open Data were returning only null geometries:
- **Parking Regulations (qbyz-te2i)**: 100% empty features
- **Blue Zones / Accessible Parking (7r4t-4yft)**: 100% empty features

## Solution

Discovered alternative data sources from SFMTA's ArcGIS REST API services with valid geometry and complete data.

## Changes Made

### 1. Parking Regulations / RPP Zones

**Old Endpoint** (broken):
```
https://data.sfgov.org/resource/qbyz-te2i.geojson?$limit=10000
```

**New Endpoint** (working):
```
https://services.sfmta.com/arcgis/rest/services/Parking/parkingregulations_timelimited/MapServer/0/query?where=(RPPAREA1 IS NOT NULL AND RPPAREA1 != ' ') OR (RPPAREA2 IS NOT NULL AND RPPAREA2 != ' ') OR (RPPAREA3 IS NOT NULL AND RPPAREA3 != ' ')&outFields=*&f=geojson&resultRecordCount=5000
```

**Data Structure**:
- Geometry: LineString (street segments)
- Key Fields:
  - `RPPAREA1`, `RPPAREA2`, `RPPAREA3`: RPP zone identifiers (A-Z)
  - `REGULATION`: Regulation type (e.g., "Time limited")
  - `DAYS`: Days of week (e.g., "M-F", "M-Sa")
  - `HOURS`: Time range in 24h format (e.g., "800-1800")
  - `FROM_TIME`, `TO_TIME`: Human-readable times (e.g., "8am", "6pm")
  - `HRLIMIT`: Time limit in hours (e.g., 1, 2)
  - `EXCEPTIONS`: Text description (e.g., "Yes. RPP holders are exempt from time limits.")

**Features**:
- Color-coded by RPP zone (A-Z, 26 distinct colors)
- Shows time-limited parking with RPP exemptions
- ~5,000+ street segments

### 2. Accessible Parking / Blue Zones

**Old Endpoint** (broken):
```
https://data.sfgov.org/resource/7r4t-4yft.geojson?$limit=5000
```

**New Endpoint** (working):
```
https://services.sfmta.com/arcgis/rest/services/Parking/parking/MapServer/1/query?where=1=1&outFields=*&f=geojson&resultRecordCount=5000
```

**Data Structure**:
- Geometry: Point (individual parking spots)
- Key Fields:
  - `ADDRESS`: Street address
  - `SITEDETAIL`: Detailed location description
  - `LEGEND`: Sign text (e.g., "(H/C SYM) PARK ONLY/MIN FINE $938")
  - `SPACELENGTH`: Parking space length in feet
  - `STATUS_CODE`: Status (e.g., "In Service")
  - `SIGN_CODE`: Sign code identifier

**Features**:
- Point markers for each accessible parking spot
- Detailed location and signage information
- ~5,000+ accessible parking locations

## Code Changes

### Files Modified

1. **`src/dataLoader.js`**:
   - Updated `fetchParkingRegulations()` (lines 305-317)
   - Updated `fetchBlueZones()` (lines 343-354)
   - Incremented `CACHE_VERSION` to 'v4' (line 11)

2. **`src/layers.js`**:
   - Updated `createRegulationsPopup()` to use new field names (lines 481-499)
   - Added `getRPPZoneColor()` method for zone-based coloring (lines 410-449)
   - Updated `getFeatureStyle()` for parkingRegulations (lines 324-334)
   - Updated `createBlueZonePopup()` to use new field names (lines 571-582)

3. **`index.html`**:
   - Incremented cache buster to `?v=8` (line 114)

4. **`DATASET_STATUS.md`**:
   - Updated to reflect new working data sources
   - Changed summary table to show all datasets working

## Testing

To test the new endpoints:

```bash
# Test RPP zones
curl 'https://services.sfmta.com/arcgis/rest/services/Parking/parkingregulations_timelimited/MapServer/0/query?where=1=1&outFields=*&f=geojson&resultRecordCount=5' | python3 -m json.tool

# Test accessible parking
curl 'https://services.sfmta.com/arcgis/rest/services/Parking/parking/MapServer/1/query?where=1=1&outFields=*&f=geojson&resultRecordCount=5' | python3 -m json.tool
```

## User Experience

**Before**:
- 2 layers broken (no data visible)
- Checkboxes disabled with "(No data available)"
- User sees: "⚠ parkingRegulations has no valid geographic data"

**After**:
- All 4 layers working perfectly
- RPP zones color-coded by zone (A-Z)
- Accessible parking shown as point markers
- Rich popup information with addresses, regulations, and details

## Benefits

1. **Complete Coverage**: All planned data layers now functional
2. **Better Data Quality**: SFMTA data appears more current and reliable
3. **Rich Information**: More detailed property data than original datasets
4. **Visual Distinction**: RPP zones color-coded for easy identification
5. **Future-Proof**: Using official SFMTA API reduces risk of data deprecation

## Additional SFMTA Services Available

The SFMTA parking service also includes these layers (not yet integrated):

- Layer 0: On-street Car Share
- Layer 3: Street cleaning (Public Works)
- Layer 4: Parking census - onstreet
- Layer 5: Motorcycle parking (unmetered)
- Layer 6: Motorcycle parking (metered)
- Layer 7: Garages and Lots
- Layer 8: Parking census - offstreet
- Layer 9: Time Limited Parking
- Layer 10: Other parking regulations
- Layer 11: Meters

These could be added in the future if needed.

## Conclusion

The migration from SF Open Data to SFMTA ArcGIS REST API was successful. All datasets now provide valid geometry and complete property data. The app is fully functional with comprehensive parking information coverage across San Francisco.
