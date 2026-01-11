// Package process handles data transformation and optimization.
//
// Transformations applied:
// - Field stripping: Keep only essential properties
// - Coordinate precision: Reduce to 6 decimal places (~0.1m accuracy)
// - Time parsing: Convert "9AM" -> 540 (minutes since midnight)
// - Day parsing: Convert "Monday" -> 1 (day index, 0=Sunday)
//
// See docs/DATA_FORMAT.md for full specification.
package process

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/sfpark-perf/internal/fetch"
)

// ProcessedLayer is a slim array of features (no GeoJSON wrapper)
type ProcessedLayer struct {
	Features []SlimFeature `json:"f"`
}

// StreetSweepingByDay groups features by day index for faster client-side processing
// Keys are "0" through "7" (Sunday-Saturday, Holiday) and "n" for features with no day
// DEPRECATED: Use MergedStreetSweeping instead
type StreetSweepingByDay map[string][]SlimFeature

// Schedule represents a single cleaning schedule for a street segment
type Schedule struct {
	D int `json:"d"` // dayIndex (0=Sun, 6=Sat, 7=Holiday)
	S int `json:"s"` // startMin (minutes since midnight)
	E int `json:"e"` // endMin
}

// MergedStreetFeature has coordinates + array of schedules (for multi-day segments)
type MergedStreetFeature struct {
	C  string     `json:"c"`            // base64-encoded coords
	N  string     `json:"n,omitempty"`  // streetName
	Sd string     `json:"sd,omitempty"` // side (L/R)
	Z  string     `json:"z,omitempty"`  // RPP zone(s)
	Hr *int       `json:"hr,omitempty"` // hour limit
	Sc []Schedule `json:"sc"`           // schedules array
}

// MergedStreetSweeping is the new format with features + day index
type MergedStreetSweeping struct {
	F  []MergedStreetFeature `json:"f"`  // merged features
	Ix map[string][]int      `json:"ix"` // day -> feature indices for quick lookup
}

// SlimFeature is a flattened feature with geometry and properties as siblings
// No "type" fields, no "properties" wrapper - just the data we need
// Coordinates are base64-encoded little-endian int32 pairs [x,y,x,y,...]
// Quantized from Web Mercator world coords using origin (40,98) and scale 2^24
type SlimFeature struct {
	// Geometry - type + binary-encoded coords
	G string `json:"g"`           // "L" = LineString, "P" = Point, "Y" = Polygon
	C string `json:"c"`           // base64-encoded int32 pairs (little-endian, quantized)

	// Street sweeping fields
	D  *int    `json:"d,omitempty"`  // dayIndex (0=Sun, 6=Sat, 7=Holiday)
	S  *int    `json:"s,omitempty"`  // startMin (minutes since midnight)
	E  *int    `json:"e,omitempty"`  // endMin
	N  string  `json:"n,omitempty"`  // streetName
	Sd string  `json:"sd,omitempty"` // side (L/R)

	// Parking meter fields
	R  string `json:"r,omitempty"`  // rates
	A  *bool  `json:"a,omitempty"`  // active
	Mt string `json:"mt,omitempty"` // meterType

	// Blue zone fields
	Ad string `json:"ad,omitempty"` // address
	Lg string `json:"lg,omitempty"` // legend
	Dt string `json:"dt,omitempty"` // siteDetail
	Sl *int   `json:"sl,omitempty"` // spaceLength

	// RPP zone fields
	Z  string `json:"z,omitempty"`  // zone letter
	Hr *int   `json:"hr,omitempty"` // hour limit
}

// Day name to index mapping (0=Sunday, 1=Monday, ..., 6=Saturday, 7=Holiday)
var dayIndex = map[string]int{
	"sun": 0, "sunday": 0,
	"mon": 1, "monday": 1,
	"tue": 2, "tuesday": 2,
	"wed": 3, "wednesday": 3,
	"thu": 4, "thursday": 4,
	"fri": 5, "friday": 5,
	"sat": 6, "saturday": 6,
	"hol": 7, "holiday": 7,
}

// Regex patterns for time parsing
var (
	timeAMPM   = regexp.MustCompile(`^(\d{1,2})(AM|PM)$`)
	timeHHMM   = regexp.MustCompile(`^(\d{3,4})$`)
	timeColons = regexp.MustCompile(`^(\d{1,2}):(\d{2})$`)
)

// ProcessStreetSweepingByDay transforms street sweeping data into day-bucketed format.
// This enables fast client-side color calculation by allowing iteration over only
// the relevant days (today/tomorrow) instead of all 38K features.
//
// If rppZones is provided, each segment is tagged with its containing RPP zone
// (only if ALL points of the segment are inside the zone's convex hull).
//
// Output structure:
//
//	{
//	  "0": [...], // Sunday features
//	  "1": [...], // Monday features
//	  ...
//	  "6": [...], // Saturday features
//	  "7": [...], // Holiday features (special schedules for Jan 1, Thanksgiving, Dec 25)
//	  "n": [...]  // Features with no day info
//	}
func ProcessStreetSweepingByDay(input *fetch.GeoJSON, rppZones []RPPZone) (StreetSweepingByDay, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Initialize buckets for each day (0-6), holiday (7), plus "n" for no-day
	output := make(StreetSweepingByDay)
	for i := 0; i <= 7; i++ {
		output[strconv.Itoa(i)] = make([]SlimFeature, 0)
	}
	output["n"] = make([]SlimFeature, 0)

	rppTagged := 0

	for _, f := range input.Features {
		sf := SlimFeature{
			G: "L", // LineString
		}

		// Parse weekday to dayIndex
		var dayKey string
		if weekday, ok := f.Properties["weekday"].(string); ok {
			if idx, found := parseDayIndex(weekday); found {
				sf.D = &idx
				dayKey = strconv.Itoa(idx)
			}
		}
		if sf.D == nil {
			if fullname, ok := f.Properties["fullname"].(string); ok {
				if idx, found := parseDayIndex(fullname); found {
					sf.D = &idx
					dayKey = strconv.Itoa(idx)
				}
			}
		}
		if dayKey == "" {
			dayKey = "n" // No day info
		}

		// Parse times
		if fromHour := extractHour(f.Properties["fromhour"]); fromHour >= 0 {
			mins := fromHour * 60
			sf.S = &mins
		}
		if toHour := extractHour(f.Properties["tohour"]); toHour >= 0 {
			mins := toHour * 60
			sf.E = &mins
		}

		// Street name
		if name, ok := f.Properties["corridor"].(string); ok && name != "" {
			sf.N = name
		} else if name, ok := f.Properties["street_name"].(string); ok && name != "" {
			sf.N = name
		}

		// Side
		if side, ok := f.Properties["cnnrightleft"].(string); ok {
			sf.Sd = side
		}

		// Coordinates with reduced precision (still in lat/lng for spatial checks)
		// Skip features with null/invalid geometry (source API sometimes has these)
		coords := reduceLineStringCoords(f.Geometry.Coordinates)
		if coords == nil || len(coords) < 2 {
			continue
		}

		// Check if segment is fully contained in RPP zone(s) - needs lat/lng
		if len(rppZones) > 0 {
			// Convert coords to Points for spatial check
			linePoints := make([]Point, len(coords))
			for i, c := range coords {
				linePoints[i] = Point{Lng: c[0], Lat: c[1]}
			}

			// Find all containing zones (may be multiple overlapping zones)
			zones, minHrLimit := FindContainingZones(linePoints, rppZones)
			if zones != "" {
				sf.Z = zones // comma-separated if multiple
				sf.Hr = &minHrLimit
				rppTagged++
			}
		}

		// Convert to world coords and encode as base64 binary
		worldCoords := latLngCoordsToWorld(coords)
		sf.C = encodeCoords(worldCoords)

		output[dayKey] = append(output[dayKey], sf)
	}

	if len(rppZones) > 0 {
		fmt.Printf("    Tagged %d segments with RPP zone info\n", rppTagged)
	}

	return output, nil
}

// ProcessStreetSweepingMerged transforms street sweeping data with merged schedules.
// Segments with identical coordinates are merged into a single feature with multiple schedules.
// This eliminates visual artifacts from overlapping segments with different day colors.
//
// Output structure:
//
//	{
//	  "f": [...],  // merged features with sc (schedules) array
//	  "ix": {      // day index for quick lookup
//	    "0": [0, 5, 12],  // feature indices with Sunday schedules
//	    "1": [1, 3, 8],   // feature indices with Monday schedules
//	    ...
//	  }
//	}
func ProcessStreetSweepingMerged(input *fetch.GeoJSON, rppZones []RPPZone) (*MergedStreetSweeping, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Map to group features by coordinate string
	// Key: base64-encoded coords, Value: pointer to merged feature
	byCoords := make(map[string]*MergedStreetFeature)

	// Track insertion order for stable output
	var orderedKeys []string

	// Validation stats
	rppTagged := 0
	skippedNoDay := 0
	skippedNoTime := 0
	skippedBadCoords := 0

	for _, f := range input.Features {
		// Parse weekday to dayIndex
		var dayIdx int = -1
		if weekday, ok := f.Properties["weekday"].(string); ok {
			if idx, found := parseDayIndex(weekday); found {
				dayIdx = idx
			}
		}
		if dayIdx < 0 {
			if fullname, ok := f.Properties["fullname"].(string); ok {
				if idx, found := parseDayIndex(fullname); found {
					dayIdx = idx
				}
			}
		}

		// Skip features with no valid day (can't create schedule)
		if dayIdx < 0 {
			skippedNoDay++
			continue
		}

		// Parse times
		var startMin, endMin int = -1, -1
		if fromHour := extractHour(f.Properties["fromhour"]); fromHour >= 0 {
			startMin = fromHour * 60
		}
		if toHour := extractHour(f.Properties["tohour"]); toHour >= 0 {
			endMin = toHour * 60
		}

		// Skip if no valid times
		if startMin < 0 || endMin < 0 {
			skippedNoTime++
			continue
		}

		// Street name
		var streetName string
		if name, ok := f.Properties["corridor"].(string); ok && name != "" {
			streetName = name
		} else if name, ok := f.Properties["street_name"].(string); ok && name != "" {
			streetName = name
		}

		// Side
		var side string
		if s, ok := f.Properties["cnnrightleft"].(string); ok {
			side = s
		}

		// Coordinates with reduced precision
		coords := reduceLineStringCoords(f.Geometry.Coordinates)
		if coords == nil || len(coords) < 2 {
			skippedBadCoords++
			continue
		}

		// Convert to world coords and encode
		worldCoords := latLngCoordsToWorld(coords)
		encodedCoords := encodeCoords(worldCoords)

		// Merge key includes side - L and R are different segments
		mergeKey := encodedCoords + "|" + side

		// Create schedule
		schedule := Schedule{D: dayIdx, S: startMin, E: endMin}

		// Check if we already have a feature with these coords + side
		if existing, ok := byCoords[mergeKey]; ok {
			// Add schedule to existing feature
			existing.Sc = append(existing.Sc, schedule)
		} else {
			// Create new merged feature
			mf := &MergedStreetFeature{
				C:  encodedCoords,
				N:  streetName,
				Sd: side,
				Sc: []Schedule{schedule},
			}

			// Check RPP zone containment
			if len(rppZones) > 0 {
				linePoints := make([]Point, len(coords))
				for i, c := range coords {
					linePoints[i] = Point{Lng: c[0], Lat: c[1]}
				}
				zones, minHrLimit := FindContainingZones(linePoints, rppZones)
				if zones != "" {
					mf.Z = zones
					mf.Hr = &minHrLimit
					rppTagged++
				}
			}

			byCoords[mergeKey] = mf
			orderedKeys = append(orderedKeys, mergeKey)
		}
	}

	// Build output with stable ordering
	features := make([]MergedStreetFeature, 0, len(orderedKeys))
	coordToIndex := make(map[string]int)

	for i, key := range orderedKeys {
		features = append(features, *byCoords[key])
		coordToIndex[key] = i
	}

	// Build day index
	dayIndex := make(map[string][]int)
	for i := 0; i <= 7; i++ {
		dayIndex[strconv.Itoa(i)] = make([]int, 0)
	}

	for idx, mf := range features {
		// Track which days this feature has (avoid duplicates)
		daysForFeature := make(map[int]bool)
		for _, sc := range mf.Sc {
			daysForFeature[sc.D] = true
		}
		for day := range daysForFeature {
			dayKey := strconv.Itoa(day)
			dayIndex[dayKey] = append(dayIndex[dayKey], idx)
		}
	}

	// Log stats
	totalSchedules := 0
	for _, mf := range features {
		totalSchedules += len(mf.Sc)
	}
	multiDay := 0
	for _, mf := range features {
		if len(mf.Sc) > 1 {
			multiDay++
		}
	}

	fmt.Printf("    Merged: %d raw features -> %d unique segments (%d multi-day)\n",
		len(input.Features), len(features), multiDay)
	fmt.Printf("    Schedules: %d total across %d segments\n", totalSchedules, len(features))

	// Log skipped features if any
	totalSkipped := skippedNoDay + skippedNoTime + skippedBadCoords
	if totalSkipped > 0 {
		fmt.Printf("    Skipped: %d features (no day: %d, no time: %d, bad coords: %d)\n",
			totalSkipped, skippedNoDay, skippedNoTime, skippedBadCoords)
	}

	if len(rppZones) > 0 {
		fmt.Printf("    Tagged %d segments with RPP zone info\n", rppTagged)
	}

	return &MergedStreetSweeping{
		F:  features,
		Ix: dayIndex,
	}, nil
}

// ProcessParkingMetersSlim transforms parking meter data to slim format
func ProcessParkingMetersSlim(input []fetch.ParkingMeter) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedLayer{
		Features: make([]SlimFeature, 0, len(input)),
	}

	skippedBadCoords := 0

	for _, m := range input {
		lng, err1 := strconv.ParseFloat(m.Longitude, 64)
		lat, err2 := strconv.ParseFloat(m.Latitude, 64)
		if err1 != nil || err2 != nil {
			skippedBadCoords++
			continue
		}

		// Validate coordinates are in SF area (roughly)
		if lat < 37.6 || lat > 37.9 || lng < -122.6 || lng > -122.3 {
			skippedBadCoords++
			continue
		}

		// Convert to world coords and encode as base64
		x, y := latLngToWorld(lat, lng)

		active := m.ActiveMeterFlag == "Y"
		sf := SlimFeature{
			G:  "P", // Point
			C:  encodePoint(x, y),
			N:  m.StreetName,
			R:  m.Rates,
			A:  &active,
			Mt: m.MeterType,
		}

		output.Features = append(output.Features, sf)
	}

	if skippedBadCoords > 0 {
		fmt.Printf("    Skipped %d parking meters with invalid/out-of-bounds coordinates\n", skippedBadCoords)
	}

	return output, nil
}

// ProcessBlueZonesSlim transforms blue zone data to slim format
func ProcessBlueZonesSlim(input *fetch.GeoJSON) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedLayer{
		Features: make([]SlimFeature, 0, len(input.Features)),
	}

	skippedBadCoords := 0

	for _, f := range input.Features {
		// Point coordinates - convert to world coords and encode as base64
		coords, ok := f.Geometry.Coordinates.([]interface{})
		if !ok || len(coords) < 2 {
			skippedBadCoords++
			continue
		}

		lng, lngOk := toFloat64Safe(coords[0])
		lat, latOk := toFloat64Safe(coords[1])
		if !lngOk || !latOk {
			skippedBadCoords++
			continue
		}

		// Validate coordinates are in SF area (roughly)
		if lat < 37.6 || lat > 37.9 || lng < -122.6 || lng > -122.3 {
			skippedBadCoords++
			continue
		}

		sf := SlimFeature{
			G: "P", // Point
		}

		if addr, ok := f.Properties["ADDRESS"].(string); ok {
			sf.Ad = addr
		}
		if legend, ok := f.Properties["LEGEND"].(string); ok {
			sf.Lg = legend
		}
		if detail, ok := f.Properties["SITEDETAIL"].(string); ok {
			sf.Dt = detail
		}
		if length, ok := f.Properties["SPACELENGTH"].(float64); ok {
			l := int(length)
			sf.Sl = &l
		}

		x, y := latLngToWorld(lat, lng)
		sf.C = encodePoint(x, y)

		output.Features = append(output.Features, sf)
	}

	if skippedBadCoords > 0 {
		fmt.Printf("    Skipped %d blue zones with invalid/out-of-bounds coordinates\n", skippedBadCoords)
	}

	return output, nil
}

// ExtractRPPZones extracts RPP zone convex hulls for spatial lookups.
// Used to tag street sweeping segments with their containing zone.
func ExtractRPPZones(input *fetch.GeoJSON) ([]RPPZone, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Group by zone and collect points
	zones := make(map[string]*ZoneData)
	skippedBadCoords := 0
	invalidHrLimits := 0

	for _, f := range input.Features {
		props := f.Properties
		var featureZones []string
		for _, field := range []string{"RPPAREA1", "RPPAREA2", "RPPAREA3"} {
			if zone, ok := props[field].(string); ok {
				zone = strings.TrimSpace(zone)
				if zone != "" && zone != " " && zone != "None" {
					featureZones = append(featureZones, zone)
				}
			}
		}

		for _, zone := range featureZones {
			if _, ok := zones[zone]; !ok {
				hrLimit := 2 // Default
				if hl, ok := props["HRLIMIT"].(float64); ok {
					hrLimit = int(hl)
					// Validate hour limit is reasonable (1-8 hours typical)
					if hrLimit < 1 || hrLimit > 24 {
						invalidHrLimits++
						hrLimit = 2 // Reset to default
					}
				}
				zones[zone] = &ZoneData{
					Points: make([]Point, 0),
					Props: map[string]interface{}{
						"zone":    zone,
						"hrLimit": hrLimit,
					},
				}
			}

			zd := zones[zone]
			if f.Geometry.Type == "LineString" {
				if coords, ok := f.Geometry.Coordinates.([]interface{}); ok {
					for _, c := range coords {
						if pt, ok := c.([]interface{}); ok && len(pt) >= 2 {
							lng, lngOk := toFloat64Safe(pt[0])
							lat, latOk := toFloat64Safe(pt[1])
							if !lngOk || !latOk {
								skippedBadCoords++
								continue
							}
							// Validate coordinates are in SF area
							if lat < 37.6 || lat > 37.9 || lng < -122.6 || lng > -122.3 {
								skippedBadCoords++
								continue
							}
							zd.Points = append(zd.Points, Point{Lng: lng, Lat: lat})
						}
					}
				}
			}
		}
	}

	// Build convex hulls
	result := make([]RPPZone, 0, len(zones))
	zonesWithFewPoints := 0
	for _, zd := range zones {
		hull := convexHull(zd.Points)
		if len(hull) < 3 {
			zonesWithFewPoints++
			continue
		}
		result = append(result, RPPZone{
			Zone:    zd.Props["zone"].(string),
			HrLimit: zd.Props["hrLimit"].(int),
			Hull:    hull,
		})
	}

	// Log validation issues if any
	if skippedBadCoords > 0 {
		fmt.Printf("    Skipped %d coordinates with invalid/out-of-bounds values\n", skippedBadCoords)
	}
	if invalidHrLimits > 0 {
		fmt.Printf("    Reset %d invalid hour limits to default (2)\n", invalidHrLimits)
	}
	if zonesWithFewPoints > 0 {
		fmt.Printf("    Skipped %d zones with insufficient points for hull\n", zonesWithFewPoints)
	}

	return result, nil
}

// ProcessRPPZonesSlim aggregates RPP zones to slim polygon format
func ProcessRPPZonesSlim(input *fetch.GeoJSON) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Group by zone and compute convex hulls (same logic as before)
	zones := make(map[string]*ZoneData)
	skippedBadCoords := 0

	for _, f := range input.Features {
		props := f.Properties
		var featureZones []string
		for _, field := range []string{"RPPAREA1", "RPPAREA2", "RPPAREA3"} {
			if zone, ok := props[field].(string); ok {
				zone = strings.TrimSpace(zone)
				if zone != "" && zone != " " && zone != "None" {
					featureZones = append(featureZones, zone)
				}
			}
		}

		for _, zone := range featureZones {
			if _, ok := zones[zone]; !ok {
				hrLimit := 2 // Default
				if hl, ok := props["HRLIMIT"].(float64); ok {
					hrLimit = int(hl)
					// Validate hour limit
					if hrLimit < 1 || hrLimit > 24 {
						hrLimit = 2
					}
				}
				zones[zone] = &ZoneData{
					Points: make([]Point, 0),
					Props: map[string]interface{}{
						"zone":    zone,
						"hrLimit": hrLimit,
					},
				}
			}

			zd := zones[zone]
			if f.Geometry.Type == "LineString" {
				if coords, ok := f.Geometry.Coordinates.([]interface{}); ok {
					for _, c := range coords {
						if pt, ok := c.([]interface{}); ok && len(pt) >= 2 {
							lng, lngOk := toFloat64Safe(pt[0])
							lat, latOk := toFloat64Safe(pt[1])
							if !lngOk || !latOk {
								skippedBadCoords++
								continue
							}
							// Validate SF area bounds
							if lat < 37.6 || lat > 37.9 || lng < -122.6 || lng > -122.3 {
								skippedBadCoords++
								continue
							}
							zd.Points = append(zd.Points, Point{Lng: lng, Lat: lat})
						}
					}
				}
			}
		}
	}

	output := &ProcessedLayer{
		Features: make([]SlimFeature, 0, len(zones)),
	}

	for _, zd := range zones {
		hull := convexHull(zd.Points)
		if len(hull) < 3 {
			continue
		}

		// Build polygon ring in world coords
		ring := make([][]float64, 0, len(hull)+1)
		for _, p := range hull {
			x, y := latLngToWorld(p.Lat, p.Lng)
			ring = append(ring, []float64{x, y})
		}
		// Close the ring
		x, y := latLngToWorld(hull[0].Lat, hull[0].Lng)
		ring = append(ring, []float64{x, y})

		hrLimit := zd.Props["hrLimit"].(int)
		sf := SlimFeature{
			G:  "Y", // Polygon
			C:  encodePolygonRing(ring),
			Z:  zd.Props["zone"].(string),
			Hr: &hrLimit,
		}

		output.Features = append(output.Features, sf)
	}

	if skippedBadCoords > 0 {
		fmt.Printf("    Skipped %d coordinates with invalid/out-of-bounds values\n", skippedBadCoords)
	}

	return output, nil
}

// reduceLineStringCoords reduces precision of LineString coordinates
func reduceLineStringCoords(coords interface{}) [][]float64 {
	if coordList, ok := coords.([]interface{}); ok {
		result := make([][]float64, 0, len(coordList))
		for _, c := range coordList {
			if pt, ok := c.([]interface{}); ok && len(pt) >= 2 {
				lng := toFloat64(pt[0])
				lat := toFloat64(pt[1])
				result = append(result, []float64{roundCoord(lng), roundCoord(lat)})
			}
		}
		return result
	}
	return nil
}

// extractHour extracts hour value from various formats (string int, float, int)
func extractHour(v interface{}) int {
	switch val := v.(type) {
	case string:
		// Try parsing as integer first
		if h, err := strconv.Atoi(val); err == nil && h >= 0 && h <= 24 {
			return h
		}
		// Try parsing as time string (e.g., "9AM")
		mins := parseTimeToMinutes(val)
		if mins >= 0 {
			return mins / 60
		}
	case float64:
		if val >= 0 && val <= 24 {
			return int(val)
		}
	case int:
		if val >= 0 && val <= 24 {
			return val
		}
	}
	return -1
}

// parseDayIndex converts day name to index (0=Sunday, 6=Saturday)
func parseDayIndex(day string) (int, bool) {
	day = strings.ToLower(strings.TrimSpace(day))
	// Handle 3-letter abbreviations
	if len(day) > 3 {
		day = day[:3]
	}
	if idx, ok := dayIndex[day]; ok {
		return idx, true
	}
	return 0, false
}

// parseTimeToMinutes converts time string to minutes since midnight
// Handles formats: "9AM", "0930", "9:30"
func parseTimeToMinutes(timeStr string) int {
	timeStr = strings.ToUpper(strings.TrimSpace(timeStr))

	// Format: "9AM" or "12PM"
	if match := timeAMPM.FindStringSubmatch(timeStr); match != nil {
		hour, _ := strconv.Atoi(match[1])
		meridiem := match[2]

		if hour < 1 || hour > 12 {
			return -1
		}

		if meridiem == "PM" && hour != 12 {
			hour += 12
		}
		if meridiem == "AM" && hour == 12 {
			hour = 0
		}

		return hour * 60
	}

	// Format: "0930" or "930"
	if match := timeHHMM.FindStringSubmatch(timeStr); match != nil {
		num, _ := strconv.Atoi(match[1])
		var hours, minutes int
		if num < 100 {
			hours = num
			minutes = 0
		} else {
			hours = num / 100
			minutes = num % 100
		}

		if hours > 23 || minutes > 59 {
			return -1
		}

		return hours*60 + minutes
	}

	// Format: "9:30" or "09:30"
	if match := timeColons.FindStringSubmatch(timeStr); match != nil {
		hours, _ := strconv.Atoi(match[1])
		minutes, _ := strconv.Atoi(match[2])

		if hours > 23 || minutes > 59 {
			return -1
		}

		return hours*60 + minutes
	}

	return -1
}

// roundCoord rounds a coordinate to 6 decimal places (~0.1m precision)
func roundCoord(coord float64) float64 {
	return math.Round(coord*1000000) / 1000000
}

// latLngToWorld converts lat/lng to Web Mercator world coordinates (0-256 at zoom 0)
// Returns [x, y] where x is derived from longitude and y from latitude
func latLngToWorld(lat, lng float64) (float64, float64) {
	x := (lng + 180) / 360 * 256
	latRad := lat * math.Pi / 180
	y := (1 - math.Log(math.Tan(latRad)+1/math.Cos(latRad))/math.Pi) / 2 * 256
	return x, y
}

// roundWorld rounds world coordinate to 6 decimal places
// At zoom 18, 1 pixel = 256/2^18 ≈ 0.000001, so 6 decimals gives sub-pixel precision
func roundWorld(coord float64) float64 {
	return math.Round(coord*1000000) / 1000000
}

// latLngCoordsToWorld converts a slice of [lng, lat] coords to [x, y] world coords
func latLngCoordsToWorld(coords [][]float64) [][]float64 {
	result := make([][]float64, len(coords))
	for i, c := range coords {
		x, y := latLngToWorld(c[1], c[0]) // c is [lng, lat], function wants (lat, lng)
		result[i] = []float64{x, y}       // No rounding - we'll preserve full precision
	}
	return result
}

// encodeCoords encodes a slice of [x, y] world coords as base64 little-endian int32 pairs
// Uses quantization with fixed origin and scale for SF area (see quantization constants)
// Output is a compact binary representation: x0,y0,x1,y1,... as int32 pairs (8 bytes per point)
func encodeCoords(coords [][]float64) string {
	buf := make([]byte, len(coords)*8) // 2 int32s per coord = 8 bytes
	for i, c := range coords {
		ix := int32((c[0] - quantOriginX) * quantScale)
		iy := int32((c[1] - quantOriginY) * quantScale)
		binary.LittleEndian.PutUint32(buf[i*8:], uint32(ix))
		binary.LittleEndian.PutUint32(buf[i*8+4:], uint32(iy))
	}
	return base64.StdEncoding.EncodeToString(buf)
}

// encodePoint encodes a single [x, y] point as base64 int32 pair
func encodePoint(x, y float64) string {
	buf := make([]byte, 8)
	ix := int32((x - quantOriginX) * quantScale)
	iy := int32((y - quantOriginY) * quantScale)
	binary.LittleEndian.PutUint32(buf[0:], uint32(ix))
	binary.LittleEndian.PutUint32(buf[4:], uint32(iy))
	return base64.StdEncoding.EncodeToString(buf)
}

// encodePolygonRing encodes a polygon ring (closed linestring) as base64
func encodePolygonRing(ring [][]float64) string {
	return encodeCoords(ring)
}

// toFloat64 converts interface{} to float64
// Returns (value, ok) where ok is false if conversion failed
func toFloat64Safe(v interface{}) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case string:
		f, err := strconv.ParseFloat(n, 64)
		return f, err == nil
	default:
		return 0, false
	}
}

// toFloat64 converts interface{} to float64 (legacy, returns 0 on failure)
func toFloat64(v interface{}) float64 {
	f, _ := toFloat64Safe(v)
	return f
}

// BasemapFeature is a slim feature for the basemap layer
// Coordinates are base64-encoded little-endian int32 pairs, quantized from world coords
type BasemapFeature struct {
	C string `json:"c"`           // base64-encoded int32 quantized coords
	T int    `json:"t,omitempty"` // type: roads=1-6 (tier), parks/water don't need it
	N string `json:"n,omitempty"` // name (for labels)
}

// BasemapOutput is the output format for the basemap
// Version 3: int32 quantized coords + SF land polygon for fill-invert coastline
type BasemapOutput struct {
	Version int              `json:"v"`
	Roads   []BasemapFeature `json:"r"`           // road linestrings
	Parks   []BasemapFeature `json:"p,omitempty"` // park polygons
	Water   []BasemapFeature `json:"w,omitempty"` // water polygons/coastlines
	Land    string           `json:"land"`        // SF land polygon for fill-invert (int32 quantized)
}

// Quantization parameters for SF area
// World coords for SF are roughly x: [40.3, 41.4], y: [98.4, 99.4]
// We use an origin of (40.0, 98.0) and scale of 2^24 (~16M) to fit in int32
// This gives sub-millimeter precision which is far more than needed
const (
	quantOriginX = 40.0
	quantOriginY = 98.0
	quantScale   = float64(1 << 24) // 16,777,216
)

// GetSFLandPolygon returns a simplified polygon of the SF peninsula
// Used for fill-invert coastline rendering: fill canvas with water, draw land on top
// Coordinates are simplified to ~50 points for the visible SF area
func GetSFLandPolygon() string {
	// Simplified SF peninsula boundary (lat, lng pairs)
	// Traced from OSM coastline, simplified to key points
	// Covers visible area plus small buffer
	sfBoundary := [][]float64{
		// Start at NW corner (Presidio area), go clockwise
		{-122.530, 37.810}, // NW - Ocean Beach north
		{-122.510, 37.820}, // Presidio coast
		{-122.485, 37.830}, // Golden Gate
		{-122.475, 37.832}, // Fort Point
		{-122.460, 37.830}, // Crissy Field
		{-122.440, 37.810}, // Marina
		{-122.420, 37.808}, // Fort Mason
		{-122.405, 37.808}, // Aquatic Park
		{-122.395, 37.807}, // Fisherman's Wharf
		{-122.380, 37.808}, // Pier 39
		{-122.360, 37.810}, // Embarcadero N
		// Treasure Island / Yerba Buena Island (bump out east)
		{-122.355, 37.805}, // Bay Bridge approach
		{-122.365, 37.802}, // YBI west
		{-122.355, 37.800}, // YBI south
		{-122.348, 37.805}, // YBI east
		{-122.355, 37.812}, // Between YBI and TI
		{-122.375, 37.818}, // TI west
		{-122.372, 37.827}, // TI north
		{-122.358, 37.825}, // TI NE
		{-122.350, 37.818}, // TI east
		{-122.355, 37.810}, // TI SE, back towards SF
		// Back to SF waterfront
		{-122.375, 37.798}, // Bay Bridge SF side
		{-122.385, 37.792}, // Ferry Building area
		{-122.388, 37.785}, // South Beach
		{-122.390, 37.775}, // AT&T Park area
		{-122.385, 37.765}, // Mission Bay
		{-122.380, 37.750}, // Potrero coast
		{-122.375, 37.735}, // Hunters Point N
		{-122.370, 37.720}, // Hunters Point
		{-122.380, 37.710}, // Candlestick
		{-122.400, 37.705}, // SE corner
		{-122.470, 37.705}, // Southern border (Daly City area)
		{-122.505, 37.710}, // SW area
		{-122.510, 37.720}, // Lake Merced area
		{-122.505, 37.735}, // Ocean Beach S
		{-122.510, 37.760}, // Ocean Beach mid
		{-122.515, 37.780}, // Ocean Beach N
		{-122.520, 37.795}, // Lands End
		{-122.530, 37.810}, // Close polygon
	}

	// Convert to world coords and encode
	worldCoords := make([][]float64, len(sfBoundary))
	for i, coord := range sfBoundary {
		x, y := latLngToWorld(coord[1], coord[0]) // (lat, lng)
		worldCoords[i] = []float64{x, y}
	}

	return encodeCoords(worldCoords)
}

// Highway type to numeric tier mapping (lower = more important = rendered thicker)
var highwayTier = map[string]int{
	"motorway":       1,
	"motorway_link":  1,
	"trunk":          2,
	"trunk_link":     2,
	"primary":        3,
	"primary_link":   3,
	"secondary":      4,
	"secondary_link": 4,
	"tertiary":       5,
	"tertiary_link":  5,
	"residential":    6,
	"unclassified":   6,
	"living_street":  6,
}

// SF bounding box for filtering (excludes Marin, East Bay, etc.)
// Roads entirely outside this box are filtered out
const (
	sfMinLat = 37.705 // South of SF (Daly City border)
	sfMaxLat = 37.835 // Just north of Golden Gate Bridge
	sfMinLng = -122.52 // West of Ocean Beach
	sfMaxLng = -122.34 // East of Treasure Island
)

// isInSFBounds checks if a geometry has at least one point within SF bounds
// This keeps roads that touch SF but filters out roads entirely in Marin/East Bay
func isInSFBounds(geometry []fetch.OSMNode) bool {
	for _, node := range geometry {
		if node.Lat >= sfMinLat && node.Lat <= sfMaxLat &&
			node.Lon >= sfMinLng && node.Lon <= sfMaxLng {
			return true
		}
	}
	return false
}

// ProcessOSMBasemap converts Overpass response to slim basemap format
// Returns roads, parks, and water features separately
// Coordinates are encoded as int32 quantized values (50% smaller than float64)
// Roads outside SF bounds (e.g., Marin, East Bay) are filtered out
func ProcessOSMBasemap(input *fetch.OverpassResponse) (roads, parks, water []BasemapFeature, err error) {
	if input == nil {
		return nil, nil, nil, fmt.Errorf("nil input")
	}

	roads = make([]BasemapFeature, 0)
	parks = make([]BasemapFeature, 0)
	water = make([]BasemapFeature, 0)

	for _, elem := range input.Elements {
		if len(elem.Geometry) < 2 {
			continue
		}

		// Extract coordinates and convert to world coords
		coords := make([][]float64, len(elem.Geometry))
		for i, node := range elem.Geometry {
			x, y := latLngToWorld(node.Lat, node.Lon)
			coords[i] = []float64{x, y}
		}

		// Encode as int32 quantized binary (50% smaller than float64)
		encodedCoords := encodeCoords(coords)

		// Classify by tags
		if highway := elem.Tags["highway"]; highway != "" {
			// Filter out roads entirely outside SF bounds (e.g., Marin headlands)
			if !isInSFBounds(elem.Geometry) {
				continue
			}
			// Road
			tier, ok := highwayTier[highway]
			if !ok {
				tier = 6
			}
			feature := BasemapFeature{C: encodedCoords, T: tier}
			if name := elem.Tags["name"]; name != "" && tier <= 4 {
				feature.N = name
			}
			roads = append(roads, feature)
		} else if elem.Tags["leisure"] == "park" || elem.Tags["landuse"] == "recreation_ground" {
			// Park
			feature := BasemapFeature{C: encodedCoords}
			if name := elem.Tags["name"]; name != "" {
				feature.N = name
			}
			parks = append(parks, feature)
		} else if elem.Tags["natural"] == "water" || elem.Tags["natural"] == "bay" ||
			elem.Tags["waterway"] == "riverbank" {
			// Water bodies (skip coastlines - we use the land polygon instead)
			water = append(water, BasemapFeature{C: encodedCoords})
		}
	}

	return roads, parks, water, nil
}
