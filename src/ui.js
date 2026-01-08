/**
 * UI controller for handling user interactions
 * Manages search, layer toggles, filters, popups, and other UI elements
 */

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
        console.log(`Searching for: ${query}`);

        // TODO: Implement Nominatim geocoding
        // - Build search URL with SF bounds
        // - Fetch results
        // - Display in search results dropdown
        // - Handle result selection and navigation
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
