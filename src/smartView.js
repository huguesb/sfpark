/**
 * Smart view controller for date-aware street sweeping and permit zone filtering
 */

export class SmartViewController {
    constructor(map, layerManager, uiController) {
        this.map = map;
        this.layerManager = layerManager;
        this.uiController = uiController;
        this.currentMode = 'simple';  // 'simple' or 'detailed'
        this.selectedZone = null;
        this.predictedDay = null;  // null = use current day
        this.predictedTime = null;  // null = use current time

        this.initializeControls();
        this.initializeSmartColors();
        this.startTimeUpdateInterval();
    }

    /**
     * Initialize smart view controls
     */
    initializeControls() {
        // Create control panel
        const controlPanel = document.createElement('div');
        controlPanel.className = 'smart-controls';
        controlPanel.innerHTML = `
            <div class="smart-controls-inner">
                <div class="control-row">
                    <label for="rpp-zone-select">Permit Zone(s):</label>
                    <div class="custom-select-wrapper">
                        <button type="button" id="rpp-zone-select" class="custom-select-button">
                            <span id="rpp-zone-display">Show all</span>
                            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
                                <path d="M2 4l4 4 4-4z"/>
                            </svg>
                        </button>
                        <div id="rpp-zone-dropdown" class="custom-select-dropdown hidden">
                            ${this.generateZoneOptionsCustom()}
                        </div>
                    </div>
                </div>
                <div class="control-row">
                    <button id="view-toggle" class="view-toggle-btn">
                        Switch to Detailed View
                    </button>
                </div>
                <div class="control-row time-controls" id="simple-time-controls">
                    <label class="time-label">Safe to park:</label>
                    <select id="predict-day">
                        <option value="0">Sun</option>
                        <option value="1">Mon</option>
                        <option value="2">Tue</option>
                        <option value="3">Wed</option>
                        <option value="4">Thu</option>
                        <option value="5">Fri</option>
                        <option value="6">Sat</option>
                    </select>
                    <input type="time" id="predict-time" />
                    <button type="button" id="time-reset-btn" class="time-reset-btn" title="Reset to current time">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M2 8a6 6 0 1 1 1.5 4"/>
                            <path d="M2 12V8h4"/>
                        </svg>
                    </button>
                </div>

                <!-- Color legend (only visible in simple mode) -->
                <div class="color-legend" id="simple-color-legend">
                    <div class="legend-item"><span class="legend-color" style="background:#ff0000"></span>Cleaning now</div>
                    <div class="legend-item"><span class="legend-color" style="background:#ffa500"></span>Cleaning today</div>
                    <div class="legend-item"><span class="legend-color" style="background:#ffff00"></span>Cleaning tomorrow</div>
                    <div class="legend-item"><span class="legend-color" style="background:#00ff00"></span>Safe 2+ days</div>
                </div>

                <!-- Layer toggles (only visible in detailed mode) -->
                <div id="detailed-layers" class="detailed-layers hidden">
                    <div class="layers-header">Layers</div>
                    <div class="layer-toggle">
                        <label>
                            <input type="checkbox" data-layer="streetSweeping" id="layer-sweeping">
                            <span>Street Cleaning</span>
                            <span class="feature-count" data-count="streetSweeping"></span>
                        </label>
                        <button class="day-filter-btn" id="sweeping-filter-btn" disabled title="Filter by day">
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                                <path d="M3 6l5 5 5-5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                            </svg>
                        </button>
                        <div class="day-filter-dropdown" id="sweeping-filter-dropdown">
                            <div class="day-filter-header">Filter Days:</div>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Monday" class="filter-sweeping-day" checked>
                                <span>Monday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Tuesday" class="filter-sweeping-day" checked>
                                <span>Tuesday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Wednesday" class="filter-sweeping-day" checked>
                                <span>Wednesday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Thursday" class="filter-sweeping-day" checked>
                                <span>Thursday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Friday" class="filter-sweeping-day" checked>
                                <span>Friday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Saturday" class="filter-sweeping-day" checked>
                                <span>Saturday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="Sunday" class="filter-sweeping-day" checked>
                                <span>Sunday</span>
                            </label>
                            <div class="day-filter-actions">
                                <button class="day-filter-action" id="select-all-days">All</button>
                                <button class="day-filter-action" id="clear-all-days">None</button>
                            </div>
                        </div>
                    </div>

                    <div class="layer-toggle">
                        <label>
                            <input type="checkbox" data-layer="parkingMeters" id="layer-meters">
                            <span>Parking Meters</span>
                            <span class="feature-count" data-count="parkingMeters"></span>
                        </label>
                    </div>

                    <div class="layer-toggle">
                        <label>
                            <input type="checkbox" data-layer="blueZones" id="layer-blue">
                            <span>Accessible Parking</span>
                            <span class="feature-count" data-count="blueZones"></span>
                        </label>
                    </div>
                </div>
            </div>
        `;

        // Add to map
        document.getElementById('map').appendChild(controlPanel);

        // Restore saved zone selection from localStorage, or default to "Show all"
        const savedZone = localStorage.getItem('sfpark-selected-zone');
        this.selectedZone = savedZone || null;

        // Update display with saved selection
        if (savedZone !== null) {
            this.updateZoneDisplay(savedZone);
        }

        // Set up custom dropdown with fixed positioning to escape overflow container
        const zoneButton = document.getElementById('rpp-zone-select');
        const zoneDropdown = document.getElementById('rpp-zone-dropdown');

        const positionDropdown = () => {
            const rect = zoneButton.getBoundingClientRect();
            zoneDropdown.style.position = 'fixed';
            zoneDropdown.style.top = `${rect.bottom + 4}px`;
            zoneDropdown.style.left = `${rect.left}px`;
            zoneDropdown.style.width = `${rect.width}px`;
        };

        zoneButton.addEventListener('click', (e) => {
            e.stopPropagation();
            if (zoneDropdown.classList.contains('hidden')) {
                positionDropdown();
            }
            zoneDropdown.classList.toggle('hidden');
        });

        // Reposition on scroll/resize while open
        const reposition = () => {
            if (!zoneDropdown.classList.contains('hidden')) {
                positionDropdown();
            }
        };
        window.addEventListener('scroll', reposition, true);
        window.addEventListener('resize', reposition);

        // Close dropdown when clicking outside
        document.addEventListener('click', (e) => {
            if (!zoneDropdown.contains(e.target) && e.target !== zoneButton) {
                zoneDropdown.classList.add('hidden');
            }
        });

        // Handle zone option clicks
        zoneDropdown.addEventListener('click', (e) => {
            const option = e.target.closest('.custom-select-option');
            if (option) {
                const value = option.dataset.value;
                this.setPermitZone(value);
                this.updateZoneDisplay(value);
                zoneDropdown.classList.add('hidden');
            }
        });

        // Intercept scroll events inside dropdown to prevent map zoom/pan
        zoneDropdown.addEventListener('wheel', (e) => {
            e.stopPropagation();
        }, { passive: true });

        // Intercept touch events for mobile scrolling
        zoneDropdown.addEventListener('touchstart', (e) => {
            e.stopPropagation();
        }, { passive: true });

        zoneDropdown.addEventListener('touchmove', (e) => {
            e.stopPropagation();
        }, { passive: true });

        document.getElementById('view-toggle').addEventListener('click', () => {
            this.toggleView();
        });

        // Time prediction controls
        const predictDay = document.getElementById('predict-day');
        const predictTime = document.getElementById('predict-time');
        const resetBtn = document.getElementById('time-reset-btn');

        // Initialize to current time
        this.resetToCurrentTime();

        predictDay.addEventListener('change', (e) => {
            this.setPredictedTime(parseInt(e.target.value), predictTime.value);
        });

        predictTime.addEventListener('change', (e) => {
            this.setPredictedTime(parseInt(predictDay.value), e.target.value);
        });

        // Reset button handler
        resetBtn.addEventListener('click', () => {
            this.resetToCurrentTime();
            this.refreshStreetSweeping();
        });
    }

    /**
     * Reset time controls to current day/time
     */
    resetToCurrentTime() {
        const now = new Date();
        const predictDay = document.getElementById('predict-day');
        const predictTime = document.getElementById('predict-time');

        predictDay.value = String(now.getDay());
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        predictTime.value = `${hours}:${minutes}`;

        this.predictedDay = now.getDay();
        this.predictedTime = `${hours}:${minutes}`;

        // Update cached values for color calculations
        this._cacheCurrentTime();
    }

    /**
     * Set predicted time for smart view
     * @param {number} dayValue Day of week (0-6)
     * @param {string} timeValue Time in HH:MM format
     */
    setPredictedTime(dayValue, timeValue) {
        this.predictedDay = dayValue;
        this.predictedTime = timeValue;

        // Update cached values and refresh colors
        this._cacheCurrentTime();
        this.refreshStreetSweeping();
    }

    /**
     * Check if current selection matches real current time (for auto-refresh logic)
     * @returns {boolean}
     */
    isShowingCurrentTime() {
        const now = new Date();
        return this.predictedDay === now.getDay() &&
               this.predictedTime === `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }

    /**
     * Start interval to update time display if showing current time
     */
    startTimeUpdateInterval() {
        // Track last refresh state to avoid unnecessary re-renders
        this._lastRefreshDay = new Date().getDay();
        this._lastRefreshHour = new Date().getHours();

        // Update every minute
        setInterval(() => {
            // Only auto-update if still showing current time in simple mode
            if (this.isShowingCurrentTime() && this.currentMode === 'simple') {
                const now = new Date();
                const currentDay = now.getDay();
                const currentHour = now.getHours();

                // Only refresh if day or hour changed (when colors might actually differ)
                if (currentDay !== this._lastRefreshDay || currentHour !== this._lastRefreshHour) {
                    this._lastRefreshDay = currentDay;
                    this._lastRefreshHour = currentHour;
                    this.refreshStreetSweeping();
                }
            }
        }, 60000);
    }

    /**
     * Update zone display button with selected value
     * @param {string} value Selected zone value
     */
    updateZoneDisplay(value) {
        const displaySpan = document.getElementById('rpp-zone-display');
        if (!displaySpan) return;

        let displayText, displayColor;

        if (value === 'none') {
            displayText = 'None';
            displayColor = '';
        } else if (!value || value === '') {
            displayText = 'Show all';
            displayColor = '';
        } else {
            const color = this.layerManager.getZoneColorByName(value);
            displayText = `■ Zone ${value}`;
            displayColor = color;
        }

        displaySpan.textContent = displayText;
        displaySpan.style.color = displayColor;
        displaySpan.style.fontWeight = displayColor ? '600' : '';
    }

    /**
     * Generate RPP zone options (A-Z) with color indicators
     */
    generateZoneOptions() {
        const zones = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
                       'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
                       'AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'HV'];

        // First option: "Show all" (default), second: "None", then individual zones
        let html = '<option value="">Show all</option>';
        html += '<option value="none">None</option>';

        // Add zones with color-coded prefix and inline styles
        html += zones.map(z => {
            const color = this.layerManager.getZoneColorByName(z);
            // Use inline style for better browser support
            return `<option value="${z}" style="color: ${color}; font-weight: 600;" data-color="${color}">■ Zone ${z}</option>`;
        }).join('');

        return html;
    }

    /**
     * Generate custom dropdown options for RPP zones with full color support
     */
    generateZoneOptionsCustom() {
        const zones = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
                       'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
                       'AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'HV'];

        let html = '<div class="custom-select-option" data-value="">Show all</div>';
        html += '<div class="custom-select-option" data-value="none">None</div>';

        html += zones.map(z => {
            const color = this.layerManager.getZoneColorByName(z);
            return `<div class="custom-select-option" data-value="${z}">
                        <span style="color: ${color}; font-weight: 600;">■</span> Zone ${z}
                    </div>`;
        }).join('');

        return html;
    }

    /**
     * Initialize smart date-aware colors for street sweeping
     */
    initializeSmartColors() {
        // Override the street sweeping color function
        const originalGetColor = this.layerManager.getStreetSweepingColor;

        this.layerManager.getStreetSweepingColor = (props) => {
            if (this.currentMode === 'detailed') {
                // Use original day-based colors
                return originalGetColor.call(this.layerManager, props);
            }

            // Smart mode: date-aware colors
            return this.getSmartSweepingColor(props);
        };
    }

    /**
     * Get smart date-aware color for street sweeping
     *
     * Uses pre-parsed integer values from the proxy (no regex parsing needed):
     * - dayIndex: 0=Sunday, 1=Monday, ..., 6=Saturday
     * - startMin: minutes since midnight (e.g., 540 = 9:00 AM)
     * - endMin: minutes since midnight (e.g., 1080 = 6:00 PM)
     *
     * Falls back to string parsing for legacy data format.
     *
     * @param {Object} props Feature properties
     * @returns {string} Color hex code
     */
    getSmartSweepingColor(props) {
        // Check for pre-processed format (integers)
        const hasPreparsed = typeof props.dayIndex === 'number' &&
                             typeof props.startMin === 'number' &&
                             typeof props.endMin === 'number';

        if (hasPreparsed) {
            return this.getSmartSweepingColorFast(props);
        }

        // Legacy format: parse strings (fallback for direct API data)
        return this.getSmartSweepingColorLegacy(props);
    }

    /**
     * Fast color calculation using pre-parsed integers
     * Returns color based on when street cleaning happens:
     *   Red:    Street cleaning NOW (in progress)
     *   Orange: Street cleaning later today (upcoming)
     *   Yellow: Street cleaning tomorrow
     *   Green:  Already done today, or not until day after tomorrow
     *
     * Uses cached time values from _cacheCurrentTime() for performance.
     *
     * @param {Object} props Feature properties with pre-parsed values
     * @returns {string} Color hex code
     */
    getSmartSweepingColorFast(props) {
        const { dayIndex, startMin, endMin } = props;

        // Validate required fields
        if (dayIndex === undefined || startMin === undefined || endMin === undefined) {
            return '#808080';  // Gray: incomplete data
        }

        // Use cached time values (set by _cacheCurrentTime before refresh loop)
        // Fallback to predictedDay/Time if cache not yet initialized
        const currentDayIndex = this._cachedDayIndex ?? this.predictedDay;
        const currentMinutes = this._cachedMinutes ?? 0;
        const tomorrowDayIndex = this._cachedTomorrowIndex ?? ((this.predictedDay + 1) % 7);

        // Same day as sweeping
        if (dayIndex === currentDayIndex) {
            // Currently in sweeping window
            if (currentMinutes >= startMin && currentMinutes < endMin) {
                return '#ff0000';  // Red: No parking now
            }
            // Before sweeping window
            if (currentMinutes < startMin) {
                return '#ffa500';  // Orange: Sweeping later today
            }
            // After sweeping window
            return '#00ff00';  // Green: Already done today
        }

        // Sweeping is tomorrow
        if (dayIndex === tomorrowDayIndex) {
            return '#ffff00';  // Yellow: Sweeping tomorrow
        }

        // Sweeping is 2+ days away
        return '#00ff00';  // Green: Not until day after tomorrow
    }

    /**
     * Legacy color calculation using string parsing
     * Used as fallback when direct API data is used instead of proxy.
     * Converts to integer format and delegates to fast calculation.
     * @param {Object} props Feature properties with string values
     * @returns {string} Color hex code
     */
    getSmartSweepingColorLegacy(props) {
        const weekday = props.weekday;
        const fromHour = props.fromhour;
        const toHour = props.tohour;

        if (!weekday) {
            return '#808080';  // Gray: No data
        }

        // Convert day name to index
        const dayIndex = this.getDayIndex(weekday);
        if (dayIndex === -1) {
            return '#808080';  // Gray: Invalid day
        }

        // Convert time strings to minutes
        const startMin = this.parseTimeToMinutes(fromHour);
        const endMin = this.parseTimeToMinutes(toHour);

        if (startMin === null || endMin === null) {
            return '#808080';  // Gray: Invalid time
        }

        // Delegate to fast calculation
        return this.getSmartSweepingColorFast({ dayIndex, startMin, endMin });
    }

    /**
     * Convert day name to index (0=Sunday, 6=Saturday)
     * @param {string} dayName Day name (full or abbreviated)
     * @returns {number} Day index or -1 if invalid
     */
    getDayIndex(dayName) {
        const days = {
            'sun': 0, 'sunday': 0,
            'mon': 1, 'monday': 1,
            'tue': 2, 'tuesday': 2,
            'wed': 3, 'wednesday': 3,
            'thu': 4, 'thursday': 4,
            'fri': 5, 'friday': 5,
            'sat': 6, 'saturday': 6
        };
        const key = dayName.toLowerCase().substring(0, 3);
        return days[key] !== undefined ? days[key] : -1;
    }

    /**
     * Parse time string to minutes since midnight
     * @param {string} timeStr Time string like "9AM", "0930", "9:30"
     * @returns {number|null} Minutes since midnight or null if invalid
     */
    parseTimeToMinutes(timeStr) {
        if (!timeStr) return null;
        timeStr = timeStr.trim().toUpperCase();

        // Handle "9AM" or "12PM" format
        const ampmMatch = timeStr.match(/^(\d{1,2})(AM|PM)$/);
        if (ampmMatch) {
            let hour = parseInt(ampmMatch[1]);
            const meridiem = ampmMatch[2];
            if (hour < 1 || hour > 12) return null;
            if (meridiem === 'PM' && hour !== 12) hour += 12;
            if (meridiem === 'AM' && hour === 12) hour = 0;
            return hour * 60;
        }

        // Handle "0930" or "930" format
        const numMatch = timeStr.match(/^(\d{3,4})$/);
        if (numMatch) {
            const num = parseInt(numMatch[1]);
            const hours = Math.floor(num / 100);
            const minutes = num % 100;
            if (hours > 23 || minutes > 59) return null;
            return hours * 60 + minutes;
        }

        // Handle "9:30" format
        const colonMatch = timeStr.match(/^(\d{1,2}):(\d{2})$/);
        if (colonMatch) {
            const hours = parseInt(colonMatch[1]);
            const minutes = parseInt(colonMatch[2]);
            if (hours > 23 || minutes > 59) return null;
            return hours * 60 + minutes;
        }

        return null;
    }


    /**
     * Get 3-letter day abbreviation from day number
     * @param {number} dayNum 0=Sunday, 1=Monday, etc.
     * @returns {string} 3-letter day abbrev
     */
    getDayAbbrev(dayNum) {
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        return days[dayNum];
    }

    /**
     * Set selected permit zone
     * @param {string} zone Zone letter (e.g., 'A', 'G'), 'none' (hide all), or '' (show all)
     */
    setPermitZone(zone) {
        // Save to localStorage
        localStorage.setItem('sfpark-selected-zone', zone);

        // Store the zone value ('none' = hide all, '' = show all, 'G' = show only G)
        this.selectedZone = zone || null;

        const displayZone = zone === 'none' ? 'None' : (zone === '' || !zone ? 'Show all' : zone);
        console.log(`Selected permit zone: ${displayZone}`);

        // Apply filter immediately (works in both modes)
        this.applyZoneFilter();
    }

    /**
     * Apply zone filter to RPP layer
     */
    applyZoneFilter() {
        const layer = this.layerManager.layerGroups.get('parkingRegulations');
        if (!layer) {
            console.warn('RPP layer not loaded yet, cannot apply filter');
            return;
        }

        layer.eachLayer((sublayer) => {
            const zone = sublayer.feature?.properties?.zone;
            const baseStyle = this.layerManager.getFeatureStyle('parkingRegulations', sublayer.feature);

            // Determine if this zone should be visible based on dropdown selection
            let shouldShow;
            if (this.selectedZone === 'none') {
                // "None" selected: hide all zones
                shouldShow = false;
            } else if (!this.selectedZone) {
                // "Show all" or no selection: show all zones
                shouldShow = true;
            } else {
                // Specific zone selected: show only that zone
                shouldShow = zone === this.selectedZone;
            }

            if (shouldShow) {
                // Show this zone with proper styling
                sublayer.setStyle({ ...baseStyle, opacity: 0.7, fillOpacity: 0.2 });
                sublayer._isFiltered = false;
            } else {
                // Hide this zone
                sublayer.setStyle({ opacity: 0, fillOpacity: 0 });
                sublayer._isFiltered = true;
            }
        });

        const displayZone = this.selectedZone === 'none' ? 'none (hidden)' : (this.selectedZone || 'all zones');
        console.log(`Zone filter applied: showing ${displayZone}`);
    }

    /**
     * Toggle between simple and detailed view
     */
    toggleView() {
        const button = document.getElementById('view-toggle');
        const detailedLayers = document.getElementById('detailed-layers');
        const timeControls = document.getElementById('simple-time-controls');
        const colorLegend = document.getElementById('simple-color-legend');

        if (this.currentMode === 'simple') {
            // Switch to detailed
            this.currentMode = 'detailed';
            button.textContent = 'Switch to Simple View';

            // Show layer checkboxes, hide time controls and legend
            if (detailedLayers) {
                detailedLayers.classList.remove('hidden');
            }
            if (timeControls) {
                timeControls.classList.add('hidden');
            }
            if (colorLegend) {
                colorLegend.classList.add('hidden');
            }

            // Apply zone filter (respects dropdown selection)
            this.applyZoneFilter();

            // Re-color street sweeping with day-based colors
            this.refreshStreetSweeping();

        } else {
            // Switch to simple
            this.currentMode = 'simple';
            button.textContent = 'Switch to Detailed View';

            // Hide layer checkboxes, show time controls and legend
            if (detailedLayers) {
                detailedLayers.classList.add('hidden');
            }
            if (timeControls) {
                timeControls.classList.remove('hidden');
            }
            if (colorLegend) {
                colorLegend.classList.remove('hidden');
            }

            // Hide extra layers, show only street sweeping and RPP
            this.showSimpleLayers();

            // Re-color street sweeping with smart colors
            this.refreshStreetSweeping();

            // Apply zone filter if one is selected
            this.applyZoneFilter();
        }

        console.log(`Switched to ${this.currentMode} mode`);
    }

    /**
     * Show only simple layers (street sweeping + RPP)
     */
    async showSimpleLayers() {
        // Hide parking meters and blue zones
        if (this.layerManager.isLayerVisible('parkingMeters')) {
            await this.layerManager.toggleLayer('parkingMeters', false);
            this.syncCheckbox('parkingMeters', false);
        }
        if (this.layerManager.isLayerVisible('blueZones')) {
            await this.layerManager.toggleLayer('blueZones', false);
            this.syncCheckbox('blueZones', false);
        }

        // Ensure RPP zones are shown first (renders below, checked last for clicks)
        if (!this.layerManager.isLayerVisible('parkingRegulations')) {
            await this.layerManager.toggleLayer('parkingRegulations', true);
        }
        this.syncCheckbox('parkingRegulations', true);

        // Ensure street sweeping is shown second (renders on top, checked first for clicks)
        if (!this.layerManager.isLayerVisible('streetSweeping')) {
            await this.layerManager.toggleLayer('streetSweeping', true);
        }
        this.syncCheckbox('streetSweeping', true);
    }

    /**
     * Show all detailed layers
     */
    showDetailedLayers() {
        // Just remove filtering - let user control checkboxes
        // No automatic layer toggling in detailed mode
    }

    /**
     * Refresh street sweeping layer to apply new colors
     * Uses day buckets for efficient color assignment when available
     */
    refreshStreetSweeping() {
        const layer = this.layerManager.layerGroups.get('streetSweeping');
        if (!layer) {
            console.warn('Street sweeping layer not loaded, cannot refresh colors');
            return;
        }

        const startTime = performance.now();

        // Cache current time values once for all features (perf optimization)
        this._cacheCurrentTime();

        // Get day buckets metadata if available
        const layerData = this.layerManager.getLayerData('streetSweeping');
        const dayBuckets = layerData?._dayBuckets;

        if (this.currentMode === 'simple' && dayBuckets) {
            // Optimized path: use day buckets to assign colors in bulk
            this._refreshWithDayBuckets(layer, dayBuckets);
        } else {
            // Standard path: iterate all features
            layer.eachLayer((sublayer) => {
                const style = this.layerManager.getFeatureStyle('streetSweeping', sublayer.feature);
                sublayer.setStyle(style);
            });
        }

        const elapsed = (performance.now() - startTime).toFixed(1);
        console.log(`Street sweeping colors refreshed in ${elapsed}ms (${this.currentMode} mode)`);
    }

    /**
     * Refresh colors using day buckets for efficient bulk assignment
     * Features are stored in order matching the bucket ranges
     *
     * Optimization: For 5 of 7 days (not today or tomorrow), we skip
     * per-feature color calculation entirely and apply green directly.
     * This reduces color calculation from ~38K features to ~11K (today + tomorrow).
     *
     * @param {L.LayerGroup} layer Leaflet layer group
     * @param {Object} dayBuckets Day bucket metadata with start/end indices
     */
    _refreshWithDayBuckets(layer, dayBuckets) {
        const currentDayKey = String(this._cachedDayIndex);
        const tomorrowDayKey = String(this._cachedTomorrowIndex);

        // Pre-fetch pooled styles for bulk assignment (no allocation during loop)
        const greenStyle = this.layerManager.getPooledSweepingStyle('#00ff00');
        const yellowStyle = this.layerManager.getPooledSweepingStyle('#ffff00');
        const grayStyle = this.layerManager.getPooledSweepingStyle('#808080');

        // Convert layer to array for indexed access
        const sublayers = [];
        layer.eachLayer(sublayer => sublayers.push(sublayer));

        let todayCount = 0, bulkCount = 0;

        // Process each day bucket
        for (const [dayKey, range] of Object.entries(dayBuckets)) {
            const { start, end } = range;

            // Determine color strategy for this bucket
            if (dayKey === currentDayKey) {
                // Today's features: need per-feature time check
                for (let i = start; i < end && i < sublayers.length; i++) {
                    const sublayer = sublayers[i];
                    if (!sublayer?.feature) continue;
                    const style = this.layerManager.getFeatureStyle('streetSweeping', sublayer.feature);
                    sublayer.setStyle(style);
                    todayCount++;
                }
            } else {
                // Other days: bulk assign without per-feature calculation
                const style = dayKey === tomorrowDayKey ? yellowStyle :
                              dayKey === 'n' ? grayStyle : greenStyle;

                for (let i = start; i < end && i < sublayers.length; i++) {
                    const sublayer = sublayers[i];
                    if (!sublayer?.feature) continue;
                    sublayer.setStyle(style);
                    bulkCount++;
                }
            }
        }

        console.log(`  Day bucket refresh: ${todayCount} features with time check, ${bulkCount} bulk-assigned`);
    }

    /**
     * Cache the current reference time for color calculations
     * Called once per refresh to avoid recalculating for each feature
     */
    _cacheCurrentTime() {
        const [hours, minutes] = this.predictedTime.split(':').map(Number);
        this._cachedDayIndex = this.predictedDay;
        this._cachedMinutes = hours * 60 + minutes;
        this._cachedTomorrowIndex = (this.predictedDay + 1) % 7;
    }

    /**
     * Initialize smart view (called on page load)
     *
     * Persistence strategy:
     * - Permit zone selection: PERSISTED (localStorage)
     * - Layer toggles: PERSISTED (localStorage)
     * - Day filters: PERSISTED (localStorage)
     * - View mode: ALWAYS starts in simple mode
     * - Time prediction: ALWAYS starts with current time
     */
    async initializeSmartView() {
        console.log('Initializing smart view...');

        // Always start in simple mode (never persist view mode)
        this.currentMode = 'simple';

        // Hide old separate control panel if it exists (legacy compatibility)
        const oldControlPanel = document.querySelector('.control-panel');
        if (oldControlPanel) {
            oldControlPanel.style.display = 'none';
        }

        // Detailed layers section is already hidden via .hidden class in simple mode
        // (set in HTML template)

        // Load RPP zones first (renders below, checked last for clicks)
        await this.layerManager.toggleLayer('parkingRegulations', true);
        this.syncCheckbox('parkingRegulations', true);

        // Load street sweeping second (renders on top, checked first for clicks)
        await this.layerManager.toggleLayer('streetSweeping', true);
        this.syncCheckbox('streetSweeping', true);

        // Apply any zone filter that was set before layer loaded
        if (this.selectedZone) {
            this.applyZoneFilter();
        }

        console.log('✓ Smart view initialized');
    }

    /**
     * Sync checkbox state with layer visibility
     * @param {string} layerName Layer name
     * @param {boolean} isVisible Whether layer should be visible
     */
    syncCheckbox(layerName, isVisible) {
        const checkbox = document.querySelector(`[data-layer="${layerName}"]`);
        if (checkbox && checkbox.checked !== isVisible) {
            checkbox.checked = isVisible;
            // Dispatch change event to update related UI (like filter button state)
            checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }
}
