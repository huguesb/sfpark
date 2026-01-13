package fetch

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// BenchmarkFetchWithCache benchmarks cached fetching with simulated server
func BenchmarkFetchWithCache(b *testing.B) {
	// Create a test server that returns realistic-sized GeoJSON
	sampleData := generateSampleGeoJSON(1000) // 1000 features
	etag := `"bench-etag"`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	tmpDir := b.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_, err := f.fetchWithCache(server.URL, "bench-resource")
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkFetchWithCacheConditional benchmarks conditional fetching with ETags
func BenchmarkFetchWithCacheConditional(b *testing.B) {
	sampleData := generateSampleGeoJSON(1000)
	etag := `"abc123"`

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Check If-None-Match header
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	tmpDir := b.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	// Prime the cache
	f.fetchWithCache(server.URL, "conditional-resource")

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Subsequent requests get 304 and use cached data
		_, err := f.fetchWithCache(server.URL, "conditional-resource")
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkJSONUnmarshal benchmarks JSON parsing of GeoJSON
func BenchmarkJSONUnmarshal(b *testing.B) {
	sampleData := generateSampleGeoJSON(1000)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		var gj GeoJSON
		if err := jsonUnmarshal(sampleData, &gj); err != nil {
			b.Fatal(err)
		}
	}
}

// generateSampleGeoJSON creates realistic GeoJSON data for benchmarking
func generateSampleGeoJSON(numFeatures int) []byte {
	// Generate a GeoJSON FeatureCollection with LineString features
	features := ""
	for i := 0; i < numFeatures; i++ {
		if i > 0 {
			features += ","
		}
		// Each feature has ~50 coordinate pairs (like street sweeping data)
		coords := ""
		for j := 0; j < 50; j++ {
			if j > 0 {
				coords += ","
			}
			lng := -122.4 + float64(j)*0.0001
			lat := 37.75 + float64(i%100)*0.001
			coords += fmt.Sprintf("[%.6f,%.6f]", lng, lat)
		}
		features += fmt.Sprintf(`{
			"type": "Feature",
			"properties": {
				"weekday": "Monday",
				"fullname": "Test Street %d",
				"fromhour": "08:00",
				"tohour": "10:00",
				"side": "N",
				"week1": "Yes",
				"week2": "No",
				"week3": "Yes",
				"week4": "No"
			},
			"geometry": {
				"type": "LineString",
				"coordinates": [%s]
			}
		}`, i, coords)
	}

	return []byte(fmt.Sprintf(`{
		"type": "FeatureCollection",
		"features": [%s]
	}`, features))
}

// jsonUnmarshal is a helper for benchmarking (imported from encoding/json)
func jsonUnmarshal(data []byte, v interface{}) error {
	return json.Unmarshal(data, v)
}

// TestETagCachingBasic tests basic ETag request/response handling via fetchWithCache
func TestETagCachingBasic(t *testing.T) {
	sampleData := []byte(`{"type":"FeatureCollection","features":[]}`)
	etag := `"test-etag-123"`
	requestCount := 0

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	tmpDir := t.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	// First request - should get full data
	body1, err := f.fetchWithCache(server.URL, "etag-test")
	if err != nil {
		t.Fatalf("First fetch failed: %v", err)
	}
	if string(body1) != string(sampleData) {
		t.Fatalf("Expected data %q, got %q", sampleData, body1)
	}
	if requestCount != 1 {
		t.Fatalf("Expected 1 request, got %d", requestCount)
	}

	// Second request - should get 304 and use cached data
	body2, err := f.fetchWithCache(server.URL, "etag-test")
	if err != nil {
		t.Fatalf("Second fetch failed: %v", err)
	}
	if string(body2) != string(sampleData) {
		t.Fatalf("Expected cached data %q, got %q", sampleData, body2)
	}
	if requestCount != 2 {
		t.Fatalf("Expected 2 requests, got %d", requestCount)
	}
}

// TestFetchWithCacheRobust tests the full robust caching system with SHA256 validation
func TestFetchWithCacheRobust(t *testing.T) {
	sampleData := []byte(`{"type":"FeatureCollection","features":[{"type":"Feature"}]}`)
	etag := `"robust-test-etag"`
	requestCount := 0

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	// Use a temp directory for cache
	tmpDir := t.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	// First fetch - should get full data and cache it
	body1, err := f.fetchWithCache(server.URL, "test-resource")
	if err != nil {
		t.Fatalf("First fetch failed: %v", err)
	}
	if string(body1) != string(sampleData) {
		t.Fatalf("Expected %q, got %q", sampleData, body1)
	}
	if requestCount != 1 {
		t.Fatalf("Expected 1 request, got %d", requestCount)
	}

	// Verify cache metadata was written
	meta, err := f.loadMetadata()
	if err != nil {
		t.Fatalf("Failed to load metadata: %v", err)
	}
	entry, ok := meta.Entries["test-resource"]
	if !ok {
		t.Fatal("Expected cache entry for test-resource")
	}
	if entry.ETag != etag {
		t.Fatalf("Expected ETag %q, got %q", etag, entry.ETag)
	}
	expectedHash := computeSHA256(sampleData)
	if entry.SHA256 != expectedHash {
		t.Fatalf("Expected SHA256 %q, got %q", expectedHash, entry.SHA256)
	}

	// Second fetch - should use cache and get 304
	body2, err := f.fetchWithCache(server.URL, "test-resource")
	if err != nil {
		t.Fatalf("Second fetch failed: %v", err)
	}
	if string(body2) != string(sampleData) {
		t.Fatalf("Expected cached data %q, got %q", sampleData, body2)
	}
	if requestCount != 2 {
		t.Fatalf("Expected 2 requests, got %d", requestCount)
	}
}

// TestFetchWithCacheCorruption tests cache recovery when file is corrupted
func TestFetchWithCacheCorruption(t *testing.T) {
	sampleData := []byte(`{"valid":"json"}`)
	etag := `"corruption-test-etag"`
	requestCount := 0

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		// Never return 304 - always provide fresh data
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	tmpDir := t.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	// First fetch to populate cache
	_, err := f.fetchWithCache(server.URL, "corrupt-test")
	if err != nil {
		t.Fatalf("First fetch failed: %v", err)
	}
	if requestCount != 1 {
		t.Fatalf("Expected 1 request, got %d", requestCount)
	}

	// Corrupt the cached file
	cachePath := filepath.Join(tmpDir, "corrupt-test.json")
	if err := os.WriteFile(cachePath, []byte("corrupted!"), 0644); err != nil {
		t.Fatalf("Failed to corrupt cache: %v", err)
	}

	// Next fetch should detect corruption via SHA256 mismatch and do full fetch
	body, err := f.fetchWithCache(server.URL, "corrupt-test")
	if err != nil {
		t.Fatalf("Fetch after corruption failed: %v", err)
	}
	if string(body) != string(sampleData) {
		t.Fatalf("Expected fresh data %q, got %q", sampleData, body)
	}
	// Should have made a new request (no If-None-Match since cache was invalid)
	if requestCount != 2 {
		t.Fatalf("Expected 2 requests after corruption, got %d", requestCount)
	}
}

// TestFetchWithCacheMissingFile tests cache recovery when file is deleted
func TestFetchWithCacheMissingFile(t *testing.T) {
	sampleData := []byte(`{"missing":"file"}`)
	etag := `"missing-test-etag"`
	requestCount := 0

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		w.Write(sampleData)
	}))
	defer server.Close()

	tmpDir := t.TempDir()
	f := &Fetcher{
		client:   &http.Client{Timeout: 30 * time.Second},
		cacheDir: tmpDir,
	}

	// First fetch to populate cache
	_, err := f.fetchWithCache(server.URL, "missing-test")
	if err != nil {
		t.Fatalf("First fetch failed: %v", err)
	}

	// Delete the cached file but keep metadata
	cachePath := filepath.Join(tmpDir, "missing-test.json")
	if err := os.Remove(cachePath); err != nil {
		t.Fatalf("Failed to delete cache: %v", err)
	}

	// Next fetch should detect missing file and do full fetch
	body, err := f.fetchWithCache(server.URL, "missing-test")
	if err != nil {
		t.Fatalf("Fetch after deletion failed: %v", err)
	}
	if string(body) != string(sampleData) {
		t.Fatalf("Expected fresh data %q, got %q", sampleData, body)
	}
	if requestCount != 2 {
		t.Fatalf("Expected 2 requests after deletion, got %d", requestCount)
	}
}
