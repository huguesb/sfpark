package process

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/sfpark-perf/internal/fetch"
)

// Point represents a 2D point
type Point struct {
	Lng float64
	Lat float64
}

// ZoneData holds accumulated data for a single RPP zone
type ZoneData struct {
	Points       []Point
	Props        map[string]interface{}
	SegmentCount int
}

// ProcessRPPZones aggregates street segments into zone convex hull polygons
//
// The raw data contains ~6,400 individual street segments with RPP zone info.
// This function:
// 1. Groups segments by zone (RPPAREA1, RPPAREA2, RPPAREA3)
// 2. Collects all coordinate points for each zone
// 3. Computes convex hull polygon for each zone
// 4. Returns ~30-50 zone polygons instead of 6,400+ segments
//
// This reduces data size by ~95% while preserving zone boundary visualization.
func ProcessRPPZones(input *fetch.GeoJSON) (*ProcessedGeoJSON, error) {
	if input == nil {
		return nil, fmt.Errorf("nil input")
	}

	// Group features by zone
	zones := make(map[string]*ZoneData)

	for _, f := range input.Features {
		props := f.Properties

		// Collect all zones for this feature
		var featureZones []string
		for _, field := range []string{"RPPAREA1", "RPPAREA2", "RPPAREA3"} {
			if zone, ok := props[field].(string); ok {
				zone = strings.TrimSpace(zone)
				if zone != "" && zone != " " && zone != "None" {
					featureZones = append(featureZones, zone)
				}
			}
		}

		// Add this feature's points to all its zones
		for _, zone := range featureZones {
			if _, ok := zones[zone]; !ok {
				zones[zone] = &ZoneData{
					Points: make([]Point, 0),
					Props: map[string]interface{}{
						"zone":       zone,
						"regulation": props["REGULATION"],
						"days":       props["DAYS"],
						"hours":      props["HOURS"],
						"hrLimit":    props["HRLIMIT"],
						"fromTime":   props["FROM_TIME"],
						"toTime":     props["TO_TIME"],
						"exceptions": props["EXCEPTIONS"],
					},
					SegmentCount: 0,
				}
			}

			zd := zones[zone]
			zd.SegmentCount++

			// Extract points from LineString geometry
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

	// Create convex hull polygon for each zone
	output := &ProcessedGeoJSON{
		Type:     "FeatureCollection",
		Features: make([]ProcessedFeature, 0, len(zones)),
	}

	for zoneName, zd := range zones {
		hull := convexHull(zd.Points)

		if len(hull) < 3 {
			continue // Can't form a polygon
		}

		// Build polygon coordinates (closing the ring)
		ring := make([][]float64, 0, len(hull)+1)
		for _, p := range hull {
			ring = append(ring, []float64{roundCoord(p.Lng), roundCoord(p.Lat)})
		}
		// Close the ring
		ring = append(ring, []float64{roundCoord(hull[0].Lng), roundCoord(hull[0].Lat)})

		zd.Props["segmentCount"] = zd.SegmentCount

		output.Features = append(output.Features, ProcessedFeature{
			Type: "Feature",
			Geometry: ProcessedGeometry{
				Type:        "Polygon",
				Coordinates: [][][]float64{ring},
			},
			Properties: zd.Props,
		})

		_ = zoneName // Used for debugging if needed
	}

	return output, nil
}

// convexHull computes the convex hull of a set of points using Graham scan
func convexHull(points []Point) []Point {
	if len(points) < 3 {
		return points
	}

	// Remove duplicates
	seen := make(map[string]bool)
	unique := make([]Point, 0, len(points))
	for _, p := range points {
		key := fmt.Sprintf("%.6f,%.6f", p.Lng, p.Lat)
		if !seen[key] {
			seen[key] = true
			unique = append(unique, p)
		}
	}
	points = unique

	if len(points) < 3 {
		return points
	}

	// Find the point with lowest lat (bottom-most), tie-break with lowest lng
	startIdx := 0
	for i, p := range points {
		if p.Lat < points[startIdx].Lat ||
			(p.Lat == points[startIdx].Lat && p.Lng < points[startIdx].Lng) {
			startIdx = i
		}
	}
	start := points[startIdx]

	// Sort points by polar angle with respect to start point
	other := make([]Point, 0, len(points)-1)
	for i, p := range points {
		if i != startIdx {
			other = append(other, p)
		}
	}

	sort.Slice(other, func(i, j int) bool {
		angleI := math.Atan2(other[i].Lat-start.Lat, other[i].Lng-start.Lng)
		angleJ := math.Atan2(other[j].Lat-start.Lat, other[j].Lng-start.Lng)
		if angleI != angleJ {
			return angleI < angleJ
		}
		// Same angle: closer point first
		distI := math.Hypot(other[i].Lng-start.Lng, other[i].Lat-start.Lat)
		distJ := math.Hypot(other[j].Lng-start.Lng, other[j].Lat-start.Lat)
		return distI < distJ
	})

	// Graham scan
	hull := []Point{start}

	for _, p := range other {
		// Remove points that make a right turn (or are collinear)
		for len(hull) > 1 && crossProduct(hull[len(hull)-2], hull[len(hull)-1], p) <= 0 {
			hull = hull[:len(hull)-1]
		}
		hull = append(hull, p)
	}

	return hull
}

// crossProduct calculates (a->b) x (a->c)
// >0: left turn, <0: right turn, 0: collinear
func crossProduct(o, a, b Point) float64 {
	return (a.Lng-o.Lng)*(b.Lat-o.Lat) - (a.Lat-o.Lat)*(b.Lng-o.Lng)
}
