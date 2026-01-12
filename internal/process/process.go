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
	"encoding/json"
	"fmt"
	"log"
	"math"
	"regexp"
	"sort"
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
	D int   `json:"d"` // dayIndex (0=Sun, 6=Sat, 7=Holiday)
	S int   `json:"s"` // startMin (minutes since midnight)
	E int   `json:"e"` // endMin
	W uint8 `json:"-"` // weeks bitmask: bit 0=week1, bit 1=week2, etc. (0 or 0x1f = every week)
	H bool  `json:"-"` // true if schedule continues on holidays (not suspended)
}

// MarshalJSON custom marshaler to convert W bitmask to string and H to int
func (s Schedule) MarshalJSON() ([]byte, error) {
	type scheduleJSON struct {
		D int    `json:"d"`
		S int    `json:"s"`
		E int    `json:"e"`
		W string `json:"w,omitempty"`
		H int    `json:"h,omitempty"` // 1 if continues on holidays, omitted if suspended
	}
	out := scheduleJSON{D: s.D, S: s.S, E: s.E}
	if s.W != 0 && s.W != 0x1f {
		// Convert bitmask to string "10101" etc.
		w := make([]byte, 5)
		for i := 0; i < 5; i++ {
			if s.W&(1<<i) != 0 {
				w[i] = '1'
			} else {
				w[i] = '0'
			}
		}
		out.W = string(w)
	}
	if s.H {
		out.H = 1
	}
	return json.Marshal(out)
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

// mergeWeekPatterns ORs two week bitmasks together.
// 0 means "every week", so result is 0 if either input is 0.
func mergeWeekPatterns(a, b uint8) uint8 {
	if a == 0 || b == 0 {
		return 0 // Either is "every week" -> result is every week
	}
	result := a | b
	if result == 0x1f { // All 5 bits set = every week
		return 0
	}
	return result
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

		// Week pattern as bitmask (bit 0=week1, bit 1=week2, etc.)
		var weekPattern uint8
		for i := 0; i < 5; i++ {
			key := fmt.Sprintf("week%d", i+1)
			if val, ok := f.Properties[key].(string); ok && val == "1" {
				weekPattern |= 1 << i
			}
		}
		// 0x1f (all bits) or 0 both mean "every week" - normalize to 0
		if weekPattern == 0x1f {
			weekPattern = 0
		}

		// Holidays flag: "1" means schedule continues on holidays (not suspended)
		continuesOnHoliday := false
		if val, ok := f.Properties["holidays"].(string); ok && val == "1" {
			continuesOnHoliday = true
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

		// Create schedule (include week pattern and holiday flag)
		schedule := Schedule{D: dayIdx, S: startMin, E: endMin, W: weekPattern, H: continuesOnHoliday}

		// Check if we already have a feature with these coords + side
		if existing, ok := byCoords[mergeKey]; ok {
			// Look for existing schedule with same day and time
			merged := false
			for i, sc := range existing.Sc {
				if sc.D == schedule.D && sc.S == schedule.S && sc.E == schedule.E {
					// Same day/time: merge week patterns and holiday flags (OR them together)
					existing.Sc[i].W = mergeWeekPatterns(sc.W, schedule.W)
					existing.Sc[i].H = existing.Sc[i].H || schedule.H
					merged = true
					break
				}
			}
			if !merged {
				existing.Sc = append(existing.Sc, schedule)
			}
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

	// Build output
	features := make([]MergedStreetFeature, 0, len(orderedKeys))
	for _, key := range orderedKeys {
		features = append(features, *byCoords[key])
	}

	// Sort features by encoded coords for reproducible output (API order may vary)
	sort.Slice(features, func(i, j int) bool {
		if features[i].C != features[j].C {
			return features[i].C < features[j].C
		}
		return features[i].Sd < features[j].Sd
	})

	// Build coord->index map after sorting
	coordToIndex := make(map[string]int)
	for i, mf := range features {
		key := mf.C + "|" + mf.Sd
		coordToIndex[key] = i
	}

	// Sort schedules by day, then by week pattern for each feature
	for i := range features {
		sort.Slice(features[i].Sc, func(a, b int) bool {
			if features[i].Sc[a].D != features[i].Sc[b].D {
				return features[i].Sc[a].D < features[i].Sc[b].D
			}
			// Same day: sort by week pattern (empty = every week comes first)
			return features[i].Sc[a].W < features[i].Sc[b].W
		})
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

	// Sort by zone name for reproducible output
	sort.Slice(result, func(i, j int) bool {
		return result[i].Zone < result[j].Zone
	})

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

	// Sort by zone name for reproducible output
	sort.Slice(output.Features, func(i, j int) bool {
		return output.Features[i].Z < output.Features[j].Z
	})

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
//
// IMPORTANT: This formula must match the JavaScript version in ViewportController.js
// Go:  y = (1 - log(tan(lat) + sec(lat)) / π) / 2 * 256
// JS:  y = (0.5 - log((1 + sin) / (1 - sin)) / (4π)) * 256
//
// These are mathematically equivalent via identity: (1+sin)/(1-sin) = (tan+sec)²
// For SF City Hall (37.7792, -122.4183), both yield: x ≈ 40.989, y ≈ 98.94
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
// Version 5: multiple land polygons (SF mainland + TI/YBI) from OSM boundary
type BasemapOutput struct {
	Version int              `json:"v"`
	Roads   []BasemapFeature `json:"r"`           // road linestrings
	Parks   []BasemapFeature `json:"p,omitempty"` // park polygons
	Water   []BasemapFeature `json:"w,omitempty"` // water polygons/coastlines
	Land    []string         `json:"land"`        // SF land polygons for fill-invert (int32 quantized)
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

// ProcessTIGERBoundary converts Census TIGER GeoJSON to encoded land polygons
func ProcessTIGERBoundary(input *fetch.TIGERResponse) ([]string, error) {
	if input == nil || len(input.Features) == 0 {
		return nil, fmt.Errorf("no TIGER features")
	}

	var result []string

	for _, feature := range input.Features {
		geomType := feature.Geometry.Type

		if geomType == "MultiPolygon" {
			// Parse [[[lng,lat], ...], ...] for each polygon
			var multiPoly [][][][]float64
			if err := json.Unmarshal(feature.Geometry.Coordinates, &multiPoly); err != nil {
				return nil, fmt.Errorf("failed to parse MultiPolygon: %w", err)
			}

			for i, poly := range multiPoly {
				if len(poly) == 0 || len(poly[0]) < 3 {
					continue
				}
				// Use outer ring only (first ring)
				ring := poly[0]
				log.Printf("  Polygon %d: %d coordinates", i, len(ring))

				// Convert [lng, lat] to world coords
				worldCoords := make([][]float64, len(ring))
				for j, coord := range ring {
					lng, lat := coord[0], coord[1]
					x, y := latLngToWorld(lat, lng)
					worldCoords[j] = []float64{x, y}
				}

				encoded := encodeCoords(worldCoords)
				result = append(result, encoded)
			}
		} else if geomType == "Polygon" {
			var poly [][][]float64
			if err := json.Unmarshal(feature.Geometry.Coordinates, &poly); err != nil {
				return nil, fmt.Errorf("failed to parse Polygon: %w", err)
			}

			if len(poly) > 0 && len(poly[0]) >= 3 {
				ring := poly[0]
				log.Printf("  Polygon: %d coordinates", len(ring))

				worldCoords := make([][]float64, len(ring))
				for j, coord := range ring {
					lng, lat := coord[0], coord[1]
					x, y := latLngToWorld(lat, lng)
					worldCoords[j] = []float64{x, y}
				}

				encoded := encodeCoords(worldCoords)
				result = append(result, encoded)
			}
		}
	}

	if len(result) == 0 {
		return nil, fmt.Errorf("no valid polygons in TIGER data")
	}

	return result, nil
}

// SF coastline bounding box - filter out elements outside this
const (
	sfCoastMinLat = 37.65 // Just south of Fort Funston
	sfCoastMaxLat = 37.85 // Just north of Golden Gate
	sfCoastMinLon = -122.55
	sfCoastMaxLon = -122.33
)

// ProcessOSMCoastline converts OSM coastline data to SF land polygons
// Returns encoded polygons: [0] = SF mainland, [1] = TI/YBI (if present)
// The mainland polygon is assembled from open coastline ways and closed with the southern county border
func ProcessOSMCoastline(input *fetch.OverpassResponse) ([]string, error) {
	if input == nil || len(input.Elements) == 0 {
		return nil, fmt.Errorf("no coastline elements")
	}

	// Separate closed ways (islands) from open ways (mainland coastline)
	// Filter to SF bounds only
	var closedWays [][]fetch.OSMNode
	var openWays [][]fetch.OSMNode

	for _, elem := range input.Elements {
		if elem.Type != "way" || len(elem.Geometry) < 2 {
			continue
		}

		geom := elem.Geometry

		// Check if any node is within SF bounds
		inBounds := false
		for _, n := range geom {
			if n.Lat >= sfCoastMinLat && n.Lat <= sfCoastMaxLat &&
				n.Lon >= sfCoastMinLon && n.Lon <= sfCoastMaxLon {
				inBounds = true
				break
			}
		}
		if !inBounds {
			continue // Skip ways entirely outside SF
		}

		// Check if closed (start == end)
		if nodesEqual(geom[0], geom[len(geom)-1]) {
			closedWays = append(closedWays, geom)
		} else {
			openWays = append(openWays, geom)
		}
	}

	log.Printf("  Coastline: %d open ways, %d closed ways", len(openWays), len(closedWays))

	// Assemble open ways into connected chains
	chains := assembleChains(openWays)
	log.Printf("  Assembled %d chains from open ways", len(chains))

	// Find the main SF coastline chain (largest chain with lat range covering most of SF)
	var mainChain []fetch.OSMNode
	var mainMinLat, mainMaxLat float64

	// Log all chains for debugging
	for i, chain := range chains {
		var minLat, maxLat float64 = 90, -90
		var minLon, maxLon float64 = 180, -180
		for _, n := range chain {
			if n.Lat < minLat {
				minLat = n.Lat
			}
			if n.Lat > maxLat {
				maxLat = n.Lat
			}
			if n.Lon < minLon {
				minLon = n.Lon
			}
			if n.Lon > maxLon {
				maxLon = n.Lon
			}
		}
		log.Printf("    Chain %d: %d nodes, lat [%.4f, %.4f], lon [%.4f, %.4f]",
			i, len(chain), minLat, maxLat, minLon, maxLon)

		// Main coastline should:
		// - Span from around Fort Funston (37.66) to Financial District (37.81)
		// - Be the largest such chain
		if len(chain) > len(mainChain) && maxLat-minLat > 0.1 && minLat < 37.72 && maxLat > 37.78 {
			mainChain = chain
			mainMinLat = minLat
			mainMaxLat = maxLat
		}
	}

	if mainChain == nil {
		return nil, fmt.Errorf("could not find main SF coastline chain")
	}

	log.Printf("  Main chain: %d nodes, lat range [%.4f, %.4f]",
		len(mainChain), mainMinLat, mainMaxLat)

	// Close the main chain with the southern county border
	// The southern border is roughly at lat 37.708, connecting the two endpoints
	closedMainland := closeWithSouthernBorder(mainChain)
	log.Printf("  Closed mainland polygon: %d nodes", len(closedMainland))

	// Find TI/YBI (largest closed polygon in the right location)
	var tiYbi []fetch.OSMNode
	for _, closed := range closedWays {
		if len(closed) < 100 { // TI/YBI should have many nodes
			continue
		}
		// Check if it's in the TI/YBI area (lon around -122.37, lat around 37.82)
		var avgLon, avgLat float64
		for _, n := range closed {
			avgLon += n.Lon
			avgLat += n.Lat
		}
		avgLon /= float64(len(closed))
		avgLat /= float64(len(closed))

		if avgLon > -122.40 && avgLon < -122.35 && avgLat > 37.80 && avgLat < 37.84 {
			tiYbi = closed
			break
		}
	}

	// Encode polygons
	var result []string

	// Simplification epsilon in degrees (~22 meters, good balance of detail vs size)
	const simplifyEpsilon = 0.0002

	// Encode mainland - simplify, ensure clockwise winding for canvas fill
	mainland := ensureClockwise(closedMainland)
	simplifiedMainland := douglasPeucker(mainland, simplifyEpsilon)
	log.Printf("  Simplified mainland: %d -> %d points (%.1f%% reduction)",
		len(mainland), len(simplifiedMainland),
		100*(1-float64(len(simplifiedMainland))/float64(len(mainland))))

	worldCoords := make([][]float64, len(simplifiedMainland))
	for i, n := range simplifiedMainland {
		x, y := latLngToWorld(n.Lat, n.Lon)
		worldCoords[i] = []float64{x, y}
	}
	result = append(result, encodeCoords(worldCoords))

	// Encode TI/YBI if found
	if tiYbi != nil {
		island := ensureClockwise(tiYbi)
		simplifiedIsland := douglasPeucker(island, simplifyEpsilon)
		log.Printf("  Simplified TI/YBI: %d -> %d points (%.1f%% reduction)",
			len(island), len(simplifiedIsland),
			100*(1-float64(len(simplifiedIsland))/float64(len(island))))

		islandCoords := make([][]float64, len(simplifiedIsland))
		for i, n := range simplifiedIsland {
			x, y := latLngToWorld(n.Lat, n.Lon)
			islandCoords[i] = []float64{x, y}
		}
		result = append(result, encodeCoords(islandCoords))
	}

	return result, nil
}

// assembleChains connects open ways into connected chains by matching endpoints
func assembleChains(ways [][]fetch.OSMNode) [][]fetch.OSMNode {
	if len(ways) == 0 {
		return nil
	}

	// Build endpoint index for fast lookup
	type wayEnd struct {
		wayIdx int
		isEnd  bool // true = end of way, false = start of way
	}
	endpointIndex := make(map[string][]wayEnd)

	nodeKey := func(n fetch.OSMNode) string {
		return fmt.Sprintf("%.5f,%.5f", n.Lon, n.Lat)
	}

	for i, way := range ways {
		if len(way) < 2 {
			continue
		}
		startKey := nodeKey(way[0])
		endKey := nodeKey(way[len(way)-1])
		endpointIndex[startKey] = append(endpointIndex[startKey], wayEnd{i, false})
		endpointIndex[endKey] = append(endpointIndex[endKey], wayEnd{i, true})
	}

	used := make(map[int]bool)
	var chains [][]fetch.OSMNode

	for startIdx := 0; startIdx < len(ways); startIdx++ {
		if used[startIdx] || len(ways[startIdx]) < 2 {
			continue
		}

		chain := append([]fetch.OSMNode{}, ways[startIdx]...)
		used[startIdx] = true

		// Extend chain in both directions
		changed := true
		for changed {
			changed = false

			// Try to extend from chain end
			endKey := nodeKey(chain[len(chain)-1])
			for _, we := range endpointIndex[endKey] {
				if used[we.wayIdx] {
					continue
				}
				way := ways[we.wayIdx]
				if we.isEnd {
					// Their end matches our end, reverse and append
					chain = append(chain, reverseNodes(way[:len(way)-1])...)
				} else {
					// Their start matches our end, append without first node
					chain = append(chain, way[1:]...)
				}
				used[we.wayIdx] = true
				changed = true
				break
			}

			if changed {
				continue
			}

			// Try to extend from chain start
			startKey := nodeKey(chain[0])
			for _, we := range endpointIndex[startKey] {
				if used[we.wayIdx] {
					continue
				}
				way := ways[we.wayIdx]
				if we.isEnd {
					// Their end matches our start, prepend
					chain = append(way[:len(way)-1], chain...)
				} else {
					// Their start matches our start, reverse and prepend
					chain = append(reverseNodes(way)[1:], chain...)
				}
				used[we.wayIdx] = true
				changed = true
				break
			}
		}

		if len(chain) >= 10 { // Only keep significant chains
			chains = append(chains, chain)
		}
	}

	return chains
}

// closeWithSouthernBorder closes an open coastline polygon by connecting endpoints
// with the southern county border (approximately lat 37.708)
func closeWithSouthernBorder(chain []fetch.OSMNode) []fetch.OSMNode {
	if len(chain) < 3 {
		return chain
	}

	start := chain[0]
	end := chain[len(chain)-1]

	// The southern county border runs roughly from (-122.38, 37.708) to (-122.50, 37.708)
	// We'll connect our endpoints through this border
	const borderLat = 37.708

	result := append([]fetch.OSMNode{}, chain...)

	// If endpoints are already close, just close directly
	dist := math.Sqrt(math.Pow(start.Lat-end.Lat, 2) + math.Pow(start.Lon-end.Lon, 2))
	if dist < 0.01 {
		result = append(result, start)
		return result
	}

	// Add intermediate points along the southern border to create a smooth closure
	// Go from end point down to border, across, then up to start point
	if end.Lat > borderLat {
		// Add point directly south of end
		result = append(result, fetch.OSMNode{Lat: borderLat, Lon: end.Lon})
	}

	// Add point directly south of start
	if start.Lat > borderLat {
		result = append(result, fetch.OSMNode{Lat: borderLat, Lon: start.Lon})
	}

	// Close the polygon
	result = append(result, start)

	return result
}

// ensureClockwise ensures polygon has clockwise winding order for canvas fill
func ensureClockwise(nodes []fetch.OSMNode) []fetch.OSMNode {
	area := signedArea(nodes)
	if area > 0 {
		// Counterclockwise, need to reverse
		return reverseNodes(nodes)
	}
	return nodes
}

// isFarallonIslands returns true if polygon is the Farallon Islands (far west of SF)
func isFarallonIslands(nodes []fetch.OSMNode) bool {
	if len(nodes) == 0 {
		return false
	}
	// Farallons are around lon -123.0 to -123.1, SF is around -122.3 to -122.5
	for _, n := range nodes {
		if n.Lon > -122.9 {
			return false // Has points east of Farallons, not them
		}
	}
	return true
}

// assemblePolygons connects way segments into closed polygons
func assemblePolygons(ways [][]fetch.OSMNode) [][]fetch.OSMNode {
	if len(ways) == 0 {
		return nil
	}

	// Each way that's already closed is its own polygon
	var polygons [][]fetch.OSMNode
	var openWays [][]fetch.OSMNode

	for _, way := range ways {
		if len(way) < 2 {
			continue
		}
		// Check if way is closed (first == last) - use tolerance for floating point
		if nodesEqual(way[0], way[len(way)-1]) {
			polygons = append(polygons, way)
		} else {
			openWays = append(openWays, way)
		}
	}

	// Try to connect open ways into closed polygons
	for len(openWays) > 0 {
		current := openWays[0]
		openWays = openWays[1:]
		changed := true

		for changed {
			changed = false
			for i := 0; i < len(openWays); i++ {
				candidate := openWays[i]

				// Try to connect: current end -> candidate start
				if nodesEqual(current[len(current)-1], candidate[0]) {
					current = append(current, candidate[1:]...)
					openWays = append(openWays[:i], openWays[i+1:]...)
					changed = true
					break
				}
				// Try to connect: current end -> candidate end (reverse candidate)
				if nodesEqual(current[len(current)-1], candidate[len(candidate)-1]) {
					current = append(current, reverseNodes(candidate[:len(candidate)-1])...)
					openWays = append(openWays[:i], openWays[i+1:]...)
					changed = true
					break
				}
				// Try to connect: candidate end -> current start
				if nodesEqual(candidate[len(candidate)-1], current[0]) {
					current = append(candidate, current[1:]...)
					openWays = append(openWays[:i], openWays[i+1:]...)
					changed = true
					break
				}
				// Try to connect: candidate start -> current start (reverse candidate)
				if nodesEqual(candidate[0], current[0]) {
					current = append(reverseNodes(candidate), current[1:]...)
					openWays = append(openWays[:i], openWays[i+1:]...)
					changed = true
					break
				}
			}
		}

		// Check if we closed the polygon
		if len(current) >= 3 && nodesEqual(current[0], current[len(current)-1]) {
			polygons = append(polygons, current)
		} else if len(current) >= 3 {
			// Force close if almost closed (within ~100m)
			dist := math.Sqrt(math.Pow(current[0].Lat-current[len(current)-1].Lat, 2) +
				math.Pow(current[0].Lon-current[len(current)-1].Lon, 2))
			if dist < 0.001 {
				current = append(current, current[0])
				polygons = append(polygons, current)
			}
		}
	}

	return polygons
}

func nodesEqual(a, b fetch.OSMNode) bool {
	return math.Abs(a.Lat-b.Lat) < 0.000001 && math.Abs(a.Lon-b.Lon) < 0.000001
}

func reverseNodes(nodes []fetch.OSMNode) []fetch.OSMNode {
	result := make([]fetch.OSMNode, len(nodes))
	for i, n := range nodes {
		result[len(nodes)-1-i] = n
	}
	return result
}

// signedArea calculates the signed area of a polygon using the shoelace formula
// Positive = counterclockwise, Negative = clockwise
func signedArea(nodes []fetch.OSMNode) float64 {
	if len(nodes) < 3 {
		return 0
	}
	var area float64
	for i := 0; i < len(nodes); i++ {
		j := (i + 1) % len(nodes)
		area += nodes[i].Lon * nodes[j].Lat
		area -= nodes[j].Lon * nodes[i].Lat
	}
	return area / 2
}

// douglasPeucker simplifies a polygon using the Douglas-Peucker algorithm
func douglasPeucker(points []fetch.OSMNode, epsilon float64) []fetch.OSMNode {
	if len(points) <= 2 {
		return points
	}

	// Find point with max distance from line between first and last
	maxDist := 0.0
	maxIdx := 0

	first := points[0]
	last := points[len(points)-1]

	for i := 1; i < len(points)-1; i++ {
		dist := perpendicularDistance(points[i], first, last)
		if dist > maxDist {
			maxDist = dist
			maxIdx = i
		}
	}

	// If max distance > epsilon, recursively simplify
	if maxDist > epsilon {
		left := douglasPeucker(points[:maxIdx+1], epsilon)
		right := douglasPeucker(points[maxIdx:], epsilon)
		return append(left[:len(left)-1], right...)
	}

	// Below threshold: return just endpoints
	return []fetch.OSMNode{first, last}
}

// perpendicularDistance calculates distance from point to line segment
func perpendicularDistance(point, lineStart, lineEnd fetch.OSMNode) float64 {
	dx := lineEnd.Lon - lineStart.Lon
	dy := lineEnd.Lat - lineStart.Lat

	// Line length squared
	lenSq := dx*dx + dy*dy
	if lenSq == 0 {
		// Start and end are the same point
		return math.Sqrt(math.Pow(point.Lon-lineStart.Lon, 2) + math.Pow(point.Lat-lineStart.Lat, 2))
	}

	// Project point onto line, clamped to segment
	t := math.Max(0, math.Min(1, ((point.Lon-lineStart.Lon)*dx+(point.Lat-lineStart.Lat)*dy)/lenSq))
	projLon := lineStart.Lon + t*dx
	projLat := lineStart.Lat + t*dy

	return math.Sqrt(math.Pow(point.Lon-projLon, 2) + math.Pow(point.Lat-projLat, 2))
}
