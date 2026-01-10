/**
 * UI controller for handling user interactions
 * Manages search, layer toggles, filters, popups, and other UI elements
 */

import { buildGeocodingURL, extractUniqueValues } from './utils.js';

export class UIController {
    constructor(map, layerManager, geolocation, dataLoader) {
        this.map = map;
        this.layerManager = layerManager;
        this.geolocation = geolocation;
        this.dataLoader = dataLoader;
        this.activeFilters = new Map(); // Track active filters per layer

        this.initializeEventListeners();
    }

    /**
     * Initialize all event listeners
     */
    initializeEventListeners() {
        // Panel toggle for mobile
        this.initializePanelToggle();

        // Disable all layer checkboxes initially (enabled when data loads)
        this.disableAllLayerCheckboxes();

        // Layer toggles
        this.initializeLayerToggles();

        // Day filter dropdown for street sweeping
        this.initializeDayFilterDropdown();

        // Search
        this.initializeSearch();

        // GPS button in search bar
        this.initializeGPSButton();

        // Refresh button
        this.initializeRefreshButton();

        console.log('UI event listeners initialized');
    }

    /**
     * Initialize day filter dropdown for street sweeping
     */
    initializeDayFilterDropdown() {
        const sweepingCheckbox = document.getElementById('layer-sweeping');
        const filterBtn = document.getElementById('sweeping-filter-btn');
        const dropdown = document.getElementById('sweeping-filter-dropdown');
        const selectAllBtn = document.getElementById('select-all-days');
        const clearAllBtn = document.getElementById('clear-all-days');
        const dayCheckboxes = document.querySelectorAll('.filter-sweeping-day');

        if (!sweepingCheckbox || !filterBtn || !dropdown) return;

        // Restore day filter selections from localStorage
        dayCheckboxes.forEach(checkbox => {
            const day = checkbox.value;
            const savedState = localStorage.getItem(`sfpark-day-${day}`);
            if (savedState !== null) {
                checkbox.checked = savedState === 'true';
            }
        });

        // Sync initial state (in case browser persisted checkbox state across reload)
        filterBtn.disabled = !sweepingCheckbox.checked;

        // Enable/disable filter button based on checkbox state
        sweepingCheckbox.addEventListener('change', () => {
            filterBtn.disabled = !sweepingCheckbox.checked;
            if (!sweepingCheckbox.checked) {
                dropdown.classList.remove('show');
                filterBtn.classList.remove('active');
            }
        });

        // Position dropdown with fixed positioning to escape container overflow
        // Right-aligned since controls are at right edge of screen
        const positionDropdown = () => {
            const rect = filterBtn.getBoundingClientRect();
            const viewportHeight = window.innerHeight;
            const dropdownHeight = 280; // approximate max height

            dropdown.style.position = 'fixed';
            // Align right edge of dropdown with right edge of button
            dropdown.style.right = `${window.innerWidth - rect.right}px`;
            dropdown.style.left = 'auto';
            dropdown.style.minWidth = `${rect.width}px`;

            // Position above or below based on available space
            if (rect.bottom + dropdownHeight > viewportHeight && rect.top > dropdownHeight) {
                // Position above
                dropdown.style.top = 'auto';
                dropdown.style.bottom = `${viewportHeight - rect.top + 4}px`;
            } else {
                // Position below
                dropdown.style.top = `${rect.bottom + 4}px`;
                dropdown.style.bottom = 'auto';
            }
        };

        // Toggle dropdown
        filterBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = !dropdown.classList.contains('show');
            if (willOpen) {
                positionDropdown();
            }
            dropdown.classList.toggle('show', willOpen);
            filterBtn.classList.toggle('active', willOpen);
        });

        // Reposition on scroll/resize while open
        const reposition = () => {
            if (dropdown.classList.contains('show')) {
                positionDropdown();
            }
        };
        window.addEventListener('scroll', reposition, true);
        window.addEventListener('resize', reposition);

        // Close dropdown when clicking outside
        document.addEventListener('click', (e) => {
            if (!dropdown.contains(e.target) && e.target !== filterBtn) {
                dropdown.classList.remove('show');
                filterBtn.classList.remove('active');
            }
        });

        // Prevent dropdown from closing when clicking inside
        dropdown.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        // Intercept scroll events inside dropdown to prevent map zoom/pan
        dropdown.addEventListener('wheel', (e) => {
            e.stopPropagation();
        }, { passive: true });

        // Intercept touch events for mobile scrolling
        dropdown.addEventListener('touchstart', (e) => {
            e.stopPropagation();
        }, { passive: true });

        dropdown.addEventListener('touchmove', (e) => {
            e.stopPropagation();
        }, { passive: true });

        // Apply filters when day checkboxes change
        dayCheckboxes.forEach(checkbox => {
            checkbox.addEventListener('change', () => {
                // Save day selection to localStorage
                localStorage.setItem(`sfpark-day-${checkbox.value}`, checkbox.checked);
                this.applyLayerFilters('streetSweeping');
            });
        });

        // Select all days
        selectAllBtn.addEventListener('click', () => {
            dayCheckboxes.forEach(cb => {
                cb.checked = true;
                localStorage.setItem(`sfpark-day-${cb.value}`, true);
            });
            this.applyLayerFilters('streetSweeping');
        });

        // Clear all days
        clearAllBtn.addEventListener('click', () => {
            dayCheckboxes.forEach(cb => {
                cb.checked = false;
                localStorage.setItem(`sfpark-day-${cb.value}`, false);
            });
            this.applyLayerFilters('streetSweeping');
        });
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

        // Restore layer states from localStorage
        layerCheckboxes.forEach(checkbox => {
            const layerName = checkbox.dataset.layer;
            const savedState = localStorage.getItem(`sfpark-layer-${layerName}`);
            if (savedState !== null) {
                checkbox.checked = savedState === 'true';
            }
        });

        layerCheckboxes.forEach(checkbox => {
            checkbox.addEventListener('change', async (e) => {
                const layerName = e.target.dataset.layer;
                const isChecked = e.target.checked;

                // Save layer state to localStorage
                localStorage.setItem(`sfpark-layer-${layerName}`, isChecked);

                try {
                    await this.layerManager.toggleLayer(layerName, isChecked);

                    // Generate filters for this layer if just enabled
                    if (isChecked) {
                        this.generateFiltersForLayer(layerName);
                    } else {
                        this.removeFiltersForLayer(layerName);
                    }
                } catch (error) {
                    console.error(`Failed to toggle ${layerName}:`, error);
                    // Revert checkbox state
                    e.target.checked = !isChecked;
                    localStorage.setItem(`sfpark-layer-${layerName}`, !isChecked);

                    // Show appropriate error message
                    if (error.message && error.message.includes('no valid geographic data')) {
                        this.showErrorNotification(`${layerName} has no data available`);
                    } else {
                        this.showErrorNotification(`Failed to load ${layerName}`);
                    }
                }
            });
        });
    }

    /**
     * Disable all layer checkboxes (during data loading)
     */
    disableAllLayerCheckboxes() {
        const checkboxes = document.querySelectorAll('[data-layer]');
        checkboxes.forEach(checkbox => {
            checkbox.disabled = true;
            // Store original checked state for later sync
            checkbox.dataset.pendingState = checkbox.checked ? 'true' : 'false';
        });
    }

    /**
     * Enable a specific layer checkbox when its data is loaded
     * @param {string} layerName Name of the layer
     * @param {boolean} hasValidData Whether the layer has valid geographic data
     */
    enableLayerCheckbox(layerName, hasValidData = true) {
        const checkbox = document.querySelector(`[data-layer="${layerName}"]`);
        if (!checkbox) return;

        if (!hasValidData) {
            // Mark as unavailable
            checkbox.disabled = true;
            checkbox.dataset.unavailable = 'true';

            // Add visual indication
            const label = checkbox.closest('label');
            if (label) {
                const unavailableNote = document.createElement('span');
                unavailableNote.className = 'unavailable-note';
                unavailableNote.textContent = '(No data available)';
                unavailableNote.style.cssText = 'font-size: 12px; color: #999; margin-left: 8px;';
                label.appendChild(unavailableNote);
            }

            console.warn(`✗ ${layerName} marked as unavailable (no valid data)`);
            return;
        }

        checkbox.disabled = false;
        console.log(`✓ ${layerName} checkbox enabled`);

        // Check if checkbox was checked before (browser state persistence)
        // and sync with actual layer state
        const wasPreviouslyChecked = checkbox.dataset.pendingState === 'true';
        if (wasPreviouslyChecked && checkbox.checked) {
            console.log(`Syncing persisted state for ${layerName} - enabling layer`);
            // Trigger the layer to actually show
            this.layerManager.toggleLayer(layerName, true)
                .then(() => this.generateFiltersForLayer(layerName))
                .catch(error => {
                    console.error(`Failed to sync ${layerName}:`, error);
                    checkbox.checked = false;

                    // If it's a "no valid data" error, mark as unavailable
                    if (error.message && error.message.includes('no valid geographic data')) {
                        this.enableLayerCheckbox(layerName, false);
                    }
                });
        }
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
     * Initialize GPS button in search bar
     */
    initializeGPSButton() {
        const gpsBtn = document.getElementById('gps-search-btn');
        if (!gpsBtn) return;

        gpsBtn.addEventListener('click', async () => {
            try {
                // Request geolocation permission and center map
                const position = await this.geolocation.getCurrentPosition();
                if (position) {
                    this.map.setView([position.lat, position.lng], 16);
                }
            } catch (error) {
                console.error('Failed to get GPS location:', error);
                this.showErrorNotification('Unable to access your location. Please check your browser permissions.');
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

    /**
     * Generate filter controls for a layer
     * @param {string} layerName Name of the layer
     */
    generateFiltersForLayer(layerName) {
        const filtersContainer = document.getElementById('filters-container');
        if (!filtersContainer) return;

        // Get layer data
        const layerData = this.layerManager.getLayerData(layerName);
        if (!layerData || !layerData.features) return;

        // Check if filters already exist for this layer
        if (document.getElementById(`filter-${layerName}`)) {
            return; // Already generated
        }

        // Create filter group
        const filterGroup = document.createElement('div');
        filterGroup.className = 'filter-group';
        filterGroup.id = `filter-${layerName}`;

        const title = document.createElement('h4');
        title.textContent = this.getLayerDisplayName(layerName);
        filterGroup.appendChild(title);

        // Generate appropriate filters based on layer type
        switch (layerName) {
            case 'parkingRegulations':
                this.generateRPPFilters(filterGroup, layerData);
                break;

            case 'streetSweeping':
                this.generateSweepingFilters(filterGroup, layerData);
                break;

            case 'parkingMeters':
                this.generateMeterFilters(filterGroup, layerData);
                break;

            case 'blueZones':
                // Blue zones typically don't need filters
                break;
        }

        // Add clear filters button
        if (filterGroup.children.length > 1) {
            const clearBtn = document.createElement('button');
            clearBtn.textContent = 'Clear Filters';
            clearBtn.className = 'btn-link';
            clearBtn.onclick = () => this.clearFiltersForLayer(layerName);
            filterGroup.appendChild(clearBtn);

            filtersContainer.appendChild(filterGroup);
        }
    }

    /**
     * Generate filters for parking regulations
     * @param {HTMLElement} container Container element
     * @param {Object} layerData GeoJSON data
     */
    generateRPPFilters(container, layerData) {
        // Extract unique RPP zones
        const zones = extractUniqueValues(layerData, 'properties.rpp_zone')
            .filter(z => z && z.trim() !== '');

        if (zones.length > 0) {
            const select = document.createElement('select');
            select.id = 'filter-rpp-zone';
            select.multiple = true;
            select.size = Math.min(zones.length, 5);

            zones.forEach(zone => {
                const option = document.createElement('option');
                option.value = zone;
                option.textContent = `Zone ${zone}`;
                select.appendChild(option);
            });

            select.addEventListener('change', () => {
                this.applyLayerFilters('parkingRegulations');
            });

            const label = document.createElement('label');
            label.textContent = 'RPP Zone:';
            label.appendChild(select);
            container.appendChild(label);
        }
    }

    /**
     * Generate filters for street sweeping
     * @param {HTMLElement} container Container element
     * @param {Object} layerData GeoJSON data
     */
    generateSweepingFilters(container, layerData) {
        // Filters are now inline in the layer toggle (see day-filter-dropdown in HTML)
        // No need to generate separate filter section
    }

    /**
     * Generate filters for parking meters
     * @param {HTMLElement} container Container element
     * @param {Object} layerData GeoJSON data
     */
    generateMeterFilters(container, layerData) {
        // Extract unique cap colors
        const colors = extractUniqueValues(layerData, 'properties.cap_color')
            .filter(c => c && c.trim() !== '');

        if (colors.length > 0) {
            const select = document.createElement('select');
            select.id = 'filter-meter-color';

            const defaultOption = document.createElement('option');
            defaultOption.value = '';
            defaultOption.textContent = 'All colors';
            select.appendChild(defaultOption);

            colors.forEach(color => {
                const option = document.createElement('option');
                option.value = color;
                option.textContent = color;
                select.appendChild(option);
            });

            select.addEventListener('change', () => {
                this.applyLayerFilters('parkingMeters');
            });

            const label = document.createElement('label');
            label.textContent = 'Cap Color:';
            label.appendChild(select);
            container.appendChild(label);
        }
    }

    /**
     * Apply filters for a specific layer
     * @param {string} layerName Name of the layer
     */
    applyLayerFilters(layerName) {
        const filters = this.collectFiltersForLayer(layerName);
        this.activeFilters.set(layerName, filters);
        this.layerManager.applyFilters(layerName, filters);
    }

    /**
     * Collect current filter values for a layer
     * @param {string} layerName Name of the layer
     * @returns {Object} Filter criteria
     */
    collectFiltersForLayer(layerName) {
        const filters = {};

        switch (layerName) {
            case 'parkingRegulations': {
                const zoneSelect = document.getElementById('filter-rpp-zone');
                if (zoneSelect) {
                    const selectedZones = Array.from(zoneSelect.selectedOptions)
                        .map(opt => opt.value);
                    if (selectedZones.length > 0) {
                        filters.rpp_zone = selectedZones;
                    }
                }
                break;
            }

            case 'streetSweeping': {
                const dayCheckboxes = document.querySelectorAll('.filter-sweeping-day:checked');
                const selectedDays = Array.from(dayCheckboxes).map(cb => cb.value);
                // If no days selected, use empty array to hide all
                // If all 8 days selected (0-6 + Holiday), don't filter (show all)
                // Otherwise, filter by selected days
                if (selectedDays.length === 0) {
                    filters.weekday = []; // Empty array = hide all
                } else if (selectedDays.length < 8) {
                    filters.weekday = selectedDays;
                }
                break;
            }

            case 'parkingMeters': {
                const colorSelect = document.getElementById('filter-meter-color');
                if (colorSelect && colorSelect.value) {
                    filters.cap_color = colorSelect.value;
                }
                break;
            }
        }

        return filters;
    }

    /**
     * Clear filters for a layer
     * @param {string} layerName Name of the layer
     */
    clearFiltersForLayer(layerName) {
        this.activeFilters.delete(layerName);
        this.layerManager.clearFilters(layerName);

        // Reset filter UI
        switch (layerName) {
            case 'parkingRegulations': {
                const zoneSelect = document.getElementById('filter-rpp-zone');
                if (zoneSelect) {
                    zoneSelect.selectedIndex = -1;
                }
                break;
            }

            case 'streetSweeping': {
                const dayCheckboxes = document.querySelectorAll('.filter-sweeping-day');
                dayCheckboxes.forEach(cb => cb.checked = true);
                break;
            }

            case 'parkingMeters': {
                const colorSelect = document.getElementById('filter-meter-color');
                if (colorSelect) {
                    colorSelect.selectedIndex = 0;
                }
                break;
            }
        }
    }

    /**
     * Remove filter controls for a layer
     * @param {string} layerName Name of the layer
     */
    removeFiltersForLayer(layerName) {
        const filterGroup = document.getElementById(`filter-${layerName}`);
        if (filterGroup) {
            filterGroup.remove();
        }
        this.activeFilters.delete(layerName);
    }

    /**
     * Get display name for a layer
     * @param {string} layerName Internal layer name
     * @returns {string} Display name
     */
    getLayerDisplayName(layerName) {
        const names = {
            parkingRegulations: 'Parking Regulations',
            streetSweeping: 'Street Cleaning',
            parkingMeters: 'Parking Meters',
            blueZones: 'Accessible Parking'
        };
        return names[layerName] || layerName;
    }

    /**
     * Show error notification
     * @param {string} message Error message
     */
    showErrorNotification(message) {
        // Create notification element
        const notification = document.createElement('div');
        notification.className = 'error-notification';
        notification.textContent = message;
        notification.style.cssText = `
            position: fixed;
            top: 80px;
            left: 50%;
            transform: translateX(-50%);
            background: #f44336;
            color: white;
            padding: 12px 24px;
            border-radius: 8px;
            box-shadow: 0 4px 16px rgba(0,0,0,0.2);
            z-index: 10000;
            animation: slideDown 0.3s ease;
        `;

        document.body.appendChild(notification);

        // Remove after 3 seconds
        setTimeout(() => {
            notification.style.opacity = '0';
            notification.style.transition = 'opacity 0.3s';
            setTimeout(() => notification.remove(), 300);
        }, 3000);
    }
}
