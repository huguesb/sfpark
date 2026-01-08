# SF Park - San Francisco Parking Data Visualization

A web application to visualize San Francisco street parking data including permit zones, street cleaning schedules, time limits, and parking meters.

## Features

- **Interactive Map**: Leaflet-based map with OpenStreetMap tiles
- **GPS-Aware**: Auto-centers on your location (if available)
- **Parking Data Layers**:
  - Parking permit zones (RPP zones A-Z)
  - Street cleaning schedules
  - Time-limited parking
  - Parking meters
  - Accessible parking (blue zones)
- **Search**: Find addresses and navigate to locations
- **Filtering**: Filter parking zones by type, time limits, etc.
- **Offline Support**: Caches data for offline use with stale data indicators
- **Mobile-Friendly**: Responsive design works on desktop and mobile

## Data Sources

All parking data is fetched from official San Francisco Open Data portal (DataSF):
- Parking Regulations: [qbyz-te2i](https://data.sfgov.org/resource/qbyz-te2i.geojson)
- Street Sweeping: [yhqp-riqs](https://data.sfgov.org/resource/yhqp-riqs.geojson)
- Parking Meters: [8vzz-qzz9](https://data.sfgov.org/resource/8vzz-qzz9.json)
- Blue Zones: [7r4t-4yft](https://data.sfgov.org/resource/7r4t-4yft.geojson)

## Tech Stack

- **Mapping**: Leaflet.js (30KB, zero dependencies)
- **Map Tiles**: OpenStreetMap (free, no API keys)
- **Data APIs**: DataSF Socrata APIs (CORS-friendly)
- **Caching**: Dual-layer (in-memory + localStorage)
- **Testing**: Vitest (unit) + Playwright (E2E)
- **Architecture**: Client-side only, ES6 modules

## Getting Started

### Prerequisites

- Modern web browser (Chrome 90+, Firefox 89+, Safari 14+)
- Python 3 (for local development server)
- Node.js 18+ (for running tests)

### Installation

1. Clone the repository:
```bash
git clone <repository-url>
cd sfpark
```

2. Install test dependencies:
```bash
npm install
```

3. Install Playwright browsers (for E2E tests):
```bash
npx playwright install
```

### Running Locally

Start a local web server:
```bash
npm run dev
```

Then open http://localhost:8000 in your browser.

### Testing

Run unit tests:
```bash
npm test
```

Run E2E tests:
```bash
npm run test:e2e
```

Run E2E tests with UI:
```bash
npm run test:e2e:ui
```

Run all tests:
```bash
npm run test:all
```

## Project Structure

```
sfpark/
├── index.html              # Main entry point
├── styles.css             # All styles
├── src/
│   ├── main.js            # App initialization
│   ├── map.js             # Leaflet map setup
│   ├── geolocation.js     # GPS/user location
│   ├── dataLoader.js      # API fetching and caching
│   ├── layers.js          # Layer management
│   ├── ui.js              # UI controls and interactions
│   └── utils.js           # Helper functions
├── tests/
│   ├── unit/              # Vitest unit tests
│   └── e2e/               # Playwright E2E tests
├── package.json
└── README.md
```

## Browser Compatibility

- Chrome/Edge 90+
- Firefox 89+
- Safari 14+ (desktop and iOS)
- Chrome Android 90+

## Contributing

Contributions are welcome! Please follow these guidelines:

1. Write tests for new features
2. Follow existing code style
3. Keep commits atomic and well-described
4. Update documentation as needed

## License

MIT License - See LICENSE file for details

## Acknowledgments

- Data provided by [San Francisco Open Data](https://data.sfgov.org/)
- Maps powered by [OpenStreetMap](https://www.openstreetmap.org/)
- Built with [Leaflet](https://leafletjs.com/)
