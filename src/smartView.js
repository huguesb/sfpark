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
        this.predictedDate = null;  // Date object for the selected date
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
                <!-- Compact legend + settings toggle (simple mode) -->
                <div class="legend-row" id="simple-legend-row">
                    <span class="legend-label">Cleaning:</span>
                    <span class="legend-color" style="background:#ff0000"></span><span class="legend-text">now</span>
                    <span class="legend-color" style="background:#ffa500"></span><span class="legend-text">today</span>
                    <span class="legend-color" style="background:#ffff00"></span><span class="legend-text">tomorrow</span>
                    <span class="legend-color" style="background:#00ff00"></span><span class="legend-text">2+ days</span>
                    <button type="button" id="settings-toggle" class="settings-toggle-btn" title="Settings">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                            <path d="M8 4.5a.5.5 0 1 1 0-1 .5.5 0 0 1 0 1zm0 4a.5.5 0 1 1 0-1 .5.5 0 0 1 0 1zm0 4a.5.5 0 1 1 0-1 .5.5 0 0 1 0 1z"/>
                            <circle cx="8" cy="4" r="1.5"/>
                            <circle cx="8" cy="8" r="1.5"/>
                            <circle cx="8" cy="12" r="1.5"/>
                        </svg>
                    </button>
                </div>

                <!-- Collapsible settings (simple mode) -->
                <div id="simple-settings" class="simple-settings hidden">
                    <!-- Date/time picker with prev/next/today -->
                    <div class="control-row time-controls">
                        <label class="time-label">When:</label>
                        <div class="date-nav-group">
                            <button type="button" id="btn-prev-day" class="date-nav-btn" title="Previous day">
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M8 2L4 6l4 4"/></svg>
                            </button>
                            <button type="button" id="btn-today" class="date-nav-btn today-btn" title="Today">
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><circle cx="6" cy="6" r="3"/></svg>
                            </button>
                            <button type="button" id="btn-next-day" class="date-nav-btn" title="Next day">
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M4 2l4 4-4 4"/></svg>
                            </button>
                            <input type="date" id="predict-date" class="date-picker" title="Pick a date" />
                            <span id="holiday-indicator" class="holiday-indicator hidden"></span>
                        </div>
                        <input type="time" id="predict-time" />
                    </div>

                    <!-- Permit zone selector -->
                    <div class="control-row">
                        <label for="rpp-zone-select">Permit Zone:</label>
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

                    <!-- View toggle -->
                    <div class="control-row">
                        <button id="view-toggle" class="view-toggle-btn">
                            Switch to Detailed View
                        </button>
                    </div>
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
                                <input type="checkbox" value="0" class="filter-sweeping-day" checked>
                                <span>Sunday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="1" class="filter-sweeping-day" checked>
                                <span>Monday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="2" class="filter-sweeping-day" checked>
                                <span>Tuesday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="3" class="filter-sweeping-day" checked>
                                <span>Wednesday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="4" class="filter-sweeping-day" checked>
                                <span>Thursday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="5" class="filter-sweeping-day" checked>
                                <span>Friday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="6" class="filter-sweeping-day" checked>
                                <span>Saturday</span>
                            </label>
                            <label class="day-filter-item">
                                <input type="checkbox" value="7" class="filter-sweeping-day" checked>
                                <span>Holiday</span>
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

                    <div class="control-row" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border-color);">
                        <button id="view-toggle-detailed" class="view-toggle-btn">
                            Switch to Simple View
                        </button>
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

        document.getElementById('view-toggle-detailed').addEventListener('click', () => {
            this.toggleView();
        });

        // Settings toggle (simple mode)
        const settingsToggle = document.getElementById('settings-toggle');
        const simpleSettings = document.getElementById('simple-settings');
        settingsToggle.addEventListener('click', () => {
            const isHidden = simpleSettings.classList.toggle('hidden');
            settingsToggle.classList.toggle('active', !isHidden);
        });

        // Date navigation controls
        const btnPrevDay = document.getElementById('btn-prev-day');
        const btnToday = document.getElementById('btn-today');
        const btnNextDay = document.getElementById('btn-next-day');
        const predictDate = document.getElementById('predict-date');
        const predictTime = document.getElementById('predict-time');

        // Initialize to current time
        this.resetToCurrentTime();

        // Previous day button
        btnPrevDay.addEventListener('click', () => {
            this.adjustDate(-1);
        });

        // Today button
        btnToday.addEventListener('click', () => {
            this.setToToday();
        });

        // Next day button
        btnNextDay.addEventListener('click', () => {
            this.adjustDate(1);
        });

        // Date picker change
        predictDate.addEventListener('change', (e) => {
            if (e.target.value) {
                // Parse the date string (YYYY-MM-DD) as local date
                const [year, month, day] = e.target.value.split('-').map(Number);
                const date = new Date(year, month - 1, day);
                this.setPredictedDateTime(date, predictTime.value);
            }
        });

        // Time picker change
        predictTime.addEventListener('change', (e) => {
            this.setPredictedDateTime(this.predictedDate, e.target.value);
        });
    }

    /**
     * Adjust the selected date by a number of days
     * @param {number} days Number of days to add (negative to subtract)
     */
    adjustDate(days) {
        const newDate = new Date(this.predictedDate);
        newDate.setDate(newDate.getDate() + days);
        this.setPredictedDateTime(newDate, this.predictedTime);
    }

    /**
     * Set date to today with current time
     */
    setToToday() {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        this.setPredictedDateTime(today, `${hours}:${minutes}`);
    }

    /**
     * Reset time controls to current day/time
     */
    resetToCurrentTime() {
        const now = new Date();
        const predictDate = document.getElementById('predict-date');
        const predictTime = document.getElementById('predict-time');

        // Set date picker to today
        const dateStr = this.formatDateForInput(now);
        predictDate.value = dateStr;

        // Set time picker to current time
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        predictTime.value = `${hours}:${minutes}`;

        // Store as Date object (date only, no time component for comparison)
        this.predictedDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        this.predictedTime = `${hours}:${minutes}`;

        // Update holiday indicator
        this.updateHolidayIndicator(this.predictedDate);

        // Update cached values for color calculations
        this._cacheCurrentTime();
    }

    /**
     * Format a Date object for the date input (YYYY-MM-DD)
     * @param {Date} date Date to format
     * @returns {string} Formatted date string
     */
    formatDateForInput(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    /**
     * Set predicted date and time for smart view
     * @param {Date} date Date object
     * @param {string} timeValue Time in HH:MM format
     */
    setPredictedDateTime(date, timeValue) {
        this.predictedDate = date;
        this.predictedTime = timeValue;

        // Update date picker display
        const predictDate = document.getElementById('predict-date');
        const predictTime = document.getElementById('predict-time');
        predictDate.value = this.formatDateForInput(date);
        predictTime.value = timeValue;

        // Update holiday indicator
        this.updateHolidayIndicator(date);

        // Update cached values and refresh colors
        this._cacheCurrentTime();
        this.refreshStreetSweeping();
    }

    /**
     * Update the holiday indicator based on selected date
     * @param {Date} date Selected date
     */
    updateHolidayIndicator(date) {
        const indicator = document.getElementById('holiday-indicator');
        if (!indicator) return;

        if (this.isHoliday(date)) {
            const holidayName = this.getHolidayName(date);
            indicator.textContent = holidayName;
            indicator.title = `${holidayName} - Regular street cleaning suspended`;
            indicator.classList.remove('hidden');
        } else {
            indicator.classList.add('hidden');
        }
    }

    /**
     * Get the name of a holiday for a given date
     * @param {Date} date Date to check
     * @returns {string} Holiday name or empty string
     */
    getHolidayName(date) {
        const month = date.getMonth();
        const day = date.getDate();

        if (month === 0 && day === 1) return "New Year's Day";
        if (month === 11 && day === 25) return "Christmas";
        if (month === 10) {
            const thanksgiving = this.getThanksgiving(date.getFullYear());
            if (day === thanksgiving.getDate()) return "Thanksgiving";
        }
        return "";
    }

    /**
     * Check if current selection matches real current time (for auto-refresh logic)
     * @returns {boolean}
     */
    isShowingCurrentTime() {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        // Check if same date
        const sameDate = this.predictedDate &&
                         this.predictedDate.getTime() === today.getTime();

        // Check if same time (to the minute)
        const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const sameTime = this.predictedTime === currentTime;

        return sameDate && sameTime;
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
     * Uses pre-parsed integer values from the proxy (slim keys):
     * - d: dayIndex (0=Sunday, 1=Monday, ..., 6=Saturday)
     * - s: startMin (minutes since midnight, e.g., 540 = 9:00 AM)
     * - e: endMin (minutes since midnight, e.g., 1080 = 6:00 PM)
     *
     * Falls back to string parsing for legacy data format.
     *
     * @param {Object} props Feature properties (slim format)
     * @returns {string} Color hex code
     */
    getSmartSweepingColor(props) {
        // Check for slim format (integers with slim keys)
        const hasPreparsed = typeof props.d === 'number' &&
                             typeof props.s === 'number' &&
                             typeof props.e === 'number';

        if (hasPreparsed) {
            return this.getSmartSweepingColorFast(props);
        }

        // Legacy format: parse strings (fallback for direct API data)
        return this.getSmartSweepingColorLegacy(props);
    }

    /**
     * Fast color calculation using pre-parsed integers (slim keys)
     * Returns color based on when street cleaning happens:
     *   Red:    Street cleaning NOW (in progress)
     *   Orange: Street cleaning later today (upcoming)
     *   Yellow: Street cleaning tomorrow
     *   Green:  Already done today, or not until day after tomorrow
     *
     * Holiday handling (day index 7):
     *   - On holidays: Holiday schedules (d=7) are active, regular schedules are suspended
     *   - On non-holidays: Holiday schedules are inactive (green), regular schedules apply
     *
     * Uses cached time values from _cacheCurrentTime() for performance.
     *
     * @param {Object} props Feature properties with slim keys (d, s, e)
     * @returns {string} Color hex code
     */
    getSmartSweepingColorFast(props) {
        // Slim keys: d=dayIndex, s=startMin, e=endMin
        const dayIndex = props.d;
        const startMin = props.s;
        const endMin = props.e;

        // Validate required fields
        if (dayIndex === undefined || startMin === undefined || endMin === undefined) {
            return '#808080';  // Gray: incomplete data
        }

        // Use cached time values (set by _cacheCurrentTime before refresh loop)
        // Fallback to predictedDate if cache not yet initialized
        const currentDayIndex = this._cachedDayIndex ?? this.predictedDate?.getDay() ?? new Date().getDay();
        const currentMinutes = this._cachedMinutes ?? 0;
        const tomorrowDayIndex = this._cachedTomorrowIndex ?? ((currentDayIndex + 1) % 7);
        const todayIsHoliday = this._cachedTodayIsHoliday ?? false;
        const tomorrowIsHoliday = this._cachedTomorrowIsHoliday ?? false;

        const isHolidaySchedule = dayIndex === 7;

        // Holiday logic: Holiday schedules only apply on holidays
        if (isHolidaySchedule) {
            if (todayIsHoliday) {
                // Today is a holiday: check Holiday schedule time window
                if (currentMinutes >= startMin && currentMinutes < endMin) {
                    return '#ff0000';  // Red: Holiday cleaning NOW
                }
                if (currentMinutes < startMin) {
                    return '#ffa500';  // Orange: Holiday cleaning later today
                }
                return '#00ff00';  // Green: Holiday cleaning already done
            }
            if (tomorrowIsHoliday) {
                return '#ffff00';  // Yellow: Holiday cleaning tomorrow
            }
            // Not a holiday today or tomorrow: Holiday schedule doesn't apply
            return '#00ff00';  // Green: No holiday cleaning scheduled
        }

        // Regular schedule logic (non-holiday features)
        // On holidays, regular cleaning is suspended
        if (todayIsHoliday && dayIndex === currentDayIndex) {
            // Today is a holiday but this is a regular schedule - no cleaning today
            return '#00ff00';  // Green: Holiday, regular cleaning suspended
        }
        if (tomorrowIsHoliday && dayIndex === tomorrowDayIndex) {
            // Tomorrow is a holiday - regular cleaning suspended
            return '#00ff00';  // Green: Tomorrow is holiday, regular cleaning suspended
        }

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
     * @param {Object} props Feature properties with string values (weekday, fromhour, tohour)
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

        // Delegate to fast calculation using slim key format
        return this.getSmartSweepingColorFast({ d: dayIndex, s: startMin, e: endMin });
    }

    /**
     * Convert day name to index (0=Sunday, 6=Saturday, 7=Holiday)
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
            'sat': 6, 'saturday': 6,
            'hol': 7, 'holiday': 7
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

    // =========================================================================
    // Holiday Detection
    // SF street cleaning is suspended on: New Year's Day, Thanksgiving, Christmas
    // Streets with "Holiday" schedules are cleaned on these days at special times
    // =========================================================================

    /**
     * Check if a date is a SF street cleaning holiday
     * Holidays: New Year's Day (Jan 1), Thanksgiving (4th Thu Nov), Christmas (Dec 25)
     * @param {Date} date Date to check
     * @returns {boolean} True if date is a street cleaning holiday
     */
    isHoliday(date) {
        const month = date.getMonth(); // 0-indexed
        const day = date.getDate();

        // New Year's Day: January 1
        if (month === 0 && day === 1) return true;

        // Christmas: December 25
        if (month === 11 && day === 25) return true;

        // Thanksgiving: 4th Thursday of November
        if (month === 10) {
            const thanksgiving = this.getThanksgiving(date.getFullYear());
            if (day === thanksgiving.getDate()) return true;
        }

        return false;
    }

    /**
     * Get the date of Thanksgiving for a given year (4th Thursday of November)
     * @param {number} year Full year (e.g., 2026)
     * @returns {Date} Thanksgiving date
     */
    getThanksgiving(year) {
        // Start with November 1
        const nov1 = new Date(year, 10, 1);
        // Find day of week (0=Sun, 4=Thu)
        const dayOfWeek = nov1.getDay();
        // Calculate first Thursday
        const firstThursday = dayOfWeek <= 4 ? (4 - dayOfWeek + 1) : (11 - dayOfWeek + 1);
        // 4th Thursday is 3 weeks later
        return new Date(year, 10, firstThursday + 21);
    }

    /**
     * Check if a day index represents a holiday schedule
     * @param {number} dayIndex Day index from feature properties
     * @returns {boolean} True if dayIndex is 7 (Holiday)
     */
    isHolidaySchedule(dayIndex) {
        return dayIndex === 7;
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
        const simpleButton = document.getElementById('view-toggle');
        const detailedButton = document.getElementById('view-toggle-detailed');
        const detailedLayers = document.getElementById('detailed-layers');
        const simpleLegendRow = document.getElementById('simple-legend-row');
        const simpleSettings = document.getElementById('simple-settings');

        if (this.currentMode === 'simple') {
            // Switch to detailed
            this.currentMode = 'detailed';
            if (simpleButton) simpleButton.textContent = 'Switch to Simple View';
            if (detailedButton) detailedButton.textContent = 'Switch to Simple View';

            // Show layer checkboxes, hide simple mode UI
            if (detailedLayers) {
                detailedLayers.classList.remove('hidden');
            }
            if (simpleLegendRow) {
                simpleLegendRow.classList.add('hidden');
            }
            if (simpleSettings) {
                simpleSettings.classList.add('hidden');
            }

            // Apply zone filter (respects dropdown selection)
            this.applyZoneFilter();

            // Re-color street sweeping with day-based colors
            this.refreshStreetSweeping();

        } else {
            // Switch to simple
            this.currentMode = 'simple';
            if (simpleButton) simpleButton.textContent = 'Switch to Detailed View';
            if (detailedButton) detailedButton.textContent = 'Switch to Detailed View';

            // Hide layer checkboxes, show simple mode UI
            if (detailedLayers) {
                detailedLayers.classList.add('hidden');
            }
            if (simpleLegendRow) {
                simpleLegendRow.classList.remove('hidden');
            }
            // Keep settings collapsed when switching back to simple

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
     * Holiday handling:
     *   - Day bucket "7" contains Holiday schedules
     *   - On holidays: bucket 7 needs time check, regular today/tomorrow buckets are green
     *   - On non-holidays: bucket 7 is green (inactive)
     *
     * @param {L.LayerGroup} layer Leaflet layer group
     * @param {Object} dayBuckets Day bucket metadata with start/end indices
     */
    _refreshWithDayBuckets(layer, dayBuckets) {
        const currentDayKey = String(this._cachedDayIndex);
        const tomorrowDayKey = String(this._cachedTomorrowIndex);
        const todayIsHoliday = this._cachedTodayIsHoliday ?? false;
        const tomorrowIsHoliday = this._cachedTomorrowIsHoliday ?? false;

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
            let needsTimeCheck = false;
            let bulkStyle = greenStyle;

            if (dayKey === '7') {
                // Holiday bucket: only active on holidays
                if (todayIsHoliday) {
                    needsTimeCheck = true;  // Per-feature time check
                } else if (tomorrowIsHoliday) {
                    bulkStyle = yellowStyle;  // Holiday cleaning tomorrow
                }
                // Otherwise: green (no holiday today/tomorrow)
            } else if (dayKey === currentDayKey) {
                if (todayIsHoliday) {
                    bulkStyle = greenStyle;  // Holiday today, regular cleaning suspended
                } else {
                    needsTimeCheck = true;  // Normal today: per-feature time check
                }
            } else if (dayKey === tomorrowDayKey) {
                if (tomorrowIsHoliday) {
                    bulkStyle = greenStyle;  // Holiday tomorrow, regular cleaning suspended
                } else {
                    bulkStyle = yellowStyle;  // Normal tomorrow warning
                }
            } else if (dayKey === 'n') {
                bulkStyle = grayStyle;  // No day info
            }
            // All other days: green (default)

            if (needsTimeCheck) {
                // Per-feature time check needed
                for (let i = start; i < end && i < sublayers.length; i++) {
                    const sublayer = sublayers[i];
                    if (!sublayer?.feature) continue;
                    const style = this.layerManager.getFeatureStyle('streetSweeping', sublayer.feature);
                    sublayer.setStyle(style);
                    todayCount++;
                }
            } else {
                // Bulk assign without per-feature calculation
                for (let i = start; i < end && i < sublayers.length; i++) {
                    const sublayer = sublayers[i];
                    if (!sublayer?.feature) continue;
                    sublayer.setStyle(bulkStyle);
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
        this._cachedMinutes = hours * 60 + minutes;

        // Use the selected date directly
        const selectedDate = this.predictedDate;
        this._cachedDayIndex = selectedDate.getDay();
        this._cachedTomorrowIndex = (selectedDate.getDay() + 1) % 7;

        // Cache the selected date and tomorrow for holiday checks
        const tomorrow = new Date(selectedDate);
        tomorrow.setDate(tomorrow.getDate() + 1);

        this._cachedTodayIsHoliday = this.isHoliday(selectedDate);
        this._cachedTomorrowIsHoliday = this.isHoliday(tomorrow);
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
