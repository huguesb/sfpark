package process

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"math/rand"
	"testing"
)

// Synthetic data generators that mimic real SF data characteristics

// generateSFPoint generates a random point within SF bounds
func generateSFPoint(rng *rand.Rand) Point {
	// SF bounds: lat 37.7-37.82, lng -122.52 to -122.36
	return Point{
		Lat: 37.7 + rng.Float64()*0.12,
		Lng: -122.52 + rng.Float64()*0.16,
	}
}

// generateStreetSegment generates a line segment with realistic point count
func generateStreetSegment(rng *rand.Rand, numPoints int) []Point {
	// Start point
	start := generateSFPoint(rng)
	points := make([]Point, numPoints)
	points[0] = start

	// Generate a somewhat linear path (like a street)
	dx := (rng.Float64() - 0.5) * 0.001 // Small delta per point
	dy := (rng.Float64() - 0.5) * 0.001

	for i := 1; i < numPoints; i++ {
		// Add some noise to make it realistic
		points[i] = Point{
			Lat: points[i-1].Lat + dy + (rng.Float64()-0.5)*0.0001,
			Lng: points[i-1].Lng + dx + (rng.Float64()-0.5)*0.0001,
		}
	}
	return points
}

// generateConvexPolygon generates a convex polygon with n vertices
func generateConvexPolygon(rng *rand.Rand, n int, center Point, radius float64) []Point {
	points := make([]Point, n)
	for i := 0; i < n; i++ {
		angle := 2 * math.Pi * float64(i) / float64(n)
		// Add some noise to radius
		r := radius * (0.8 + rng.Float64()*0.4)
		points[i] = Point{
			Lat: center.Lat + r*math.Sin(angle),
			Lng: center.Lng + r*math.Cos(angle),
		}
	}
	return points
}

// generateRPPZones generates realistic RPP zones (like SF's ~40 zones)
// Uses NewRPPZone to automatically compute bounding boxes
func generateRPPZones(rng *rand.Rand, numZones int) []RPPZone {
	zones := make([]RPPZone, numZones)
	for i := 0; i < numZones; i++ {
		center := generateSFPoint(rng)
		// Zone hulls typically have 10-20 vertices
		hullSize := 10 + rng.Intn(10)
		// Zone radius ~0.01 degrees (~1km)
		radius := 0.005 + rng.Float64()*0.01

		zones[i] = NewRPPZone(
			string(rune('A'+i%26)),
			1+rng.Intn(4),
			generateConvexPolygon(rng, hullSize, center, radius),
		)
	}
	return zones
}

// generateRPPZonesNoBBox generates zones WITHOUT bounding boxes for comparison
func generateRPPZonesNoBBox(rng *rand.Rand, numZones int) []RPPZone {
	zones := make([]RPPZone, numZones)
	for i := 0; i < numZones; i++ {
		center := generateSFPoint(rng)
		hullSize := 10 + rng.Intn(10)
		radius := 0.005 + rng.Float64()*0.01

		// Manually create without bbox (for benchmark comparison)
		zones[i] = RPPZone{
			Zone:    string(rune('A' + i%26)),
			HrLimit: 1 + rng.Intn(4),
			Hull:    generateConvexPolygon(rng, hullSize, center, radius),
		}
	}
	return zones
}

// BenchmarkFindContainingZonesNoBBox benchmarks without bounding box pre-filtering
func BenchmarkFindContainingZonesNoBBox(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Generate zones WITHOUT bboxes to measure baseline
	zones := generateRPPZonesNoBBox(rng, 40)
	segments := make([][]Point, 1000)
	for i := range segments {
		segments[i] = generateStreetSegment(rng, 50)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		seg := segments[i%len(segments)]
		FindContainingZones(seg, zones)
	}
}

// BenchmarkFindContainingZonesWithBBox benchmarks with bounding box pre-filtering
func BenchmarkFindContainingZonesWithBBox(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Generate zones WITH bboxes (automatic via NewRPPZone)
	zones := generateRPPZones(rng, 40)
	segments := make([][]Point, 1000)
	for i := range segments {
		segments[i] = generateStreetSegment(rng, 50)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		seg := segments[i%len(segments)]
		FindContainingZones(seg, zones)
	}
}

// BenchmarkFindContainingZonesFullDataset simulates full dataset processing
func BenchmarkFindContainingZonesFullDataset(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Uses NewRPPZone which automatically computes bboxes
	zones := generateRPPZones(rng, 40)
	numSegments := 38000 // Real SF dataset size
	segments := make([][]Point, numSegments)
	for i := range segments {
		segments[i] = generateStreetSegment(rng, 50)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, seg := range segments {
			FindContainingZones(seg, zones)
		}
	}
}

// BenchmarkPointInPolygon benchmarks the core ray-casting algorithm
func BenchmarkPointInPolygon(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Generate a polygon with typical hull size
	center := generateSFPoint(rng)
	polygon := generateConvexPolygon(rng, 15, center, 0.01)
	testPoint := center // Point inside

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		pointInPolygon(testPoint, polygon)
	}
}

// BenchmarkConvexHull benchmarks hull computation
func BenchmarkConvexHull(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Generate points like zone boundary data (scattered street points)
	points := make([]Point, 5000)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		convexHull(points)
	}
}

// BenchmarkConvexHullDedupString benchmarks old string-based deduplication
func BenchmarkConvexHullDedupString(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	points := make([]Point, 5000)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		seen := make(map[string]bool)
		for _, p := range points {
			key := fmt.Sprintf("%.6f,%.6f", p.Lng, p.Lat)
			seen[key] = true
		}
	}
}

// BenchmarkConvexHullDedupNumeric benchmarks new numeric key deduplication
func BenchmarkConvexHullDedupNumeric(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	points := make([]Point, 5000)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		seen := make(map[uint64]bool, len(points))
		for _, p := range points {
			key := pointKey(p)
			seen[key] = true
		}
	}
}

// BenchmarkCoordinateEncoding benchmarks base64 coordinate encoding
func BenchmarkCoordinateEncoding(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Generate world coordinates (like after lat/lng conversion)
	coords := make([][]float64, 50)
	for i := range coords {
		coords[i] = []float64{
			40.0 + rng.Float64()*1.0, // x in world coords
			98.0 + rng.Float64()*1.0, // y in world coords
		}
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		encodeCoords(coords)
	}
}

// BenchmarkLatLngToWorld benchmarks coordinate transformation
func BenchmarkLatLngToWorld(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	points := make([]Point, 50)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, p := range points {
			latLngToWorld(p.Lat, p.Lng)
		}
	}
}

// BenchmarkMergeKeyGeneration benchmarks the string key generation for merging
func BenchmarkMergeKeyGeneration(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	// Pre-generate encoded coordinates (like they'd be in real code)
	encodedCoords := make([]string, 1000)
	for i := range encodedCoords {
		coords := make([][]float64, 50)
		for j := range coords {
			coords[j] = []float64{
				40.0 + rng.Float64()*1.0,
				98.0 + rng.Float64()*1.0,
			}
		}
		encodedCoords[i] = encodeCoords(coords)
	}
	sides := []string{"N", "S", "E", "W"}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ec := encodedCoords[i%len(encodedCoords)]
		side := sides[i%len(sides)]
		_ = ec + "|" + side // Merge key generation
	}
}

// BenchmarkStringFormatting benchmarks fmt.Sprintf for coordinate keys
func BenchmarkStringFormatting(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	points := make([]Point, 1000)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		p := points[i%len(points)]
		_ = fmt.Sprintf("%.6f,%.6f", p.Lng, p.Lat)
	}
}

// BenchmarkNumericHashing benchmarks an alternative numeric key approach
func BenchmarkNumericHashing(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	points := make([]Point, 1000)
	for i := range points {
		points[i] = generateSFPoint(rng)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		p := points[i%len(points)]
		// Quantize to 6 decimal places and combine into uint64
		lng := uint64(math.Round(p.Lng*1e6)) + 180000000
		lat := uint64(math.Round(p.Lat*1e6)) + 90000000
		_ = (lng << 32) | lat
	}
}

// Benchmark comparison: current vs optimized coordinate encoding

// encodeCoordsFast is a potentially faster version using direct buffer writes
func encodeCoordsFast(coords [][]float64) string {
	buf := make([]byte, len(coords)*16)
	for i, c := range coords {
		binary.LittleEndian.PutUint64(buf[i*16:], math.Float64bits(c[0]))
		binary.LittleEndian.PutUint64(buf[i*16+8:], math.Float64bits(c[1]))
	}
	return base64.StdEncoding.EncodeToString(buf)
}

func BenchmarkCoordinateEncodingFast(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	coords := make([][]float64, 50)
	for i := range coords {
		coords[i] = []float64{
			40.0 + rng.Float64()*1.0,
			98.0 + rng.Float64()*1.0,
		}
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		encodeCoordsFast(coords)
	}
}

// Memory allocation benchmarks

func BenchmarkCoordinateEncodingAllocs(b *testing.B) {
	rng := rand.New(rand.NewSource(42))

	coords := make([][]float64, 50)
	for i := range coords {
		coords[i] = []float64{
			40.0 + rng.Float64()*1.0,
			98.0 + rng.Float64()*1.0,
		}
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		encodeCoords(coords)
	}
}

func BenchmarkStringFormattingAllocs(b *testing.B) {
	rng := rand.New(rand.NewSource(42))
	p := generateSFPoint(rng)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = fmt.Sprintf("%.6f,%.6f", p.Lng, p.Lat)
	}
}
