/**
 * UI controller for handling user interactions
 * Manages search, layer toggles, filters, popups, and other UI elements
 */

import { buildGeocodingURL } from './utils.js';

export class UIController {
    constructor(map, layerManager, geolocation, dataLoader) {
        this.map = map;
        this.layerManager = layerManager;
        this.geolocation = geolocation;
        this.dataLoader = dataLoader;

        this.initializeEventListeners();
    }

    /**
     * Initialize all event listeners
     */
    initializeEventListeners() {
        // Panel toggle for mobile
        this.initializePanelToggle();

        // Layer toggles
        this.initializeLayerToggles();

        // Search
        this.initializeSearch();

        // Refresh button
        this.initializeRefreshButton();

        console.log('UI event listeners initialized');
    }

    /**
     * Initialize panel toggle for mobile
     */
    initializePanelToggle() {
        const panelToggle = document.getElementById('panel-toggle');
        const controlPanel = document.getElementById('layer-controls');

        if (panelToggle && controlPanel) {
            panelToggle.addEventListener('click', () => {
                controlPanel.classList.toggle('expanded');
            });

            // Also toggle when clicking header on mobile
            const header = controlPanel.querySelector('.panel-header');
            if (header) {
                header.addEventListener('click', (e) => {
                    if (window.innerWidth < 768 && e.target !== panelToggle) {
                        controlPanel.classList.toggle('expanded');
                    }
                });
            }
        }
    }

    /**
     * Initialize layer toggle checkboxes
     */
    initializeLayerToggles() {
        const layerCheckboxes = document.querySelectorAll('[data-layer]');

        layerCheckboxes.forEach(checkbox => {
            checkbox.addEventListener('change', async (e) => {
                const layerName = e.target.dataset.layer;
                const isChecked = e.target.checked;

                try {
                    await this.layerManager.toggleLayer(layerName, isChecked);
                } catch (error) {
                    console.error(`Failed to toggle ${layerName}:`, error);
                    // Revert checkbox state
                    e.target.checked = !isChecked;
                    // TODO: Show error message to user
                }
            });
        });
    }

    /**
     * Initialize search functionality
     */
    initializeSearch() {
        const searchInput = document.getElementById('search-input');
        const searchResults = document.getElementById('search-results');

        if (!searchInput || !searchResults) return;

        let debounceTimer;

        searchInput.addEventListener('input', (e) => {
            clearTimeout(debounceTimer);

            const query = e.target.value.trim();

            if (query.length < 3) {
                searchResults.classList.add('hidden');
                return;
            }

            // Debounce search
            debounceTimer = setTimeout(async () => {
                await this.performSearch(query);
            }, 300);
        });

        // Close results when clicking outside
        document.addEventListener('click', (e) => {
            if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
                searchResults.classList.add('hidden');
            }
        });
    }

    /**
     * Perform geocoding search
     * @param {string} query Search query
     */
    async performSearch(query) {
        const searchResults = document.getElementById('search-results');
        if (!searchResults) return;

        try {
            // Show loading state
            searchResults.innerHTML = '<div class="search-result">Searching...</div>';
            searchResults.classList.remove('hidden');

            // Build URL with SF bounds
            const url = buildGeocodingURL(query);

            // Fetch results from Nominatim
            const response = await fetch(url, {
                headers: {
                    'User-Agent': 'SF Park App (Educational)'
                }
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const results = await response.json();

            // Display results
            this.displaySearchResults(results);

        } catch (error) {
            console.error('Search failed:', error);
            searchResults.innerHTML = '<div class="search-result">Search failed. Please try again.</div>';
        }
    }

    /**
     * Display search results in dropdown
     * @param {Array} results Array of Nominatim result objects
     */
    displaySearchResults(results) {
        const searchResults = document.getElementById('search-results');
        if (!searchResults) return;

        if (!results || results.length === 0) {
            searchResults.innerHTML = '<div class="search-result">No results found</div>';
            return;
        }

        // Clear previous results
        searchResults.innerHTML = '';

        results.forEach(result => {
            const resultEl = document.createElement('div');
            resultEl.className = 'search-result';

            const nameEl = document.createElement('div');
            nameEl.className = 'search-result-name';
            nameEl.textContent = result.display_name.split(',')[0];

            const addressEl = document.createElement('div');
            addressEl.className = 'search-result-address';
            addressEl.textContent = result.display_name;

            resultEl.appendChild(nameEl);
            resultEl.appendChild(addressEl);

            // Add click handler
            resultEl.addEventListener('click', () => {
                this.selectSearchResult(result);
            });

            searchResults.appendChild(resultEl);
        });

        searchResults.classList.remove('hidden');
    }

    /**
     * Handle search result selection
     * @param {Object} result Nominatim result object
     */
    selectSearchResult(result) {
        const lat = parseFloat(result.lat);
        const lng = parseFloat(result.lon);

        // Navigate to location
        this.map.setView([lat, lng], 17, {
            animate: true,
            duration: 0.5
        });

        // Add temporary marker
        if (this.searchMarker) {
            this.map.removeLayer(this.searchMarker);
        }

        this.searchMarker = L.marker([lat, lng], {
            icon: L.divIcon({
                className: 'search-marker',
                html: '<div style="width: 30px; height: 30px; background: #f44336; border: 3px solid white; border-radius: 50%; box-shadow: 0 2px 8px rgba(0,0,0,0.3);"></div>',
                iconSize: [36, 36],
                iconAnchor: [18, 18]
            })
        }).addTo(this.map);

        // Add popup
        this.searchMarker.bindPopup(result.display_name).openPopup();

        // Hide search results
        const searchResults = document.getElementById('search-results');
        if (searchResults) {
            searchResults.classList.add('hidden');
        }

        // Clear search input
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.value = '';
        }
    }

    /**
     * Initialize refresh button
     */
    initializeRefreshButton() {
        const refreshBtn = document.getElementById('refresh-data');

        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                console.log('Refreshing data...');

                try {
                    // Clear all caches
                    this.dataLoader.clearAllCache();

                    // Hide stale warning
                    this.dataLoader.hideStaleDataWarning();

                    // Reload visible layers
                    // TODO: Implement layer reloading

                    // Update last update time
                    this.updateLastUpdateTime();

                } catch (error) {
                    console.error('Failed to refresh data:', error);
                }
            });
        }
    }

    /**
     * Update last update time display
     */
    updateLastUpdateTime() {
        const lastUpdateEl = document.getElementById('last-update');
        if (lastUpdateEl) {
            const now = new Date();
            lastUpdateEl.textContent = now.toLocaleTimeString();
        }
    }

    /**
     * Show a popup with feature information
     * @param {Object} feature GeoJSON feature
     * @param {L.LatLng} latlng Location to show popup
     */
    showPopup(feature, latlng) {
        const content = this.createPopupContent(feature);

        L.popup()
            .setLatLng(latlng)
            .setContent(content)
            .openOn(this.map);
    }

    /**
     * Create popup HTML content from feature properties
     * @param {Object} feature GeoJSON feature
     * @returns {string} HTML content
     */
    createPopupContent(feature) {
        const props = feature.properties;

        // TODO: Create appropriate popup content based on feature type
        return `
            <div class="popup-content">
                <h3>Feature Details</h3>
                <pre>${JSON.stringify(props, null, 2)}</pre>
            </div>
        `;
    }

    /**
     * Update feature count display for a layer
     * @param {string} layerName Name of the layer
     * @param {number} count Number of features
     */
    updateFeatureCount(layerName, count) {
        const countEl = document.querySelector(`[data-count="${layerName}"]`);
        if (countEl) {
            countEl.textContent = `(${count.toLocaleString()})`;
        }
    }
}
