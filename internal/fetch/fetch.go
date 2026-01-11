// Package fetch handles parallel API fetching from DataSF and SFMTA.
package fetch

import (
	"bytes"
	"encoding/json"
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

// FetchAll fetches all data sources in parallel
func (f *Fetcher) FetchAll() (*FetchResults, error) {
	results := &FetchResults{}
	var wg sync.WaitGroup
	var mu sync.Mutex

	// Fetch street sweeping
	wg.Add(1)
	go func() {
		defer wg.Done()
		data, err := f.fetchGeoJSON(StreetSweepingURL)
		mu.Lock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("street sweeping: %w", err))
		} else {
			results.StreetSweeping = data
		}
		mu.Unlock()
	}()

	// Fetch parking meters
	wg.Add(1)
	go func() {
		defer wg.Done()
		data, err := f.fetchParkingMeters(ParkingMetersURL)
		mu.Lock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking meters: %w", err))
		} else {
			results.ParkingMeters = data
		}
		mu.Unlock()
	}()

	// Fetch parking regulations
	wg.Add(1)
	go func() {
		defer wg.Done()
		data, err := f.fetchGeoJSON(ParkingRegulationsURL)
		mu.Lock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("parking regulations: %w", err))
		} else {
			results.ParkingRegulations = data
		}
		mu.Unlock()
	}()

	// Fetch blue zones
	wg.Add(1)
	go func() {
		defer wg.Done()
		data, err := f.fetchGeoJSON(BlueZonesURL)
		mu.Lock()
		if err != nil {
			results.Errors = append(results.Errors, fmt.Errorf("blue zones: %w", err))
		} else {
			results.BlueZones = data
		}
		mu.Unlock()
	}()

	wg.Wait()

	// If all fetches failed, return error
	if results.StreetSweeping == nil && results.ParkingMeters == nil &&
		results.ParkingRegulations == nil && results.BlueZones == nil {
		return nil, fmt.Errorf("all fetches failed: %v", results.Errors)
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
