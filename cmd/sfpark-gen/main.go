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
	"time"

	"github.com/andybalholm/brotli"
	"github.com/sfpark-perf/internal/fetch"
	"github.com/sfpark-perf/internal/process"
)

// SlimOutput is the top-level structure for the slim format.
type SlimOutput struct {
	Version int                    `json:"v"`
	Layers  map[string]interface{} `json:"l"`
}

func main() {
	// Parse command-line flags
	outputBase := flag.String("output", "data", "Output file base path (without extension)")
	pretty := flag.Bool("pretty", false, "Pretty-print JSON output")
	timeout := flag.Duration("timeout", 60*time.Second, "HTTP request timeout")
	basemap := flag.Bool("basemap", false, "Also fetch OSM basemap data (slower, update monthly)")
	flag.Parse()

	log.SetFlags(log.LstdFlags | log.Lshortfile)
	log.Println("sfpark-gen: Starting data generation...")

	startTime := time.Now()

	// Create fetcher with timeout
	fetcher := fetch.NewFetcher(*timeout)

	// Fetch all data sources in parallel
	log.Println("Fetching data from APIs...")
	results, err := fetcher.FetchAll()
	if err != nil {
		log.Fatalf("Failed to fetch data: %v", err)
	}

	// Process to slim format
	log.Println("Processing data (slim format)...")
	slimLayers := make(map[string]interface{})

	// First, extract RPP zone hulls for spatial tagging of street sweeping
	var rppZones []process.RPPZone
	if results.ParkingRegulations != nil {
		var err error
		rppZones, err = process.ExtractRPPZones(results.ParkingRegulations)
		if err != nil {
			log.Printf("Warning: Failed to extract RPP zones for spatial lookup: %v", err)
		} else {
			log.Printf("  Extracted %d RPP zone hulls for spatial tagging", len(rppZones))
		}
	}

	// Process street sweeping (merged format with schedules array + day index)
	// Segments with identical coordinates are merged into single features
	// Pass RPP zones to tag segments with zone info
	if results.StreetSweeping != nil {
		merged, err := process.ProcessStreetSweepingMerged(results.StreetSweeping, rppZones)
		if err != nil {
			log.Printf("Warning: Failed to process street sweeping: %v", err)
		} else {
			slimLayers["sw"] = merged
			log.Printf("  streetSweeping: %d merged segments", len(merged.F))
		}
	}

	// Process parking meters
	if results.ParkingMeters != nil {
		slim, err := process.ProcessParkingMetersSlim(results.ParkingMeters)
		if err != nil {
			log.Printf("Warning: Failed to process parking meters: %v", err)
		} else {
			slimLayers["pm"] = slim.Features
			log.Printf("  parkingMeters: %d features", len(slim.Features))
		}
	}

	// Process RPP zones (slim format for display)
	if results.ParkingRegulations != nil {
		slim, err := process.ProcessRPPZonesSlim(results.ParkingRegulations)
		if err != nil {
			log.Printf("Warning: Failed to process RPP zones: %v", err)
		} else {
			slimLayers["rpp"] = slim.Features
			log.Printf("  rppZones: %d zone polygons", len(slim.Features))
		}
	}

	// Process blue zones
	if results.BlueZones != nil {
		slim, err := process.ProcessBlueZonesSlim(results.BlueZones)
		if err != nil {
			log.Printf("Warning: Failed to process blue zones: %v", err)
		} else {
			slimLayers["bz"] = slim.Features
			log.Printf("  blueZones: %d features", len(slim.Features))
		}
	}

	// Write slim format
	// Version 4: int32 quantized coordinates (50% smaller than v3 float64)
	slimOutput := SlimOutput{
		Version: 4,
		Layers:  slimLayers,
	}
	slimPath := *outputBase + ".json"
	slimResult, err := writeJSONCompressed(slimPath, slimOutput, *pretty)
	if err != nil {
		log.Fatalf("Failed to write slim format: %v", err)
	}
	log.Printf("  Output: %s (%.1f KB, gzip: %.1f KB, brotli: %.1f KB)", slimPath, slimResult.RawKB, slimResult.GzKB, slimResult.BrKB)

	// Optionally fetch and write basemap (OSM roads, parks, water)
	if *basemap {
		log.Println("Fetching OSM basemap data...")
		osmData, err := fetcher.FetchOSMBasemap()
		if err != nil {
			log.Printf("Warning: Failed to fetch OSM basemap: %v", err)
		} else {
			log.Printf("  Fetched %d OSM elements", len(osmData.Elements))

			roads, parks, water, err := process.ProcessOSMBasemap(osmData)
			if err != nil {
				log.Printf("Warning: Failed to process OSM basemap: %v", err)
			} else {
				// Version 3: int32 quantized coords + SF land polygon for fill-invert coastline
				basemapOutput := process.BasemapOutput{
					Version: 3,
					Roads:   roads,
					Parks:   parks,
					Water:   water,
					Land:    process.GetSFLandPolygon(), // Simplified SF peninsula polygon
				}

				basemapPath := *outputBase + "-basemap.json"
				bmResult, err := writeJSONCompressed(basemapPath, basemapOutput, *pretty)
				if err != nil {
					log.Printf("Warning: Failed to write basemap: %v", err)
				} else {
					log.Printf("  Basemap: %d roads, %d parks, %d water features", len(roads), len(parks), len(water))
					log.Printf("  Output: %s (%.1f KB, gzip: %.1f KB, brotli: %.1f KB)", basemapPath, bmResult.RawKB, bmResult.GzKB, bmResult.BrKB)
				}
			}
		}
	}

	elapsed := time.Since(startTime)
	log.Printf("Success! Generated in %v", elapsed)
	fmt.Printf("Generated: %s.br (%.1f KB)\n", slimPath, slimResult.BrKB)
}

// CompressionResult holds sizes for all compression formats
type CompressionResult struct {
	RawKB float64
	GzKB  float64
	BrKB  float64
}

// writeJSONCompressed writes JSON to file and creates gzip + brotli versions
// Returns CompressionResult with sizes, or error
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

	// Write gzipped version
	gzPath := path + ".gz"
	gzFile, err := os.Create(gzPath)
	if err != nil {
		return result, fmt.Errorf("create gzip file: %w", err)
	}
	defer gzFile.Close()

	gzWriter, err := gzip.NewWriterLevel(gzFile, gzip.BestCompression)
	if err != nil {
		return result, fmt.Errorf("create gzip writer: %w", err)
	}

	if _, err := gzWriter.Write(jsonData); err != nil {
		gzWriter.Close()
		return result, fmt.Errorf("write gzip data: %w", err)
	}

	if err := gzWriter.Close(); err != nil {
		return result, fmt.Errorf("close gzip writer: %w", err)
	}

	gzInfo, err := os.Stat(gzPath)
	if err != nil {
		return result, fmt.Errorf("stat gzip file: %w", err)
	}
	result.GzKB = float64(gzInfo.Size()) / 1024

	// Write brotli version
	brPath := path + ".br"
	brFile, err := os.Create(brPath)
	if err != nil {
		return result, fmt.Errorf("create brotli file: %w", err)
	}
	defer brFile.Close()

	brWriter := brotli.NewWriterLevel(brFile, brotli.BestCompression)
	if _, err := brWriter.Write(jsonData); err != nil {
		brWriter.Close()
		return result, fmt.Errorf("write brotli data: %w", err)
	}

	if err := brWriter.Close(); err != nil {
		return result, fmt.Errorf("close brotli writer: %w", err)
	}

	brInfo, err := os.Stat(brPath)
	if err != nil {
		return result, fmt.Errorf("stat brotli file: %w", err)
	}
	result.BrKB = float64(brInfo.Size()) / 1024

	return result, nil
}
