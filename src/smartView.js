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

        this.initializeControls();
        this.initializeSmartColors();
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
                <div class="control-group">
                    <label for="rpp-zone-select">Permit Zone(s):</label>
                    <select id="rpp-zone-select">
                        ${this.generateZoneOptions()}
                    </select>
                </div>
                <div class="control-group">
                    <button id="view-toggle" class="view-toggle-btn">
                        Switch to Detailed View
                    </button>
                </div>
            </div>
        `;

        // Add to map
        document.getElementById('map').appendChild(controlPanel);

        // Restore saved zone selection from localStorage
        const savedZone = localStorage.getItem('sfpark-selected-zone');
        if (savedZone !== null) {
            document.getElementById('rpp-zone-select').value = savedZone;
            // Store the zone (will be applied when layers load)
            this.selectedZone = savedZone || null;
        }

        // Event listeners
        document.getElementById('rpp-zone-select').addEventListener('change', (e) => {
            this.setPermitZone(e.target.value);
        });

        document.getElementById('view-toggle').addEventListener('click', () => {
            this.toggleView();
        });
    }

    /**
     * Generate RPP zone options (A-Z)
     */
    generateZoneOptions() {
        const zones = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
                       'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
                       'AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'HV'];

        // First option: "None", second: "Show all", then individual zones
        let html = '<option value="none">None</option>';
        html += '<option value="">Show all</option>';
        html += zones.map(z => `<option value="${z}">Zone ${z}</option>`).join('');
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
     * @param {Object} props Feature properties
     * @returns {string} Color hex code
     */
    getSmartSweepingColor(props) {
        const weekday = props.weekday;
        const fromHour = props.fromhour;
        const toHour = props.tohour;

        if (!weekday) {
            return '#ffa500';  // Orange: No data
        }

        const now = new Date();
        const currentDay = this.getDayAbbrev(now.getDay());
        const currentHour = now.getHours() * 100 + now.getMinutes();
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowDay = this.getDayAbbrev(tomorrow.getDay());

        // Parse sweeping day
        const sweepDay = weekday.substring(0, 3);

        // Check if sweeping is today
        if (sweepDay === currentDay) {
            // Parse time range
            const sweepStart = this.parseTime(fromHour);
            const sweepEnd = this.parseTime(toHour);

            if (sweepStart && sweepEnd) {
                if (currentHour >= sweepEnd) {
                    return '#00ff00';  // Green: Already happened today
                } else {
                    return '#ff0000';  // Red: Happening today (upcoming)
                }
            } else {
                return '#ff0000';  // Red: Today but no time data
            }
        }

        // Check if sweeping is tomorrow morning
        if (sweepDay === tomorrowDay) {
            const sweepStart = this.parseTime(fromHour);
            if (sweepStart && sweepStart < 1200) {  // Before noon
                return '#ffff00';  // Yellow: Tomorrow morning
            }
        }

        return '#00ff00';  // Green: Not today or tomorrow morning
    }

    /**
     * Parse time string like "9AM" or "0930" to HHMM number
     * @param {string} timeStr Time string
     * @returns {number|null} HHMM as number
     */
    parseTime(timeStr) {
        if (!timeStr) return null;

        // Remove spaces
        timeStr = timeStr.trim();

        // Handle "9AM" format
        if (timeStr.match(/^\d{1,2}(AM|PM)$/i)) {
            const match = timeStr.match(/^(\d{1,2})(AM|PM)$/i);
            let hour = parseInt(match[1]);
            const meridiem = match[2].toUpperCase();

            if (meridiem === 'PM' && hour !== 12) hour += 12;
            if (meridiem === 'AM' && hour === 12) hour = 0;

            return hour * 100;
        }

        // Handle "0930" or "930" format
        if (timeStr.match(/^\d{3,4}$/)) {
            const num = parseInt(timeStr);
            return num < 100 ? num * 100 : num;  // Convert "9" to "900"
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

            // Determine if this zone should be visible
            let shouldShow;
            if (this.currentMode === 'detailed') {
                // Detailed mode: always show all zones
                shouldShow = true;
            } else if (this.selectedZone === 'none') {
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
        const controlPanel = document.querySelector('.control-panel');

        if (this.currentMode === 'simple') {
            // Switch to detailed
            this.currentMode = 'detailed';
            button.textContent = 'Switch to Simple View';

            // Show control panel (layer checkboxes)
            if (controlPanel) {
                controlPanel.style.display = 'block';
            }

            // Show all zones (remove filtering)
            this.applyZoneFilter();

            // Re-color street sweeping with day-based colors
            this.refreshStreetSweeping();

        } else {
            // Switch to simple
            this.currentMode = 'simple';
            button.textContent = 'Switch to Detailed View';

            // Hide control panel (layer checkboxes)
            if (controlPanel) {
                controlPanel.style.display = 'none';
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
    showSimpleLayers() {
        // Hide parking meters and blue zones
        const metersCheckbox = document.querySelector('[data-layer="parkingMeters"]');
        const blueCheckbox = document.querySelector('[data-layer="blueZones"]');

        if (metersCheckbox?.checked) {
            metersCheckbox.click();  // Uncheck
        }
        if (blueCheckbox?.checked) {
            blueCheckbox.click();  // Uncheck
        }

        // Ensure street sweeping is shown
        const sweepingCheckbox = document.querySelector('[data-layer="streetSweeping"]');
        if (sweepingCheckbox && !sweepingCheckbox.checked) {
            sweepingCheckbox.click();  // Check
        }

        // Ensure RPP is shown
        const rppCheckbox = document.querySelector('[data-layer="parkingRegulations"]');
        if (rppCheckbox && !rppCheckbox.checked) {
            rppCheckbox.click();  // Check
        }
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
     */
    refreshStreetSweeping() {
        const layer = this.layerManager.layerGroups.get('streetSweeping');
        if (!layer) {
            console.warn('Street sweeping layer not loaded, cannot refresh colors');
            return;
        }

        // Re-apply styles (will use smart or detailed colors based on mode)
        layer.eachLayer((sublayer) => {
            const style = this.layerManager.getFeatureStyle('streetSweeping', sublayer.feature);
            sublayer.setStyle(style);
        });

        console.log(`Street sweeping colors refreshed (${this.currentMode} mode)`);
    }

    /**
     * Initialize smart view (called on page load)
     */
    async initializeSmartView() {
        console.log('Initializing smart view...');

        // Start in simple mode
        this.currentMode = 'simple';

        // Hide control panel (layer checkboxes) in simple mode
        const controlPanel = document.querySelector('.control-panel');
        if (controlPanel) {
            controlPanel.style.display = 'none';
        }

        // Load street sweeping layer (needed for smart colors)
        await this.layerManager.toggleLayer('streetSweeping', true);

        // Load RPP layer
        await this.layerManager.toggleLayer('parkingRegulations', true);

        // Apply any zone filter that was set before layer loaded
        if (this.selectedZone) {
            this.applyZoneFilter();
        }

        console.log('✓ Smart view initialized');
    }
}
