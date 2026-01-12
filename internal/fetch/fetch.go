// Package fetch handles parallel API fetching from DataSF and SFMTA.
package fetch

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// API endpoints
const (
	// DataSF endpoints
	StreetSweepingURL = "https://data.sfgov.org/resource/yhqp-riqs.geojson?$limit=50000"
	ParkingMetersURL  = "https://data.sfgov.org/resource/8vzz-qzz9.json?$limit=50000"

	// SFMTA ArcGIS endpoints
	ParkingRegulationsURL = "https://services.sfmta.com/arcgis/rest/services/Parking/parkingregulations_timelimited/MapServer/0/query?where=1=1&outFields=OBJECTID,RPPAREA1,RPPAREA2,RPPAREA3,REGULATION,DAYS,HOURS,HRLIMIT,FROM_TIME,TO_TIME,EXCEPTIONS&f=geojson&resultRecordCount=10000"
	BlueZonesURL          = "https://services.sfmta.com/arcgis/rest/services/Parking/parking/MapServer/1/query?where=1=1&outFields=*&f=geojson&resultRecordCount=5000"

	// Overpass API for OSM road data (SF bounding box)
	// Using Kumi mirror which is often more reliable than main
	OverpassURL = "https://overpass.kumi.systems/api/interpreter"
)

// GeoJSON types
type GeoJSON struct {
	Type     string    `json:"type"`
	Features []Feature `json:"features"`
}

type Feature struct {
	Type       string                 `json:"type"`
	Geometry   Geometry               `json:"geometry"`
	Properties map[string]interface{} `json:"properties"`
}

type Geometry struct {
	Type        string      `json:"type"`
	Coordinates interface{} `json:"coordinates"`
}

// ParkingMeter represents a raw parking meter record from DataSF
type ParkingMeter struct {
	StreetName      string `json:"street_name"`
	Rates           string `json:"rates"`
	ActiveMeterFlag string `json:"active_meter_flag"`
	MeterType       string `json:"meter_type"`
	Longitude       string `json:"longitude"`
	Latitude        string `json:"latitude"`
}

// OSM Overpass response types
type OverpassResponse struct {
	Elements []OSMElement `json:"elements"`
}

type OSMElement struct {
	Type     string            `json:"type"`
	ID       int64             `json:"id"`
	Tags     map[string]string `json:"tags,omitempty"`
	Geometry []OSMNode         `json:"geometry,omitempty"` // For ways with out geom
	Members  []OSMMember       `json:"members,omitempty"`  // For relations
}

type OSMMember struct {
	Type     string    `json:"type"`
	Ref      int64     `json:"ref"`
	Role     string    `json:"role"`
	Geometry []OSMNode `json:"geometry,omitempty"`
}

type OSMNode struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

// FetchResults holds all fetched data
type FetchResults struct {
	StreetSweeping     *GeoJSON
	ParkingMeters      []ParkingMeter
	ParkingRegulations *GeoJSON
	BlueZones          *GeoJSON
	Errors             []error
}

// Fetcher handles HTTP requests with timeout and retry
type Fetcher struct {
	client   *http.Client
	cacheDir string
	metaMu   sync.Mutex // Protects metadata file access
}

// cacheEntry stores metadata about a cached file for ETag validation
type cacheEntry struct {
	ETag   string `json:"etag"`   // ETag from server response
	SHA256 string `json:"sha256"` // SHA256 hash of cached file content
}

// cacheMetadata stores ETag/SHA256 pairs for all cached URLs
type cacheMetadata struct {
	Entries map[string]cacheEntry `json:"entries"`
}

// GenerationRecord tracks what inputs produced what output.
// Embedded in output JSON for self-describing builds - no separate cache needed.
type GenerationRecord struct {
	GitCommit   string            `json:"git_commit"`   // Git commit of the executable
	DataVersion int               `json:"data_version"` // Data format version
	InputHashes map[string]string `json:"input_hashes"` // name -> SHA256 of each input
}

// NewFetcher creates a new Fetcher with the given timeout
func NewFetcher(timeout time.Duration) *Fetcher {
	// Use .cache directory in current working directory
	cacheDir := ".cache"
	os.MkdirAll(cacheDir, 0755)

	return &Fetcher{
		client: &http.Client{
			Timeout: timeout,
		},
		cacheDir: cacheDir,
	}
}

// metadataPath returns the path to the cache metadata file
func (f *Fetcher) metadataPath() string {
	return filepath.Join(f.cacheDir, "metadata.json")
}

// loadMetadata loads cache metadata from disk
func (f *Fetcher) loadMetadata() (*cacheMetadata, error) {
	data, err := os.ReadFile(f.metadataPath())
	if err != nil {
		if os.IsNotExist(err) {
			return &cacheMetadata{Entries: make(map[string]cacheEntry)}, nil
		}
		return nil, err
	}

	var meta cacheMetadata
	if err := json.Unmarshal(data, &meta); err != nil {
		// Corrupted metadata - start fresh
		return &cacheMetadata{Entries: make(map[string]cacheEntry)}, nil
	}
	if meta.Entries == nil {
		meta.Entries = make(map[string]cacheEntry)
	}
	return &meta, nil
}

// saveMetadata saves cache metadata to disk
func (f *Fetcher) saveMetadata(meta *cacheMetadata) error {
	data, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(f.metadataPath(), data, 0644)
}

// OutputWithGeneration is the minimal structure needed to extract GenerationRecord from output JSON
type OutputWithGeneration struct {
	Gen *GenerationRecord `json:"g"`
}

// LoadGenerationFromOutput loads the GenerationRecord embedded in an output file
func LoadGenerationFromOutput(path string) *GenerationRecord {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var output OutputWithGeneration
	if err := json.Unmarshal(data, &output); err != nil {
		return nil
	}
	return output.Gen
}

// GetCurrentInputHashes returns the SHA256 hashes of all cached inputs
func (f *Fetcher) GetCurrentInputHashes() map[string]string {
	f.metaMu.Lock()
	defer f.metaMu.Unlock()

	meta, err := f.loadMetadata()
	if err != nil {
		return nil
	}

	hashes := make(map[string]string)
	for name, entry := range meta.Entries {
		hashes[name] = entry.SHA256
	}
	return hashes
}

// CheckETagsOnly performs conditional GET requests to check if any data has changed,
// WITHOUT loading or parsing the cached files. Returns true if all sources return 304.
// Uses GET with If-None-Match since some APIs (Socrata) don't support HEAD with ETags.
func (f *Fetcher) CheckETagsOnly() (allUnchanged bool, err error) {
	f.metaMu.Lock()
	meta, err := f.loadMetadata()
	f.metaMu.Unlock()
	if err != nil {
		return false, err
	}

	sources := []struct {
		name string
		url  string
	}{
		{"street-sweeping", StreetSweepingURL},
		{"parking-meters", ParkingMetersURL},
		{"parking-regulations", ParkingRegulationsURL},
		{"blue-zones", BlueZonesURL},
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	allMatch := true
	var firstErr error

	for _, src := range sources {
		entry, ok := meta.Entries[src.name]
		if !ok || entry.ETag == "" {
			return false, nil // No cached ETag, must fetch
		}

		wg.Add(1)
		go func(name, url, etag string) {
			defer wg.Done()

			// Use GET with If-None-Match (HEAD not supported by all APIs)
			req, err := http.NewRequest("GET", url, nil)
			if err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				allMatch = false
				mu.Unlock()
				return
			}
			req.Header.Set("If-None-Match", etag)

			resp, err := f.client.Do(req)
			if err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				allMatch = false
				mu.Unlock()
				return
			}
			// Close body immediately - we only care about status code
			resp.Body.Close()

			mu.Lock()
			if resp.StatusCode != http.StatusNotModified {
				allMatch = false
				log.Printf("  %s: data changed (status %d)", name, resp.StatusCode)
			} else {
				log.Printf("  %s: unchanged (304)", name)
			}
			mu.Unlock()
		}(src.name, src.url, entry.ETag)
	}

	wg.Wait()
	return allMatch && firstErr == nil, firstErr
}

// CanSkipGeneration checks if we can skip generation entirely.
// Returns true if: output file exists with valid embedded GenerationRecord,
// git commit and data version match, input hashes match cache, and all ETags return 304.
func (f *Fetcher) CanSkipGeneration(gitCommit string, dataVersion int, outputPath string) (bool, string) {
	// Load generation record embedded in output file
	prev := LoadGenerationFromOutput(outputPath)
	if prev == nil {
		return false, "no generation record in output file"
	}

	// Check git commit
	if prev.GitCommit != gitCommit {
		return false, fmt.Sprintf("git commit changed: %s -> %s", prev.GitCommit, gitCommit)
	}

	// Check data version
	if prev.DataVersion != dataVersion {
		return false, fmt.Sprintf("data version changed: %d -> %d", prev.DataVersion, dataVersion)
	}

	// Get current input hashes from cache
	currentHashes := f.GetCurrentInputHashes()
	if currentHashes == nil {
		return false, "could not load current input hashes"
	}

	// Check all inputs match what was used to generate the output
	if len(currentHashes) != len(prev.InputHashes) {
		return false, "input count changed"
	}
	for name, hash := range prev.InputHashes {
		if currentHashes[name] != hash {
			return false, fmt.Sprintf("input %s hash changed", name)
		}
	}

	// All local checks pass - now check ETags with servers
	log.Println("Checking if data sources have changed...")
	allUnchanged, err := f.CheckETagsOnly()
	if err != nil {
		return false, fmt.Sprintf("ETag check failed: %v", err)
	}
	if !allUnchanged {
		return false, "one or more data sources changed"
	}

	return true, "all inputs unchanged"
}

// ComputeFileHash computes SHA256 hash of a file
func ComputeFileHash(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return computeSHA256(data), nil
}

// computeSHA256 computes the SHA256 hash of data
func computeSHA256(data []byte) string {
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}

// validateCacheEntry checks if cached data matches the recorded hash
func (f *Fetcher) validateCacheEntry(name string, entry cacheEntry) ([]byte, bool) {
	data, err := f.readCache(name)
	if err != nil {
		return nil, false
	}

	actualHash := computeSHA256(data)
	if actualHash != entry.SHA256 {
		log.Printf("Cache validation failed for %s: hash mismatch", name)
		return nil, false
	}

	return data, true
}

// fetchWithCache performs a conditional fetch using ETag caching.
// Returns cached data on 304 Not Modified, or fetches fresh data.
// The cache is validated using SHA256 to detect corruption.
func (f *Fetcher) fetchWithCache(url, name string) ([]byte, error) {
	// Check cache state (lock to read consistently)
	var cachedData []byte
	var etag string

	f.metaMu.Lock()
	meta, err := f.loadMetadata()
	if err != nil {
		log.Printf("Warning: failed to load cache metadata: %v", err)
		meta = &cacheMetadata{Entries: make(map[string]cacheEntry)}
	}
	if entry, ok := meta.Entries[name]; ok {
		if data, valid := f.validateCacheEntry(name, entry); valid {
			cachedData = data
			etag = entry.ETag
		}
	}
	f.metaMu.Unlock()

	// Build request with conditional headers if we have valid cache
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	if etag != "" {
		req.Header.Set("If-None-Match", etag)
		log.Printf("  %s: conditional request (ETag: %s)", name, etag[:min(16, len(etag))]+"...")
	} else {
		log.Printf("  %s: full fetch (no valid cache)", name)
	}

	resp, err := f.client.Do(req)
	if err != nil {
		// Network error - try to use cached data if available
		if cachedData != nil {
			log.Printf("  %s: network error, using cached data", name)
			return cachedData, nil
		}
		return nil, fmt.Errorf("HTTP request failed: %w", err)
	}
	defer resp.Body.Close()

	// 304 Not Modified - use cached data
	if resp.StatusCode == http.StatusNotModified {
		if cachedData == nil {
			return nil, fmt.Errorf("server returned 304 but no cached data available")
		}
		log.Printf("  %s: 304 Not Modified (using cache)", name)
		return cachedData, nil
	}

	if resp.StatusCode != http.StatusOK {
		// Error response - try cached data as fallback
		if cachedData != nil {
			log.Printf("  %s: HTTP %d, using cached data as fallback", name, resp.StatusCode)
			return cachedData, nil
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status)
	}

	// Read fresh data
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	// Get ETag from response and update cache atomically
	newETag := resp.Header.Get("ETag")
	if newETag != "" {
		if err := f.writeCache(name, body); err != nil {
			log.Printf("Warning: failed to write cache for %s: %v", name, err)
		} else {
			// Update metadata atomically (reload, update, save)
			f.metaMu.Lock()
			meta, _ = f.loadMetadata() // Reload to get other goroutines' updates
			if meta.Entries == nil {
				meta.Entries = make(map[string]cacheEntry)
			}
			meta.Entries[name] = cacheEntry{
				ETag:   newETag,
				SHA256: computeSHA256(body),
			}
			if err := f.saveMetadata(meta); err != nil {
				log.Printf("Warning: failed to save cache metadata: %v", err)
			}
			f.metaMu.Unlock()
		}
		log.Printf("  %s: fetched %d bytes (ETag: %s)", name, len(body), newETag[:min(16, len(newETag))]+"...")
	} else {
		log.Printf("  %s: fetched %d bytes (no ETag)", name, len(body))
	}

	return body, nil
}

// readCache reads cached data from disk
func (f *Fetcher) readCache(name string) ([]byte, error) {
	path := filepath.Join(f.cacheDir, name+".json")
	return os.ReadFile(path)
}

// writeCache writes data to disk cache
func (f *Fetcher) writeCache(name string, data []byte) error {
	path := filepath.Join(f.cacheDir, name+".json")
	return os.WriteFile(path, data, 0644)
}

// loadFromCacheOrFail tries to load from cache, returns original error if cache miss
func (f *Fetcher) loadFromCacheOrFail(name string, originalErr error) (*OverpassResponse, error) {
	cached, err := f.readCache(name)
	if err != nil {
		return nil, fmt.Errorf("%w (no cache available)", originalErr)
	}

	var result OverpassResponse
	if err := json.Unmarshal(cached, &result); err != nil {
		return nil, fmt.Errorf("%w (cache corrupted: %v)", originalErr, err)
	}

	log.Printf("Using cached %s data", name)
	return &result, nil
}

// FetchAll fetches all data sources in parallel with ETag caching.
// Data sources that support ETags will use conditional requests to avoid
// re-downloading unchanged data. Cache is validated using SHA256 hashes.
func (f *Fetcher) FetchAll() (*FetchResults, error) {
	results := &FetchResults{}
	var wg sync.WaitGroup
	var mu sync.Mutex

	log.Println("Fetching data sources (with ETag caching)...")

	// Fetch street sweeping (Socrata - supports ETags)
	wg.Add(1)
	go func() {
		defer wg.Done()
		body, err := f.fetchWithCache(StreetSweepingURL, "street-sweeping")
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("street sweeping: %w", err))
			return
		}
		var geojson GeoJSON
		if err := json.Unmarshal(body, &geojson); err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("street sweeping: failed to parse: %w", err))
			return
		}
		results.StreetSweeping = &geojson
	}()

	// Fetch parking meters (Socrata - supports ETags)
	wg.Add(1)
	go func() {
		defer wg.Done()
		body, err := f.fetchWithCache(ParkingMetersURL, "parking-meters")
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking meters: %w", err))
			return
		}
		var meters []ParkingMeter
		if err := json.Unmarshal(body, &meters); err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking meters: failed to parse: %w", err))
			return
		}
		results.ParkingMeters = meters
	}()

	// Fetch parking regulations (SFMTA ArcGIS - supports ETags)
	wg.Add(1)
	go func() {
		defer wg.Done()
		body, err := f.fetchWithCache(ParkingRegulationsURL, "parking-regulations")
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking regulations: %w", err))
			return
		}
		var geojson GeoJSON
		if err := json.Unmarshal(body, &geojson); err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking regulations: failed to parse: %w", err))
			return
		}
		results.ParkingRegulations = &geojson
	}()

	// Fetch blue zones (SFMTA ArcGIS - supports ETags)
	wg.Add(1)
	go func() {
		defer wg.Done()
		body, err := f.fetchWithCache(BlueZonesURL, "blue-zones")
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("blue zones: %w", err))
			return
		}
		var geojson GeoJSON
		if err := json.Unmarshal(body, &geojson); err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("blue zones: failed to parse: %w", err))
			return
		}
		results.BlueZones = &geojson
	}()

	wg.Wait()

	// Fail if any fetch failed - partial data is not acceptable
	if len(results.Errors) > 0 {
		return nil, errors.Join(results.Errors...)
	}

	return results, nil
}

// fetchGeoJSON fetches and parses GeoJSON data
func (f *Fetcher) fetchGeoJSON(url string) (*GeoJSON, error) {
	resp, err := f.client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("HTTP request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var geojson GeoJSON
	if err := json.Unmarshal(body, &geojson); err != nil {
		return nil, fmt.Errorf("failed to parse GeoJSON: %w", err)
	}

	return &geojson, nil
}

// fetchGeoJSONWithETag fetches GeoJSON with conditional request support.
// If etag is non-empty, sends If-None-Match header.
// Returns (nil, etag, nil) on 304 Not Modified - caller should use cached data.
// Returns (data, newETag, nil) on 200 OK with new data.
func (f *Fetcher) fetchGeoJSONWithETag(url string, etag string) (*GeoJSON, string, error) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, etag, fmt.Errorf("failed to create request: %w", err)
	}

	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}

	resp, err := f.client.Do(req)
	if err != nil {
		return nil, etag, fmt.Errorf("HTTP request failed: %w", err)
	}
	defer resp.Body.Close()

	// 304 Not Modified - data hasn't changed
	if resp.StatusCode == http.StatusNotModified {
		return nil, etag, nil
	}

	if resp.StatusCode != http.StatusOK {
		return nil, etag, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, etag, fmt.Errorf("failed to read response body: %w", err)
	}

	var geojson GeoJSON
	if err := json.Unmarshal(body, &geojson); err != nil {
		return nil, etag, fmt.Errorf("failed to parse GeoJSON: %w", err)
	}

	// Get new ETag from response
	newETag := resp.Header.Get("ETag")
	if newETag == "" {
		newETag = etag // Preserve old ETag if server doesn't send one
	}

	return &geojson, newETag, nil
}

// fetchParkingMeters fetches and parses parking meter JSON data
func (f *Fetcher) fetchParkingMeters(url string) ([]ParkingMeter, error) {
	resp, err := f.client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("HTTP request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var meters []ParkingMeter
	if err := json.Unmarshal(body, &meters); err != nil {
		return nil, fmt.Errorf("failed to parse JSON: %w", err)
	}

	return meters, nil
}

// FetchOSMBasemap fetches basemap data from OpenStreetMap via Overpass API
// Includes roads, parks, water bodies, and coastlines
// Falls back to cached data on 504 errors (Overpass frequently overloaded)
func (f *Fetcher) FetchOSMBasemap() (*OverpassResponse, error) {
	const cacheName = "osm-basemap"

	// Overpass query for SF basemap features
	// - Roads: major road types (no service roads, footways, cycleways)
	// - Parks: leisure=park, landuse=recreation_ground
	// - Water: natural=water, natural=bay, waterway=riverbank
	// - Coastline: natural=coastline
	query := `[out:json][bbox:37.70,-122.53,37.84,-122.35];
(
  way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street)$"];
  way["leisure"="park"];
  way["landuse"="recreation_ground"];
  relation["leisure"="park"];
  way["natural"~"^(water|bay|coastline)$"];
  relation["natural"="water"];
  way["waterway"="riverbank"];
);
out geom;`

	resp, err := f.client.Post(OverpassURL, "text/plain", bytes.NewBufferString(query))
	if err != nil {
		// Network error - try cache
		return f.loadFromCacheOrFail(cacheName, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusGatewayTimeout || resp.StatusCode == http.StatusServiceUnavailable {
		// 504 or 503 - Overpass overloaded, try cache
		log.Printf("Overpass returned %d, trying cache...", resp.StatusCode)
		return f.loadFromCacheOrFail(cacheName, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status))
	}

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("HTTP %d: %s - %s", resp.StatusCode, resp.Status, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var result OverpassResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse Overpass response: %w", err)
	}

	// Cache successful response
	if err := f.writeCache(cacheName, body); err != nil {
		log.Printf("Warning: failed to cache %s: %v", cacheName, err)
	}

	return &result, nil
}

// TIGERResponse represents GeoJSON from Census TIGER
type TIGERResponse struct {
	Type     string         `json:"type"`
	Features []TIGERFeature `json:"features"`
}

type TIGERFeature struct {
	Type       string          `json:"type"`
	Geometry   TIGERGeometry   `json:"geometry"`
	Properties json.RawMessage `json:"properties"`
}

type TIGERGeometry struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
}

// FetchSFBoundary fetches San Francisco county boundary from Census TIGER
// Returns high-resolution MultiPolygon with ~876 coordinates
func (f *Fetcher) FetchSFBoundary() (*TIGERResponse, error) {
	const cacheName = "sf-tiger-boundary"
	const url = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query?where=GEOID='06075'&outFields=*&f=geojson&outSR=4326"

	resp, err := f.client.Get(url)
	if err != nil {
		return f.loadTIGERFromCacheOrFail(cacheName, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return f.loadTIGERFromCacheOrFail(cacheName, fmt.Errorf("HTTP %d: %s - %s", resp.StatusCode, resp.Status, string(body)))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var result TIGERResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse TIGER response: %w", err)
	}

	// Cache successful response
	if err := f.writeCache(cacheName, body); err != nil {
		log.Printf("Warning: failed to cache %s: %v", cacheName, err)
	}

	return &result, nil
}

// loadTIGERFromCacheOrFail tries to load TIGER data from cache
func (f *Fetcher) loadTIGERFromCacheOrFail(name string, originalErr error) (*TIGERResponse, error) {
	cached, err := f.readCache(name)
	if err != nil {
		return nil, fmt.Errorf("%w (no cache available)", originalErr)
	}

	var result TIGERResponse
	if err := json.Unmarshal(cached, &result); err != nil {
		return nil, fmt.Errorf("%w (cache corrupted: %v)", originalErr, err)
	}

	log.Printf("Using cached %s data", name)
	return &result, nil
}

// FetchOSMCoastline fetches coastline data from OpenStreetMap via Overpass API
// Returns natural=coastline ways for SF area
func (f *Fetcher) FetchOSMCoastline() (*OverpassResponse, error) {
	const cacheName = "sf-coastline"

	// Overpass query for SF coastline only
	// Wider bbox to capture all coastline segments that might connect
	query := `[out:json][bbox:37.60,-122.60,37.90,-122.30];
(
  way["natural"="coastline"];
);
out geom;`

	resp, err := f.client.Post(OverpassURL, "text/plain", bytes.NewBufferString(query))
	if err != nil {
		return f.loadFromCacheOrFail(cacheName, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusGatewayTimeout || resp.StatusCode == http.StatusServiceUnavailable {
		log.Printf("Overpass returned %d for coastline, trying cache...", resp.StatusCode)
		return f.loadFromCacheOrFail(cacheName, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resp.Status))
	}

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("HTTP %d: %s - %s", resp.StatusCode, resp.Status, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response body: %w", err)
	}

	var result OverpassResponse
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse Overpass response: %w", err)
	}

	// Cache successful response
	if err := f.writeCache(cacheName, body); err != nil {
		log.Printf("Warning: failed to cache %s: %v", cacheName, err)
	}

	return &result, nil
}
