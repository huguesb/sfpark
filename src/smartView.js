/**
 * Smart view controller for date-aware street sweeping and permit zone filtering
 */

import { setupDropdown } from './utils.js';

// RPP zone letters (A-Z plus special zones)
const RPP_ZONES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
                   'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
                   'AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'HV'];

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
                    <span class="legend-color" style="background:#81c784"></span><span class="legend-text">2+ days</span>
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
                    <!-- Date/time picker with prev/next arrows and reset -->
                    <div class="control-row time-controls">
                        <label class="time-label">When:</label>
                        <div class="date-nav-group">
                            <button type="button" id="btn-prev-day" class="date-nav-btn" title="Previous day">
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M8 2L4 6l4 4"/></svg>
                            </button>
                            <input type="date" id="predict-date" class="date-picker" title="Pick a date" />
                            <span id="holiday-indicator" class="holiday-indicator hidden"></span>
                            <button type="button" id="btn-next-day" class="date-nav-btn" title="Next day">
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M4 2l4 4-4 4"/></svg>
                            </button>
                        </div>
                        <input type="time" id="predict-time" />
                        <button type="button" id="btn-reset" class="reset-btn" title="Reset to now">
                            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                                <path d="M7 1v2a4 4 0 1 1-4 4H1a6 6 0 1 0 6-6z"/>
                                <path d="M4 4L1 7V1z"/>
                            </svg>
                        </button>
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

        // Set up custom dropdown with fixed positioning using shared utility
        const zoneButton = document.getElementById('rpp-zone-select');
        const zoneDropdown = document.getElementById('rpp-zone-dropdown');

        setupDropdown(zoneButton, zoneDropdown, { align: 'left' });

        // Handle zone option clicks
        zoneDropdown.addEventListener('click', (e) => {
            const option = e.target.closest('.custom-select-option');
            if (option) {
                const value = option.dataset.value;
                this.setPermitZone(value);
                this.updateZoneDisplay(value);
                zoneDropdown.classList.remove('show'); // Close dropdown (managed by setupDropdown)
            }
        });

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
        const btnNextDay = document.getElementById('btn-next-day');
        const btnReset = document.getElementById('btn-reset');
        const predictDate = document.getElementById('predict-date');
        const predictTime = document.getElementById('predict-time');

        // Initialize to current time
        this.resetToCurrentTime();

        // Previous day button
        btnPrevDay.addEventListener('click', () => {
            this.adjustDate(-1);
        });

        // Next day button
        btnNextDay.addEventListener('click', () => {
            this.adjustDate(1);
        });

        // Reset button (back to current time)
        btnReset.addEventListener('click', () => {
            this.resetToCurrentTime();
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

        // Holiday indicator click (to show date picker)
        this._setupHolidayIndicatorClick();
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

        // Update cached values and refresh colors
        this._cacheCurrentTime();
        this.refreshStreetSweeping();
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
     * Shows holiday indicator over the date picker when it's a holiday
     * @param {Date} date Selected date
     */
    updateHolidayIndicator(date) {
        const indicator = document.getElementById('holiday-indicator');
        const datePicker = document.getElementById('predict-date');
        const navGroup = datePicker?.closest('.date-nav-group');
        if (!indicator || !datePicker) return;

        if (this.isHoliday(date)) {
            const holidayName = this.getHolidayName(date);
            indicator.textContent = holidayName;
            indicator.title = `${holidayName} - Click to change date`;
            indicator.classList.remove('hidden');
            datePicker.classList.add('hidden');
            navGroup?.classList.add('holiday-active');
        } else {
            indicator.classList.add('hidden');
            datePicker.classList.remove('hidden');
            navGroup?.classList.remove('holiday-active');
        }
    }

    /**
     * Set up click handler for holiday indicator to show date picker
     */
    _setupHolidayIndicatorClick() {
        const indicator = document.getElementById('holiday-indicator');
        const datePicker = document.getElementById('predict-date');
        if (!indicator || !datePicker) return;

        indicator.addEventListener('click', () => {
            indicator.classList.add('hidden');
            datePicker.classList.remove('hidden');
            datePicker.showPicker?.() || datePicker.focus();
        });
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
     * Generate custom dropdown options for RPP zones with full color support
     */
    generateZoneOptionsCustom() {
        let html = '<div class="custom-select-option" data-value="">Show all</div>';
        html += '<div class="custom-select-option" data-value="none">None</div>';

        html += RPP_ZONES.map(z => {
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
     * - d: dayIndex (0=Sunday, 1=Monday, ..., 6=Saturday, 7=Holiday)
     *      Note: 7 (Holiday) is a SCHEDULE TYPE, not a day of week
     *      Holiday schedules activate on specific dates (Jan 1, Thanksgiving, Dec 25)
     *      regardless of which day of the week those dates fall on
     * - s: startMin (minutes since midnight, e.g., 540 = 9:00 AM)
     * - e: endMin (minutes since midnight, e.g., 1080 = 6:00 PM)
     *
     * @param {Object} props Feature properties (slim format)
     * @returns {string} Color hex code
     */
    getSmartSweepingColor(props) {
        return this.getSmartSweepingColorFast(props);
    }

    /**
     * Fast color calculation for merged segments with multiple schedules
     * Returns the MOST URGENT color across all schedules:
     *   Red:    Street cleaning NOW (in progress) - priority 3
     *   Orange: Street cleaning later today (upcoming) - priority 2
     *   Yellow: Street cleaning tomorrow - priority 1
     *   Green:  Already done today, or not until day after tomorrow - priority 0
     *
     * Holiday handling (day index 7):
     *   - On holidays: Holiday schedules (d=7) are active, regular schedules are suspended
     *   - On non-holidays: Holiday schedules are inactive (green), regular schedules apply
     *
     * Uses cached time values from _cacheCurrentTime() for performance.
     *
     * @param {Object} props Feature properties with sc (schedules) array
     * @returns {string} Color hex code
     */
    getSmartSweepingColorFast(props) {
        // New format: props.sc is array of schedules [{d, s, e}, ...]
        const schedules = props.sc;
        if (!schedules || schedules.length === 0) {
            return '#808080';  // Gray: no schedules
        }

        // Color priorities (higher = more urgent)
        const colorPriority = {
            '#ff0000': 3,  // Red: NOW
            '#ffa500': 2,  // Orange: later today
            '#ffff00': 1,  // Yellow: tomorrow
            '#81c784': 0,  // Green: 2+ days away
            '#808080': -1  // Gray: incomplete
        };

        let bestColor = '#81c784';  // Default to green
        let bestPriority = 0;

        // Check each schedule and keep the most urgent color
        for (const schedule of schedules) {
            const color = this._getScheduleColor(schedule);
            const priority = colorPriority[color] ?? -1;
            if (priority > bestPriority) {
                bestPriority = priority;
                bestColor = color;
            }
            // Early exit if we found red (most urgent)
            if (bestPriority === 3) break;
        }

        return bestColor;
    }

    /**
     * Get color for a single schedule
     * @param {Object} schedule Schedule object with d, s, e, w, h
     * @returns {string} Color hex code
     */
    _getScheduleColor(schedule) {
        const { d: dayIndex, s: startMin, e: endMin, w: weekPattern } = schedule;

        // Validate required fields
        if (dayIndex === undefined || startMin === undefined || endMin === undefined) {
            return '#808080';  // Gray: incomplete data
        }

        const isHolidaySchedule = dayIndex === 7;

        // Delegate to appropriate handler
        if (isHolidaySchedule) {
            return this._getHolidayScheduleColor(schedule, startMin, endMin);
        } else {
            return this._getRegularScheduleColor(schedule, dayIndex, startMin, endMin, weekPattern);
        }
    }

    /**
     * Get color for a holiday schedule (dayIndex = 7)
     * Holiday schedules only activate on actual holidays
     * @param {Object} schedule Schedule object
     * @param {number} startMin Start time in minutes
     * @param {number} endMin End time in minutes
     * @returns {string} Color hex code
     */
    _getHolidayScheduleColor(schedule, startMin, endMin) {
        const currentMinutes = this._cachedMinutes ?? 0;
        const todayIsHoliday = this._cachedTodayIsHoliday ?? false;
        const tomorrowIsHoliday = this._cachedTomorrowIsHoliday ?? false;

        if (todayIsHoliday) {
            if (currentMinutes >= startMin && currentMinutes < endMin) {
                return '#ff0000';  // Red: Holiday cleaning NOW
            }
            if (currentMinutes < startMin) {
                return '#ffa500';  // Orange: Holiday cleaning later today
            }
            return '#81c784';  // Green: Holiday cleaning already done
        }

        if (tomorrowIsHoliday) {
            return '#ffff00';  // Yellow: Holiday cleaning tomorrow
        }

        return '#81c784';  // Green: No holiday cleaning scheduled
    }

    /**
     * Get color for a regular schedule (dayIndex 0-6)
     * Regular schedules are suspended on holidays unless h=1 (continues on holidays)
     * @param {Object} schedule Schedule object
     * @param {number} dayIndex Day of week (0-6)
     * @param {number} startMin Start time in minutes
     * @param {number} endMin End time in minutes
     * @param {string} weekPattern Week pattern bitmap
     * @returns {string} Color hex code
     */
    _getRegularScheduleColor(schedule, dayIndex, startMin, endMin, weekPattern) {
        const currentDayIndex = this._cachedDayIndex ?? this.predictedDate?.getDay() ?? new Date().getDay();
        const currentMinutes = this._cachedMinutes ?? 0;
        const tomorrowDayIndex = this._cachedTomorrowIndex ?? ((currentDayIndex + 1) % 7);
        const todayIsHoliday = this._cachedTodayIsHoliday ?? false;
        const tomorrowIsHoliday = this._cachedTomorrowIsHoliday ?? false;
        const weekOfMonth = this._cachedWeekOfMonth ?? 1;
        const tomorrowWeekOfMonth = this._cachedTomorrowWeekOfMonth ?? 1;

        // Check if schedule is suspended due to holidays
        const continuesOnHoliday = schedule.h === 1;
        if (todayIsHoliday && dayIndex === currentDayIndex && !continuesOnHoliday) {
            return '#81c784';  // Green: Holiday, regular cleaning suspended
        }
        if (tomorrowIsHoliday && dayIndex === tomorrowDayIndex && !continuesOnHoliday) {
            return '#81c784';  // Green: Tomorrow is holiday, regular cleaning suspended
        }

        // Check if schedule is active today
        if (dayIndex === currentDayIndex && this._weekPatternMatches(weekPattern, weekOfMonth)) {
            if (currentMinutes >= startMin && currentMinutes < endMin) {
                return '#ff0000';  // Red: No parking now
            }
            if (currentMinutes < startMin) {
                return '#ffa500';  // Orange: Sweeping later today
            }
            return '#81c784';  // Green: Already done today
        }

        // Check if schedule is active tomorrow
        if (dayIndex === tomorrowDayIndex && this._weekPatternMatches(weekPattern, tomorrowWeekOfMonth)) {
            return '#ffff00';  // Yellow: Sweeping tomorrow
        }

        // Sweeping is 2+ days away or week pattern doesn't match
        return '#81c784';  // Green: Not until day after tomorrow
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
    // Holiday Detection & Schedule Logic
    //
    // SF street cleaning is SUSPENDED on holidays: New Year's Day, Thanksgiving, Christmas
    // Streets with dayIndex=7 ("Holiday" schedule type) are cleaned on these specific dates.
    //
    // Important: Day index 7 is a SCHEDULE TYPE, not a day of the week.
    // Holiday schedules activate on specific calendar dates, regardless of which day of
    // the week those dates fall on (e.g., Christmas 2025 is Thursday, but uses dayIndex=7).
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
        // Use layer manager's zone filter (custom map only)
        this.layerManager.setZoneFilter(this.selectedZone);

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
            // Keep settings panel visible when switching back to simple
            if (simpleSettings) {
                simpleSettings.classList.remove('hidden');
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
     * Refresh street sweeping layer to apply new colors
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

        const canvasLayer = this.layerManager.getCanvasStreetLayer();
        if (canvasLayer) {
            canvasLayer.setColorFunction((props) => {
                return this.currentMode === 'simple'
                    ? this.getSmartSweepingColor(props)
                    : this.layerManager.getStreetSweepingColor(props);
            });
        }

        const elapsed = (performance.now() - startTime).toFixed(1);
        console.log(`Street sweeping colors refreshed in ${elapsed}ms (${this.currentMode} mode)`);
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

        // Cache week-of-month (1-5) for today and tomorrow
        const tomorrow = new Date(selectedDate);
        tomorrow.setDate(tomorrow.getDate() + 1);
        this._cachedWeekOfMonth = this._getWeekOfMonth(selectedDate);
        this._cachedTomorrowWeekOfMonth = this._getWeekOfMonth(tomorrow);

        // Cache holiday status
        this._cachedTodayIsHoliday = this.isHoliday(selectedDate);
        this._cachedTomorrowIsHoliday = this.isHoliday(tomorrow);
    }

    /**
     * Get week-of-month (1-5) for a date
     * Week 1 = days 1-7, Week 2 = days 8-14, etc.
     * @param {Date} date
     * @returns {number} 1-5
     */
    _getWeekOfMonth(date) {
        return Math.ceil(date.getDate() / 7);
    }

    /**
     * Check if a week pattern includes the given week-of-month
     * @param {string} pattern Week pattern like "10101" (weeks 1,3,5) or empty (all weeks)
     * @param {number} weekOfMonth 1-5
     * @returns {boolean}
     */
    _weekPatternMatches(pattern, weekOfMonth) {
        // Empty pattern = every week
        if (!pattern) return true;
        // Check if the bit for this week is set (0-indexed)
        return pattern[weekOfMonth - 1] === '1';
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
