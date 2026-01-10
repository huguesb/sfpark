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
// Keys are "0" through "6" (Sunday-Saturday) and "n" for features with no day
type StreetSweepingByDay map[string][]SlimFeature

// SlimFeature is a flattened feature with geometry and properties as siblings
// No "type" fields, no "properties" wrapper - just the data we need
type SlimFeature struct {
	// Geometry - just type initial + coords
	G string      `json:"g"`           // "L" = LineString, "P" = Point, "Y" = Polygon
	C interface{} `json:"c"`           // coordinates

	// Street sweeping fields
	D  *int    `json:"d,omitempty"`  // dayIndex (0=Sun, 6=Sat)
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

// Legacy types for compatibility during transition
type ProcessedGeoJSON struct {
	Type     string             `json:"type"`
	Features []ProcessedFeature `json:"features"`
}

type ProcessedFeature struct {
	Type       string                 `json:"type"`
	Geometry   ProcessedGeometry      `json:"geometry"`
	Properties map[string]interface{} `json:"properties"`
}

type ProcessedGeometry struct {
	Type        string      `json:"type"`
	Coordinates interface{} `json:"coordinates"`
}

// Day name to index mapping (0=Sunday, 1=Monday, etc.)
var dayIndex = map[string]int{
	"sun": 0, "sunday": 0,
	"mon": 1, "monday": 1,
	"tue": 2, "tuesday": 2,
	"wed": 3, "wednesday": 3,
	"thu": 4, "thursday": 4,
	"fri": 5, "friday": 5,
	"sat": 6, "saturday": 6,
}

// Regex patterns for time parsing
var (
	timeAMPM   = regexp.MustCompile(`^(\d{1,2})(AM|PM)$`)
	timeHHMM   = regexp.MustCompile(`^(\d{3,4})$`)
	timeColons = regexp.MustCompile(`^(\d{1,2}):(\d{2})$`)
)

// ProcessStreetSweepingSlim transforms street sweeping data to slim format
func ProcessStreetSweepingSlim(input *fetch.GeoJSON) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedLayer{
		Features: make([]SlimFeature, 0, len(input.Features)),
	}

	for _, f := range input.Features {
		sf := SlimFeature{
			G: "L", // LineString
		}

		// Parse weekday to dayIndex
		if weekday, ok := f.Properties["weekday"].(string); ok {
			if idx, found := parseDayIndex(weekday); found {
				sf.D = &idx
			}
		}
		if sf.D == nil {
			if fullname, ok := f.Properties["fullname"].(string); ok {
				if idx, found := parseDayIndex(fullname); found {
					sf.D = &idx
				}
			}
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

		// Coordinates with reduced precision
		sf.C = reduceLineStringCoords(f.Geometry.Coordinates)

		output.Features = append(output.Features, sf)
	}

	return output, nil
}

// ProcessStreetSweepingByDay transforms street sweeping data into day-bucketed format.
// This enables fast client-side color calculation by allowing iteration over only
// the relevant days (today/tomorrow) instead of all 38K features.
//
// Output structure:
//
//	{
//	  "0": [...], // Sunday features
//	  "1": [...], // Monday features
//	  ...
//	  "6": [...], // Saturday features
//	  "n": [...]  // Features with no day info
//	}
func ProcessStreetSweepingByDay(input *fetch.GeoJSON) (StreetSweepingByDay, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Initialize buckets for each day (0-6) plus "n" for no-day
	output := make(StreetSweepingByDay)
	for i := 0; i <= 6; i++ {
		output[strconv.Itoa(i)] = make([]SlimFeature, 0)
	}
	output["n"] = make([]SlimFeature, 0)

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

		// Coordinates with reduced precision
		sf.C = reduceLineStringCoords(f.Geometry.Coordinates)

		output[dayKey] = append(output[dayKey], sf)
	}

	return output, nil
}

// ProcessParkingMetersSlim transforms parking meter data to slim format
func ProcessParkingMetersSlim(input []fetch.ParkingMeter) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedLayer{
		Features: make([]SlimFeature, 0, len(input)),
	}

	for _, m := range input {
		lng, err1 := strconv.ParseFloat(m.Longitude, 64)
		lat, err2 := strconv.ParseFloat(m.Latitude, 64)
		if err1 != nil || err2 != nil {
			continue
		}

		active := m.ActiveMeterFlag == "Y"
		sf := SlimFeature{
			G:  "P", // Point
			C:  []float64{roundCoord(lng), roundCoord(lat)},
			N:  m.StreetName,
			R:  m.Rates,
			A:  &active,
			Mt: m.MeterType,
		}

		output.Features = append(output.Features, sf)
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

	for _, f := range input.Features {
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

		// Point coordinates
		if coords, ok := f.Geometry.Coordinates.([]interface{}); ok && len(coords) >= 2 {
			lng := toFloat64(coords[0])
			lat := toFloat64(coords[1])
			sf.C = []float64{roundCoord(lng), roundCoord(lat)}
		}

		output.Features = append(output.Features, sf)
	}

	return output, nil
}

// ProcessRPPZonesSlim aggregates RPP zones to slim polygon format
func ProcessRPPZonesSlim(input *fetch.GeoJSON) (*ProcessedLayer, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Group by zone and compute convex hulls (same logic as before)
	zones := make(map[string]*ZoneData)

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
				hrLimit := 2
				if hl, ok := props["HRLIMIT"].(float64); ok {
					hrLimit = int(hl)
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
							lng := toFloat64(pt[0])
							lat := toFloat64(pt[1])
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

		// Build polygon ring
		ring := make([][]float64, 0, len(hull)+1)
		for _, p := range hull {
			ring = append(ring, []float64{roundCoord(p.Lng), roundCoord(p.Lat)})
		}
		ring = append(ring, []float64{roundCoord(hull[0].Lng), roundCoord(hull[0].Lat)})

		hrLimit := zd.Props["hrLimit"].(int)
		sf := SlimFeature{
			G:  "Y", // Polygon
			C:  [][][]float64{ring},
			Z:  zd.Props["zone"].(string),
			Hr: &hrLimit,
		}

		output.Features = append(output.Features, sf)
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

// ProcessStreetSweeping transforms street sweeping data (legacy GeoJSON format)
func ProcessStreetSweeping(input *fetch.GeoJSON) (*ProcessedGeoJSON, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedGeoJSON{
		Type:     "FeatureCollection",
		Features: make([]ProcessedFeature, 0, len(input.Features)),
	}

	for _, f := range input.Features {
		props := make(map[string]interface{})

		// Parse weekday to dayIndex
		// Raw data uses abbreviated names like "Tues" or full names like "Tuesday"
		if weekday, ok := f.Properties["weekday"].(string); ok {
			if idx, found := parseDayIndex(weekday); found {
				props["dayIndex"] = idx
			}
		}
		// Also check fullname field which has full day names
		if _, ok := props["dayIndex"]; !ok {
			if fullname, ok := f.Properties["fullname"].(string); ok {
				if idx, found := parseDayIndex(fullname); found {
					props["dayIndex"] = idx
				}
			}
		}

		// Parse fromhour to startMin (minutes since midnight)
		// Raw data has hours as string integers like "5", "12", "18"
		fromHour := extractHour(f.Properties["fromhour"])
		if fromHour >= 0 {
			props["startMin"] = fromHour * 60
		}

		// Parse tohour to endMin (minutes since midnight)
		toHour := extractHour(f.Properties["tohour"])
		if toHour >= 0 {
			props["endMin"] = toHour * 60
		}

		// Keep street name (try multiple field names)
		if name, ok := f.Properties["corridor"].(string); ok && name != "" {
			props["streetName"] = name
		} else if name, ok := f.Properties["street_name"].(string); ok && name != "" {
			props["streetName"] = name
		} else if name, ok := f.Properties["streetname"].(string); ok && name != "" {
			props["streetName"] = name
		}

		// Keep side (L/R)
		if side, ok := f.Properties["cnnrightleft"].(string); ok {
			props["side"] = side
		}

		// Process geometry with reduced precision
		geom := reduceGeometryPrecision(f.Geometry)

		output.Features = append(output.Features, ProcessedFeature{
			Type:       "Feature",
			Geometry:   geom,
			Properties: props,
		})
	}

	return output, nil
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

// ProcessParkingMeters transforms parking meter data from JSON to GeoJSON
func ProcessParkingMeters(input []fetch.ParkingMeter) (*ProcessedGeoJSON, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedGeoJSON{
		Type:     "FeatureCollection",
		Features: make([]ProcessedFeature, 0, len(input)),
	}

	for _, m := range input {
		// Parse coordinates
		lng, err1 := strconv.ParseFloat(m.Longitude, 64)
		lat, err2 := strconv.ParseFloat(m.Latitude, 64)
		if err1 != nil || err2 != nil {
			continue // Skip invalid coordinates
		}

		props := make(map[string]interface{})
		props["streetName"] = m.StreetName
		props["rates"] = m.Rates
		props["active"] = m.ActiveMeterFlag == "Y"
		props["meterType"] = m.MeterType

		geom := ProcessedGeometry{
			Type:        "Point",
			Coordinates: []float64{roundCoord(lng), roundCoord(lat)},
		}

		output.Features = append(output.Features, ProcessedFeature{
			Type:       "Feature",
			Geometry:   geom,
			Properties: props,
		})
	}

	return output, nil
}

// ProcessBlueZones transforms accessible parking data
func ProcessBlueZones(input *fetch.GeoJSON) (*ProcessedGeoJSON, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	output := &ProcessedGeoJSON{
		Type:     "FeatureCollection",
		Features: make([]ProcessedFeature, 0, len(input.Features)),
	}

	for _, f := range input.Features {
		props := make(map[string]interface{})

		// Keep essential fields
		if addr, ok := f.Properties["ADDRESS"].(string); ok {
			props["address"] = addr
		}
		if detail, ok := f.Properties["SITEDETAIL"].(string); ok {
			props["siteDetail"] = detail
		}
		if legend, ok := f.Properties["LEGEND"].(string); ok {
			props["legend"] = legend
		}
		if length, ok := f.Properties["SPACELENGTH"]; ok {
			props["spaceLength"] = length
		}
		if status, ok := f.Properties["STATUS_CODE"].(string); ok {
			props["statusCode"] = status
		}

		// Process geometry with reduced precision
		geom := reduceGeometryPrecision(f.Geometry)

		output.Features = append(output.Features, ProcessedFeature{
			Type:       "Feature",
			Geometry:   geom,
			Properties: props,
		})
	}

	return output, nil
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

// reduceGeometryPrecision reduces coordinate precision in geometry
func reduceGeometryPrecision(geom fetch.Geometry) ProcessedGeometry {
	output := ProcessedGeometry{Type: geom.Type}

	switch geom.Type {
	case "Point":
		if coords, ok := geom.Coordinates.([]interface{}); ok && len(coords) >= 2 {
			lng := toFloat64(coords[0])
			lat := toFloat64(coords[1])
			output.Coordinates = []float64{roundCoord(lng), roundCoord(lat)}
		}

	case "LineString":
		if coords, ok := geom.Coordinates.([]interface{}); ok {
			newCoords := make([][]float64, 0, len(coords))
			for _, c := range coords {
				if pt, ok := c.([]interface{}); ok && len(pt) >= 2 {
					lng := toFloat64(pt[0])
					lat := toFloat64(pt[1])
					newCoords = append(newCoords, []float64{roundCoord(lng), roundCoord(lat)})
				}
			}
			output.Coordinates = newCoords
		}

	case "Polygon":
		if rings, ok := geom.Coordinates.([]interface{}); ok {
			newRings := make([][][]float64, 0, len(rings))
			for _, ring := range rings {
				if coords, ok := ring.([]interface{}); ok {
					newRing := make([][]float64, 0, len(coords))
					for _, c := range coords {
						if pt, ok := c.([]interface{}); ok && len(pt) >= 2 {
							lng := toFloat64(pt[0])
							lat := toFloat64(pt[1])
							newRing = append(newRing, []float64{roundCoord(lng), roundCoord(lat)})
						}
					}
					newRings = append(newRings, newRing)
				}
			}
			output.Coordinates = newRings
		}

	default:
		output.Coordinates = geom.Coordinates
	}

	return output
}

// toFloat64 converts interface{} to float64
func toFloat64(v interface{}) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case float32:
		return float64(n)
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case string:
		f, _ := strconv.ParseFloat(n, 64)
		return f
	default:
		return 0
	}
}
