
# SF Park - San Francisco Parking Data Visualization

A lightweight, client-side web application to visualize San Francisco street parking data including permit zones, street cleaning schedules, time limits, and parking meters.

**Live Demo**: Open `index.html` in your browser or run the local development server.

## Features

### Core Functionality
- **Interactive Map**: Leaflet-based map with OpenStreetMap tiles, bounded to SF Bay Area
- **GPS-Aware**: Auto-centers on your location with live position tracking
- **Parking Data Layers**:
  - Parking permit zones (RPP zones A-Z) - Color-coded by zone
  - Street cleaning schedules - Color-coded by day of week
  - Time-limited parking - Visual indicators
  - Parking meters - Clustered markers for performance
  - Accessible parking (blue zones)
- **Address Search**: Find any San Francisco address with Nominatim geocoding
- **Advanced Filtering**:
  - Filter RPP zones by zone letter
  - Filter street cleaning by day of week
  - Filter meters by cap color
- **Click for Details**: Click any feature to see detailed information
- **Hover Effects**: Features highlight on hover

### Performance & Reliability
- **Dual Caching**: In-memory + localStorage for speed and offline capability
- **Offline Support**: Works without network using cached data
- **Smart Loading**: Lazy loads data only when layers are enabled
- **Marker Clustering**: Efficient rendering of thousands of parking meters
- **Network Monitoring**: Auto-detects online/offline status
- **Error Handling**: Graceful failures with retry options

### Mobile-Friendly
- **Responsive Design**: Works on desktop, tablet, and mobile
- **Touch-Optimized**: Large touch targets, swipe-friendly panels
- **Bottom Sheet UI**: Collapsible layer panel on mobile
- **GPS Tracking**: Shows your current location on the map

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
- Node.js 18+ (optional, only for running tests)

### Quick Start

The simplest way to run the app:

```bash
# Clone the repository
git clone <repository-url>
cd sfpark

# Start a web server (any of these work)
python3 -m http.server 8000
# or
python -m http.server 8000
# or
npx http-server -p 8000

# Open in browser
open http://localhost:8000
```

That's it! No build step, no dependencies to install (for the app itself).

### Installing Test Dependencies

Only needed if you want to run tests:

```bash
# Install test frameworks
npm install

# Install Playwright browsers (for E2E tests)
npx playwright install
```

## Usage Guide

### Basic Usage

1. **Open the app** - The map loads centered on San Francisco (or your location if GPS is enabled)
2. **Enable layers** - Check the boxes in the layer panel:
   - "Parking Permit Zones" - See RPP zones
   - "Street Cleaning" - See cleaning schedules
   - "Parking Meters" - See meter locations
   - "Accessible Parking" - See blue zones
3. **Click features** - Click any line or marker to see details
4. **Search** - Type an address in the search bar
5. **Filter** - Use the filter controls that appear when layers are enabled

### Advanced Features

#### GPS Location
- Allow location access when prompted
- Your position shows as a blue dot
- Click the recenter button (⊙) to return to your location
- Position updates automatically as you move

#### Filtering Data
- **RPP Zones**: Select one or more zones from the multi-select
- **Street Cleaning**: Check/uncheck days to show only those days
- **Parking Meters**: Select a cap color from the dropdown
- Click "Clear Filters" to reset

#### Offline Mode
- Data is automatically cached in localStorage
- If you lose network connection, cached data is used
- A warning banner shows when using stale data
- Click "Refresh" to force-reload when back online

#### Search
- Type at least 3 characters
- Results appear below search box
- Click a result to navigate there
- A red marker shows the searched location

### Testing

### Unit Tests (Vitest)

```bash
# Run unit tests
npm test

# Run with UI
npm run test:ui

# Run with coverage
npm run test:coverage
```

### E2E Tests (Playwright)

```bash
# Run all E2E tests across all browsers
npm run test:e2e

# Run specific browser
npm run test:e2e -- --project=chromium

# Run in headed mode (see browser)
npm run test:e2e -- --headed

# Run specific test file
npm run test:e2e tests/e2e/map-loading.spec.js

# Run with UI (interactive mode)
npm run test:e2e:ui
```

### Test Coverage

The E2E test suite covers:
- ✅ Map loading and initialization
- ✅ GPS/geolocation features
- ✅ Layer toggling and visibility
- ✅ Data caching (localStorage)
- ✅ Address search (Nominatim)
- ✅ Dynamic filter generation
- ✅ Filter application and clearing
- ✅ Click interactions and popups
- ✅ Mobile responsiveness
- ✅ Network status changes

Tests run on 5 browser configurations:
- Desktop: Chrome, Firefox, Safari
- Mobile: Chrome (Pixel 5), Safari (iPhone 13)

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

## Architecture

### Design Principles

1. **Zero Build Step**: Uses native ES6 modules, runs directly in browser
2. **Minimal Dependencies**: Only Leaflet.js and Leaflet.markercluster
3. **Client-Side Only**: No server needed (DataSF APIs are CORS-friendly)
4. **Progressive Enhancement**: Works without GPS, without network, degrades gracefully
5. **Mobile-First**: Responsive CSS, touch-optimized, works on all devices

### Key Components

- **`src/main.js`**: App initialization and orchestration
- **`src/map.js`**: Leaflet map setup with SF bounds restriction
- **`src/geolocation.js`**: GPS tracking and user position
- **`src/dataLoader.js`**: Dual caching (memory + localStorage) with offline fallback
- **`src/layers.js`**: Layer management, styling, filtering, popups
- **`src/ui.js`**: UI controls, search, filters, error notifications
- **`src/utils.js`**: Helper functions (geocoding, formatting, etc.)

### Data Flow

```
User Action → UIController → LayerManager → DataLoader → DataSF API
                    ↓              ↓              ↓
              Update UI     Update Map      Cache Data
```

### Caching Strategy

1. **Check in-memory cache** (fastest)
2. **Check localStorage cache** (persistent)
3. **Fetch from network** (if cache miss or expired)
4. **Fallback to stale cache** (if network fails)

Cache duration: 24 hours

## Performance

- **Lazy Loading**: Data fetched only when layer is enabled
- **Marker Clustering**: Parking meters use Leaflet.markercluster for ~2000+ markers
- **Efficient Rendering**: GeoJSON layers rendered by Leaflet with optimizations
- **Debounced Search**: 300ms debounce on search input
- **Bounded Tiles**: Only loads OSM tiles within SF Bay Area
- **Memory Management**: Layers removed from map when toggled off

## Browser Support

### Tested Browsers
- ✅ Chrome/Edge 90+ (desktop and mobile)
- ✅ Firefox 89+
- ✅ Safari 14+ (desktop and iOS)

### Required Features
- ES6 modules (all modern browsers)
- Geolocation API (optional, app works without it)
- localStorage (fallback to memory-only caching)
- Fetch API (all modern browsers)

## Troubleshooting

### Map doesn't load
- Check browser console for errors
- Ensure JavaScript is enabled
- Try refreshing the page (Ctrl+R or Cmd+R)
- Use the retry button if initialization fails

### GPS not working
- Allow location access when browser prompts
- Check browser settings for location permissions
- App works fine without GPS (uses SF center)

### Data not loading
- Check network connection
- Try the "Refresh" button to clear cache
- Check browser console for API errors
- DataSF APIs may be temporarily unavailable

### Mobile issues
- Use a modern mobile browser (Chrome, Safari)
- Ensure JavaScript is enabled
- Try landscape orientation for more space

## Contributing

Contributions are welcome! Please follow these guidelines:

1. **Write tests** for new features (unit + E2E)
2. **Follow existing code style** (ES6, no semicolons, descriptive names)
3. **Keep commits atomic** with clear messages
4. **Update documentation** as needed
5. **Test on mobile** before submitting

### Development Workflow

```bash
# Make changes to source files
# Test locally
npm run dev

# Run tests
npm test
npm run test:e2e

# Commit with descriptive message
git commit -m "Add feature: description"
```

## License

MIT License - See [LICENSE](LICENSE) file for details.

## Acknowledgments

- **Data**: [San Francisco Open Data](https://data.sfgov.org/) (DataSF)
- **Maps**: [OpenStreetMap](https://www.openstreetmap.org/) contributors
- **Mapping Library**: [Leaflet.js](https://leafletjs.com/)
- **Marker Clustering**: [Leaflet.markercluster](https://github.com/Leaflet/Leaflet.markercluster)
- **Geocoding**: [Nominatim](https://nominatim.org/) (OpenStreetMap)

## Future Enhancements

Potential features for future versions:

- [ ] Unit tests with Vitest
- [ ] Export data as CSV/GeoJSON
- [ ] Print-friendly map view
- [ ] Time-based filters ("Can I park here on Tuesday at 3pm?")
- [ ] Compare multiple zones side-by-side
- [ ] Save favorite locations
- [ ] PWA support (install as app)
- [ ] Dark mode
- [ ] Multiple language support
- [ ] Parking availability predictions (if data becomes available)

---

**Built with ❤️ for San Francisco residents and visitors**
