package process

import (
	"fmt"
	"math"
	"sort"
	"strings"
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

// RPPZone represents an RPP zone with its convex hull boundary
type RPPZone struct {
	Zone    string
	HrLimit int
	Hull    []Point
}

// pointInPolygon checks if a point is inside a polygon using ray casting
func pointInPolygon(p Point, polygon []Point) bool {
	if len(polygon) < 3 {
		return false
	}

	n := len(polygon)
	inside := false

	j := n - 1
	for i := 0; i < n; i++ {
		pi := polygon[i]
		pj := polygon[j]

		// Check if the ray from p going right crosses edge (pj, pi)
		if (pi.Lat > p.Lat) != (pj.Lat > p.Lat) {
			// Calculate x-coordinate of intersection
			slope := (pj.Lng - pi.Lng) / (pj.Lat - pi.Lat)
			xIntersect := pi.Lng + slope*(p.Lat-pi.Lat)
			if p.Lng < xIntersect {
				inside = !inside
			}
		}
		j = i
	}

	return inside
}

// lineFullyInPolygon checks if ALL points of a line are inside a polygon
func lineFullyInPolygon(line []Point, polygon []Point) bool {
	for _, p := range line {
		if !pointInPolygon(p, polygon) {
			return false
		}
	}
	return true
}

// FindContainingZones finds ALL RPP zones that fully contain the given line segment.
// Returns comma-separated zone letters and the minimum hour limit among all zones.
// Returns empty string if not in any zone.
func FindContainingZones(line []Point, zones []RPPZone) (string, int) {
	var matchedZones []string
	minHrLimit := 999

	for _, zone := range zones {
		if lineFullyInPolygon(line, zone.Hull) {
			matchedZones = append(matchedZones, zone.Zone)
			if zone.HrLimit < minHrLimit {
				minHrLimit = zone.HrLimit
			}
		}
	}

	if len(matchedZones) == 0 {
		return "", 0
	}

	// Sort for consistent output
	sort.Strings(matchedZones)
	return strings.Join(matchedZones, ","), minHrLimit
}
