// sfpark-gen: CLI tool to fetch and pre-process SF parking data
//
// This tool fetches data from DataSF and SFMTA APIs, processes it to reduce
// size and enable faster client-side rendering, then writes a slim JSON file.
//
// Output: data.json / data.json.gz / data.json.br
//   - Slim format with minimal keys for smallest payload
//   - Day-bucketed street sweeping for fast client-side color calculation
//   - Pre-parsed integers (dayIndex, startMin, endMin) for O(1) comparisons
//   - Brotli compression for ~20% smaller files than gzip
//
// The output format is documented in docs/DATA_FORMAT.md
//
// Usage:
//   sfpark-gen -output /var/www/sfpark/data
//   sfpark-gen -output /var/www/sfpark/data -pretty
//
// To enable Brotli, run: go get github.com/andybalholm/brotli
package main

import (
	"compress/gzip"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/sfpark-perf/internal/fetch"
	"github.com/sfpark-perf/internal/process"
)

// Version constants - bump when data format changes
const (
	// DataVersion: v6 = holiday continuation flag in schedules
	DataVersion = 6
	// BasemapVersion: v5 = multiple land polygons from OSM boundary (SF mainland + TI/YBI)
	BasemapVersion = 5
)

// Build info - set via ldflags at build time (see build.sh)
// With jj: "change_id commit_id", with git: "commit_id", fallback: "unknown"
var VCSRevision = "dev"

// SlimOutput is the top-level structure for the slim format.
type SlimOutput struct {
	Version    int                     `json:"v"`
	Layers     map[string]interface{}  `json:"l"`
	Generation *fetch.GenerationRecord `json:"g,omitempty"` // For skip-generation checks
}

func main() {
	// Parse command-line flags
	outputBase := flag.String("output", "data", "Output file base path (without extension)")
	pretty := flag.Bool("pretty", false, "Pretty-print JSON output")
	timeout := flag.Duration("timeout", 60*time.Second, "HTTP request timeout")
	basemap := flag.Bool("basemap", false, "Also fetch OSM basemap data (slower, update monthly)")
	basemapOnly := flag.Bool("basemap-only", false, "Only fetch basemap, skip main data (use with -basemap)")
	showVersion := flag.Bool("version", false, "Print version info as JSON and exit")
	flag.Parse()

	// Handle -version flag
	if *showVersion {
		versionInfo := map[string]interface{}{
			"data":    DataVersion,
			"basemap": BasemapVersion,
			"vcs_rev": VCSRevision,
		}
		json.NewEncoder(os.Stdout).Encode(versionInfo)
		return
	}

	// -basemap-only implies -basemap
	if *basemapOnly {
		*basemap = true
	}

	log.SetFlags(log.LstdFlags | log.Lshortfile)
	log.Printf("sfpark-gen: Starting data generation (rev: %s)...", VCSRevision)

	startTime := time.Now()

	// Create fetcher with timeout
	fetcher := fetch.NewFetcher(*timeout)

	// Determine what to generate
	generateData := !*basemapOnly
	generateBasemap := *basemap
	outputPath := *outputBase + ".json"

	// Quick check: can we skip main data generation entirely?
	if generateData {
		if canSkip, reason := fetcher.CanSkipGeneration(VCSRevision, DataVersion, outputPath); canSkip {
			log.Printf("Skipping generation: %s", reason)
			log.Printf("Output file is up-to-date: %s", outputPath)
			elapsed := time.Since(startTime)
			log.Printf("Success! Completed in %v (skipped)", elapsed)
			if !generateBasemap {
				return
			}
			generateData = false // Skip data, but continue with basemap if requested
		} else {
			log.Printf("Generation needed: %s", reason)
		}
	}

	// Use WaitGroup and error channel for parallel generation
	var wg sync.WaitGroup
	errChan := make(chan error, 2)

	// Generate main data in a goroutine (unless -basemap-only or skipped)
	if generateData {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := generateMainData(fetcher, *outputBase, *pretty, VCSRevision, DataVersion); err != nil {
				errChan <- fmt.Errorf("main data: %w", err)
			}
		}()
	}

	// Generate basemap in a goroutine (if requested)
	if generateBasemap {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := generateBasemapData(fetcher, *outputBase, *pretty); err != nil {
				errChan <- fmt.Errorf("basemap: %w", err)
			}
		}()
	}

	// Wait for all goroutines to complete
	wg.Wait()
	close(errChan)

	// Check for errors
	for err := range errChan {
		log.Fatalf("Failed to generate: %v", err)
	}

	elapsed := time.Since(startTime)
	log.Printf("Success! Generated in %v", elapsed)
}

// generateMainData fetches and processes the main data file (street sweeping, meters, zones)
func generateMainData(fetcher *fetch.Fetcher, outputBase string, pretty bool, vcsRevision string, dataVersion int) error {
	log.Println("Fetching data from APIs...")
	fetchStart := time.Now()
	results, err := fetcher.FetchAll()
	if err != nil {
		return fmt.Errorf("fetch data: %w", err)
	}
	log.Printf("  [%6.1fms] Fetch complete (includes cache load + JSON parse)", float64(time.Since(fetchStart).Microseconds())/1000)

	log.Println("Processing data (slim format)...")
	slimLayers := make(map[string]interface{})

	// First, extract RPP zone hulls for spatial tagging of street sweeping
	var rppZones []process.RPPZone
	if results.ParkingRegulations != nil {
		start := time.Now()
		var err error
		rppZones, err = process.ExtractRPPZones(results.ParkingRegulations)
		if err != nil {
			log.Printf("Warning: Failed to extract RPP zones for spatial lookup: %v", err)
		} else {
			log.Printf("  [%6.1fms] ExtractRPPZones: %d zone hulls", float64(time.Since(start).Microseconds())/1000, len(rppZones))
		}
	}

	// Process street sweeping (merged format with schedules array + day index)
	if results.StreetSweeping != nil {
		start := time.Now()
		merged, err := process.ProcessStreetSweepingMerged(results.StreetSweeping, rppZones)
		if err != nil {
			log.Printf("Warning: Failed to process street sweeping: %v", err)
		} else {
			slimLayers["sw"] = merged
			log.Printf("  [%6.1fms] ProcessStreetSweepingMerged: %d segments", float64(time.Since(start).Microseconds())/1000, len(merged.F))
		}
	}

	// Process parking meters
	if results.ParkingMeters != nil {
		start := time.Now()
		slim, err := process.ProcessParkingMetersSlim(results.ParkingMeters)
		if err != nil {
			log.Printf("Warning: Failed to process parking meters: %v", err)
		} else {
			slimLayers["pm"] = slim.Features
			log.Printf("  [%6.1fms] ProcessParkingMetersSlim: %d features", float64(time.Since(start).Microseconds())/1000, len(slim.Features))
		}
	}

	// Process RPP zones (slim format for display)
	if results.ParkingRegulations != nil {
		start := time.Now()
		slim, err := process.ProcessRPPZonesSlim(results.ParkingRegulations)
		if err != nil {
			log.Printf("Warning: Failed to process RPP zones: %v", err)
		} else {
			slimLayers["rpp"] = slim.Features
			log.Printf("  [%6.1fms] ProcessRPPZonesSlim: %d polygons", float64(time.Since(start).Microseconds())/1000, len(slim.Features))
		}
	}

	// Process blue zones
	if results.BlueZones != nil {
		start := time.Now()
		slim, err := process.ProcessBlueZonesSlim(results.BlueZones)
		if err != nil {
			log.Printf("Warning: Failed to process blue zones: %v", err)
		} else {
			slimLayers["bz"] = slim.Features
			log.Printf("  [%6.1fms] ProcessBlueZonesSlim: %d features", float64(time.Since(start).Microseconds())/1000, len(slim.Features))
		}
	}

	// Write slim format with embedded generation record for future skip checks
	slimOutput := SlimOutput{
		Version: DataVersion,
		Layers:  slimLayers,
		Generation: &fetch.GenerationRecord{
			VCSRevision: vcsRevision,
			DataVersion: dataVersion,
			InputHashes: fetcher.GetCurrentInputHashes(),
		},
	}
	slimPath := outputBase + ".json"
	start := time.Now()
	slimResult, err := writeJSONCompressed(slimPath, slimOutput, pretty)
	if err != nil {
		return fmt.Errorf("write slim format: %w", err)
	}
	log.Printf("  [%6.1fms] JSON + compress: %.1f KB (gzip: %.1f KB, br: %.1f KB)", float64(time.Since(start).Microseconds())/1000, slimResult.RawKB, slimResult.GzKB, slimResult.BrKB)

	return nil
}

// generateBasemapData fetches and processes the OSM basemap
func generateBasemapData(fetcher *fetch.Fetcher, outputBase string, pretty bool) error {
	log.Println("Fetching OSM basemap data...")
	osmData, err := fetcher.FetchOSMBasemap()
	if err != nil {
		return fmt.Errorf("fetch OSM basemap: %w", err)
	}
	log.Printf("  Fetched %d OSM elements", len(osmData.Elements))

	log.Println("Fetching OSM coastline data...")
	coastlineData, err := fetcher.FetchOSMCoastline()
	if err != nil {
		return fmt.Errorf("fetch OSM coastline: %w", err)
	}
	log.Printf("  Fetched %d coastline elements", len(coastlineData.Elements))

	log.Println("Processing basemap...")
	roads, parks, water, err := process.ProcessOSMBasemap(osmData)
	if err != nil {
		return fmt.Errorf("process OSM basemap: %w", err)
	}
	log.Printf("  Basemap: %d roads, %d parks, %d water features", len(roads), len(parks), len(water))

	log.Println("Processing SF coastline...")
	landPolygons, err := process.ProcessOSMCoastline(coastlineData)
	if err != nil {
		return fmt.Errorf("process SF coastline: %w", err)
	}
	log.Printf("  Land polygons: %d (SF mainland + islands)", len(landPolygons))

	basemapOutput := process.BasemapOutput{
		Version: BasemapVersion,
		Roads:   roads,
		Parks:   parks,
		Water:   water,
		Land:    landPolygons,
	}

	basemapPath := outputBase + "-basemap.json"
	bmResult, err := writeJSONCompressed(basemapPath, basemapOutput, pretty)
	if err != nil {
		return fmt.Errorf("write basemap: %w", err)
	}
	log.Printf("  Basemap output: %s (%.1f KB, gzip: %.1f KB, br: %.1f KB)", basemapPath, bmResult.RawKB, bmResult.GzKB, bmResult.BrKB)

	return nil
}

// CompressionResult holds sizes for all compression formats
type CompressionResult struct {
	RawKB float64
	GzKB  float64
	BrKB  float64
}

// writeJSONCompressed writes JSON to file and creates gzip + brotli versions in parallel.
// Returns CompressionResult with sizes, or error.
func writeJSONCompressed(path string, data interface{}, pretty bool) (CompressionResult, error) {
	var result CompressionResult
	var jsonData []byte
	var err error

	if pretty {
		jsonData, err = json.MarshalIndent(data, "", "  ")
	} else {
		jsonData, err = json.Marshal(data)
	}
	if err != nil {
		return result, fmt.Errorf("marshal JSON: %w", err)
	}

	result.RawKB = float64(len(jsonData)) / 1024

	// Write uncompressed JSON
	if err := os.WriteFile(path, jsonData, 0644); err != nil {
		return result, fmt.Errorf("write JSON: %w", err)
	}

	// Run compression in parallel
	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error

	setError := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		mu.Unlock()
	}

	// Gzip
	wg.Add(1)
	go func() {
		defer wg.Done()
		gzPath := path + ".gz"
		gzFile, err := os.Create(gzPath)
		if err != nil {
			setError(fmt.Errorf("create gzip file: %w", err))
			return
		}
		defer gzFile.Close()

		gzWriter, err := gzip.NewWriterLevel(gzFile, gzip.BestCompression)
		if err != nil {
			setError(fmt.Errorf("create gzip writer: %w", err))
			return
		}

		if _, err := gzWriter.Write(jsonData); err != nil {
			gzWriter.Close()
			setError(fmt.Errorf("write gzip data: %w", err))
			return
		}

		if err := gzWriter.Close(); err != nil {
			setError(fmt.Errorf("close gzip writer: %w", err))
			return
		}

		gzInfo, err := os.Stat(gzPath)
		if err != nil {
			setError(fmt.Errorf("stat gzip file: %w", err))
			return
		}
		mu.Lock()
		result.GzKB = float64(gzInfo.Size()) / 1024
		mu.Unlock()
	}()

	// Brotli (level 5 for fast decompression, still good compression)
	wg.Add(1)
	go func() {
		defer wg.Done()
		brPath := path + ".br"
		brFile, err := os.Create(brPath)
		if err != nil {
			setError(fmt.Errorf("create brotli file: %w", err))
			return
		}
		defer brFile.Close()

		brWriter := brotli.NewWriterLevel(brFile, 5)
		if _, err := brWriter.Write(jsonData); err != nil {
			brWriter.Close()
			setError(fmt.Errorf("write brotli data: %w", err))
			return
		}

		if err := brWriter.Close(); err != nil {
			setError(fmt.Errorf("close brotli writer: %w", err))
			return
		}

		brInfo, err := os.Stat(brPath)
		if err != nil {
			setError(fmt.Errorf("stat brotli file: %w", err))
			return
		}
		mu.Lock()
		result.BrKB = float64(brInfo.Size()) / 1024
		mu.Unlock()
	}()

	wg.Wait()

	if firstErr != nil {
		return result, firstErr
	}

	return result, nil
}
