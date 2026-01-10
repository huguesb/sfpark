// sfpark-gen: CLI tool to fetch and pre-process SF parking data
//
// This tool fetches data from DataSF and SFMTA APIs, processes it to reduce
// size and enable faster client-side rendering, then writes JSON files.
//
// Produces two formats:
//   - data.json / data.json.gz: Slim format with minimal keys (recommended)
//   - data-geojson.json / data-geojson.json.gz: Standard GeoJSON format (compatibility)
//
// The output format is documented in docs/DATA_FORMAT.md
//
// Usage:
//   sfpark-gen -output /var/www/sfpark/data
//   sfpark-gen -output /var/www/sfpark/data -pretty
package main

import (
	"compress/gzip"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/sfpark-perf/internal/fetch"
	"github.com/sfpark-perf/internal/process"
)

// SlimOutput is the top-level structure for the slim format.
type SlimOutput struct {
	Version     int                    `json:"v"`
	GeneratedAt string                 `json:"t"`
	Layers      map[string]interface{} `json:"l"`
}

// GeoJSONOutput is the top-level structure for the GeoJSON format.
type GeoJSONOutput struct {
	Version     int                    `json:"version"`
	GeneratedAt string                 `json:"generated_at"`
	Layers      map[string]interface{} `json:"layers"`
}

func main() {
	// Parse command-line flags
	outputBase := flag.String("output", "data", "Output file base path (without extension)")
	pretty := flag.Bool("pretty", false, "Pretty-print JSON output")
	timeout := flag.Duration("timeout", 60*time.Second, "HTTP request timeout")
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

	generatedAt := time.Now().UTC().Format(time.RFC3339)

	// Process to slim format
	log.Println("Processing data (slim format)...")
	slimLayers := make(map[string]interface{})
	geojsonLayers := make(map[string]interface{})

	// Process street sweeping (day-bucketed format for fast client-side processing)
	if results.StreetSweeping != nil {
		byDay, err := process.ProcessStreetSweepingByDay(results.StreetSweeping)
		if err != nil {
			log.Printf("Warning: Failed to process street sweeping: %v", err)
		} else {
			slimLayers["sw"] = byDay
			// Count total features across all buckets
			totalFeatures := 0
			for day, features := range byDay {
				if day != "n" { // Skip "no day" bucket in day breakdown
					log.Printf("    Day %s: %d features", day, len(features))
				}
				totalFeatures += len(features)
			}
			if noDay := byDay["n"]; len(noDay) > 0 {
				log.Printf("    No day: %d features", len(noDay))
			}
			log.Printf("  streetSweeping: %d total features (bucketed by day)", totalFeatures)
		}

		geojson, err := process.ProcessStreetSweeping(results.StreetSweeping)
		if err == nil {
			geojsonLayers["streetSweeping"] = geojson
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

		geojson, err := process.ProcessParkingMeters(results.ParkingMeters)
		if err == nil {
			geojsonLayers["parkingMeters"] = geojson
		}
	}

	// Process RPP zones
	if results.ParkingRegulations != nil {
		slim, err := process.ProcessRPPZonesSlim(results.ParkingRegulations)
		if err != nil {
			log.Printf("Warning: Failed to process RPP zones: %v", err)
		} else {
			slimLayers["rpp"] = slim.Features
			log.Printf("  rppZones: %d zone polygons", len(slim.Features))
		}

		geojson, err := process.ProcessRPPZones(results.ParkingRegulations)
		if err == nil {
			geojsonLayers["rppZones"] = geojson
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

		geojson, err := process.ProcessBlueZones(results.BlueZones)
		if err == nil {
			geojsonLayers["blueZones"] = geojson
		}
	}

	// Write slim format
	slimOutput := SlimOutput{
		Version:     1,
		GeneratedAt: generatedAt,
		Layers:      slimLayers,
	}
	slimPath := *outputBase + ".json"
	slimSize, slimGzSize, err := writeJSONGzip(slimPath, slimOutput, *pretty)
	if err != nil {
		log.Fatalf("Failed to write slim format: %v", err)
	}
	log.Printf("  Slim: %s (%.1f KB, gzip: %.1f KB)", slimPath, slimSize, slimGzSize)

	// Write GeoJSON format
	geojsonOutput := GeoJSONOutput{
		Version:     1,
		GeneratedAt: generatedAt,
		Layers:      geojsonLayers,
	}
	geojsonPath := *outputBase + "-geojson.json"
	geojsonSize, geojsonGzSize, err := writeJSONGzip(geojsonPath, geojsonOutput, *pretty)
	if err != nil {
		log.Fatalf("Failed to write GeoJSON format: %v", err)
	}
	log.Printf("  GeoJSON: %s (%.1f KB, gzip: %.1f KB)", geojsonPath, geojsonSize, geojsonGzSize)

	elapsed := time.Since(startTime)
	log.Printf("Success! Generated in %v", elapsed)
	fmt.Printf("Generated:\n")
	fmt.Printf("  %s.gz (%.1f KB)\n", slimPath, slimGzSize)
	fmt.Printf("  %s.gz (%.1f KB)\n", geojsonPath, geojsonGzSize)
}

// writeJSONGzip writes JSON to file and creates a gzipped version
// Returns (jsonSizeKB, gzipSizeKB, error)
func writeJSONGzip(path string, data interface{}, pretty bool) (float64, float64, error) {
	var jsonData []byte
	var err error

	if pretty {
		jsonData, err = json.MarshalIndent(data, "", "  ")
	} else {
		jsonData, err = json.Marshal(data)
	}
	if err != nil {
		return 0, 0, fmt.Errorf("marshal JSON: %w", err)
	}

	// Write uncompressed JSON
	if err := os.WriteFile(path, jsonData, 0644); err != nil {
		return 0, 0, fmt.Errorf("write JSON: %w", err)
	}

	// Write gzipped version
	gzPath := path + ".gz"
	gzFile, err := os.Create(gzPath)
	if err != nil {
		return 0, 0, fmt.Errorf("create gzip file: %w", err)
	}
	defer gzFile.Close()

	gzWriter, err := gzip.NewWriterLevel(gzFile, gzip.BestCompression)
	if err != nil {
		return 0, 0, fmt.Errorf("create gzip writer: %w", err)
	}

	if _, err := gzWriter.Write(jsonData); err != nil {
		gzWriter.Close()
		return 0, 0, fmt.Errorf("write gzip data: %w", err)
	}

	if err := gzWriter.Close(); err != nil {
		return 0, 0, fmt.Errorf("close gzip writer: %w", err)
	}

	// Get gzip file size
	gzInfo, err := os.Stat(gzPath)
	if err != nil {
		return 0, 0, fmt.Errorf("stat gzip file: %w", err)
	}

	jsonSizeKB := float64(len(jsonData)) / 1024
	gzSizeKB := float64(gzInfo.Size()) / 1024

	return jsonSizeKB, gzSizeKB, nil
}
