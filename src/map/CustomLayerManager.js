/**
 * CustomLayerManager - Layer manager for SFParkMap
 *
 * Manages layer visibility, data loading, and color functions.
 */

import { showToast } from '../utils.js';

// Day colors (same as layers.js)
const DAY_COLORS = [
    '#f032e6',  // 0 = Sunday
    '#e6194B',  // 1 = Monday
    '#f58231',  // 2 = Tuesday
    '#ffe119',  // 3 = Wednesday
    '#3cb44b',  // 4 = Thursday
    '#4363d8',  // 5 = Friday
    '#911eb4',  // 6 = Saturday
    '#00ced1',  // 7 = Holiday
    '#888888'   // Unknown
];

// Zone colors
const ZONE_COLORS = {
    'A': '#e6194B', 'B': '#f58231', 'C': '#ffe119', 'D': '#bfef45',
    'E': '#3cb44b', 'F': '#42d4f4', 'G': '#4363d8', 'H': '#911eb4',
    'I': '#f032e6', 'J': '#fabed4', 'K': '#469990', 'L': '#dcbeff',
    'M': '#9A6324', 'N': '#fffac8', 'O': '#800000', 'P': '#aaffc3',
    'Q': '#808000', 'R': '#ffd8b1', 'S': '#000075', 'T': '#a9a9a9',
    'U': '#e6beff', 'V': '#aa6e28', 'W': '#4b0082', 'X': '#ff69b4',
    'Y': '#00ced1', 'Z': '#ff6347', 'AA': '#FF1493', 'BB': '#32CD32',
    'CC': '#FF8C00', 'DD': '#9370DB', 'EE': '#20B2AA', 'FF': '#DC143C',
    'HV': '#8B4513'
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Holiday'];

function formatDayName(dayIndex) {
    return DAY_NAMES[dayIndex] ?? '';
}

function formatTime(minutes) {
    if (minutes === undefined || minutes === null) return '';
    const hour = Math.floor(minutes / 60);
    if (hour === 0) return '12AM';
    if (hour === 12) return '12PM';
    if (hour < 12) return `${hour}AM`;
    return `${hour - 12}PM`;
}

function formatWeekPattern(pattern) {
    if (!pattern || pattern === '11111') return '';  // Every week
    if (pattern === '10101') return '(odd weeks)';
    if (pattern === '01010') return '(even weeks)';
    // Build list of specific weeks
    const weeks = [];
    for (let i = 0; i < pattern.length; i++) {
        if (pattern[i] === '1') weeks.push(i + 1);
    }
    if (weeks.length === 0) return '';
    if (weeks.length === 1) return `(week ${weeks[0]})`;
    return `(weeks ${weeks.join(', ')})`;
}

/**
 * Collapse consecutive days into ranges (e.g., [1,2,3,4,5] -> "Mon–Fri")
 * @param {number[]} days Sorted array of day indices (0-7)
 * @returns {string} Collapsed day string
 */
function collapseDays(days) {
    if (days.length === 0) return '';
    if (days.length === 1) return DAY_NAMES[days[0]] || '';

    // Find consecutive runs (only for days 0-6, Holiday=7 is always separate)
    const runs = [];
    let runStart = days[0];
    let runEnd = days[0];

    for (let i = 1; i < days.length; i++) {
        const day = days[i];
        // Continue run if consecutive and both are regular weekdays (0-6)
        if (day === runEnd + 1 && runEnd < 6 && day <= 6) {
            runEnd = day;
        } else {
            runs.push([runStart, runEnd]);
            runStart = day;
            runEnd = day;
        }
    }
    runs.push([runStart, runEnd]);

    // Format runs
    return runs.map(([start, end]) => {
        if (start === end) {
            return DAY_NAMES[start] || '';
        }
        // Use short names for ranges
        const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Holiday'];
        return `${SHORT_DAYS[start]}–${SHORT_DAYS[end]}`;
    }).join(', ');
}

export class CustomLayerManager {
    constructor(map, dataLoader) {
        this.map = map;
        this.dataLoader = dataLoader;
        this.layers = new Map();
        this.layerGroups = new Map();
        this.activeFilters = new Map();

        // Color function (can be overridden by SmartViewController)
        this._streetColorFn = (props) => this.getStreetSweepingColor(props);

        // Zone filter (null = show all, 'none' = hide all, 'X' = show only zone X)
        this._selectedZone = null;

        // Load basemap in background
        this.loadBasemap();
    }

    /**
     * Load basemap data (OSM roads) in background with retry
     */
    async loadBasemap() {
        const maxRetries = 2;
        let lastError;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const basemapData = await this.dataLoader.fetchBasemap();
                this.map.setBasemapData(basemapData);
                return; // Success
            } catch (error) {
                lastError = error;
                console.warn(`Basemap load attempt ${attempt + 1} failed:`, error.message);

                if (attempt < maxRetries) {
                    // Wait before retrying (exponential backoff)
                    await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)));
                }
            }
        }

        // All retries exhausted - show user feedback
        console.error('Failed to load basemap after retries:', lastError.message);
        this.showBasemapError();
    }

    /**
     * Show basemap load error notification
     */
    showBasemapError() {
        showToast('Map background failed to load', {
            type: 'warning',
            id: 'basemap-error',
            duration: 5000,
            position: 'bottom'
        });
    }

    /**
     * Show a layer on the map
     */
    async showLayer(layerName) {
        if (this.isLayerVisible(layerName)) return;

        let data = this.layers.get(layerName);
        if (!data) {
            data = await this.fetchLayerData(layerName);
            this.layers.set(layerName, data);
        }

        this.layerGroups.set(layerName, true);

        __PERF__ && console.time(`⏱ render:${layerName}`);

        if (layerName === 'streetSweeping') {
            this.map.setStreetData(data);
            this.map.setStreetColorFunction(this._streetColorFn);
            this.map.setStreetPopupFunction((props, color) =>
                this.createCompactStreetPopup(layerName, props, color)
            );
            this.updateFeatureCount(layerName, data.features?.length || 0);
        } else if (layerName === 'parkingRegulations') {
            this.map.setZoneData(data);
            this.map.setZoneColorFunction((props) => this._getZoneColor(props));
            this.map.setZonePopupFunction((props, color) =>
                this.createZoneHoverPopup(props, color)
            );
            this.updateFeatureCount(layerName, data.features?.length || 0);
        } else if (layerName === 'parkingMeters') {
            this.map.setMeterData(data);
            this.map.setMeterColorFunction(() => '#ff6b6b');
            this.map.setMeterPopupFunction((props, color) =>
                this.createMeterPopup(props, color)
            );
            this.updateFeatureCount(layerName, data.features?.length || 0);
        } else if (layerName === 'blueZones') {
            this.map.setBlueZoneData(data);
            this.map.setBlueZoneColorFunction(() => '#2196f3');
            this.map.setBlueZonePopupFunction((props, color) =>
                this.createBlueZonePopup(props, color)
            );
            this.updateFeatureCount(layerName, data.features?.length || 0);
        }

        __PERF__ && console.timeEnd(`⏱ render:${layerName}`);
    }

    /**
     * Hide a layer from the map
     */
    hideLayer(layerName) {
        this.layerGroups.delete(layerName);

        if (layerName === 'streetSweeping') {
            this.map.setStreetData(null);
        } else if (layerName === 'parkingRegulations') {
            this.map.setZoneData(null);
        } else if (layerName === 'parkingMeters') {
            this.map.setMeterData(null);
        } else if (layerName === 'blueZones') {
            this.map.setBlueZoneData(null);
        }
    }

    /**
     * Toggle layer visibility
     */
    async toggleLayer(layerName, visible) {
        if (visible) {
            await this.showLayer(layerName);
        } else {
            this.hideLayer(layerName);
        }
    }

    /**
     * Check if layer is visible
     */
    isLayerVisible(layerName) {
        return this.layerGroups.has(layerName);
    }

    /**
     * Fetch layer data
     */
    async fetchLayerData(layerName) {
        switch (layerName) {
            case 'parkingRegulations':
                return await this.dataLoader.fetchParkingRegulations();
            case 'streetSweeping':
                return await this.dataLoader.fetchStreetSweeping();
            case 'parkingMeters':
                return await this.dataLoader.fetchParkingMeters();
            case 'blueZones':
                return await this.dataLoader.fetchBlueZones();
            default:
                throw new Error(`Unknown layer: ${layerName}`);
        }
    }

    /**
     * Get layer data
     */
    getLayerData(layerName) {
        return this.layers.get(layerName) || null;
    }

    /**
     * Get street sweeping color by day (for detailed view)
     * For multi-day segments, returns a distinct purple color
     */
    getStreetSweepingColor(props) {
        // New format: props.sc is array of schedules
        const schedules = props.sc;
        if (!schedules || schedules.length === 0) {
            return '#888888';  // Gray: no schedules
        }

        // For single-day segments, use that day's color
        if (schedules.length === 1) {
            const dayIndex = schedules[0].d;
            if (dayIndex !== undefined && dayIndex >= 0 && dayIndex <= 7) {
                return DAY_COLORS[dayIndex];
            }
            return '#888888';
        }

        // For multi-day segments, use a distinct purple color
        // This indicates "multiple cleaning days" in detailed view
        return '#9c27b0';  // Purple for multi-day
    }

    /**
     * Get zone color by name
     */
    getZoneColorByName(zoneName) {
        return ZONE_COLORS[zoneName] || '#3388ff';
    }

    /**
     * Get zone color (with filter applied)
     * @private
     */
    _getZoneColor(props) {
        const zone = props.z;
        // Check filter
        if (this._selectedZone === 'none') {
            return null;  // Hide all
        }
        if (this._selectedZone && this._selectedZone !== zone) {
            return null;  // Hide non-matching
        }
        return this.getZoneColorByName(zone);
    }

    /**
     * Set zone filter and refresh display
     * @param {string|null} zone Zone to show ('X', 'none' for none, null for all)
     */
    setZoneFilter(zone) {
        this._selectedZone = zone;
        // Re-apply color function to trigger re-render
        this.map.setZoneColorFunction((props) => this._getZoneColor(props));
    }

    /**
     * Get feature style for a layer
     */
    getFeatureStyle(layerName, feature) {
        const props = feature.properties || feature;
        if (layerName === 'streetSweeping') {
            const color = this._streetColorFn(props);
            return { color, weight: 3, opacity: 0.85 };
        }
        if (layerName === 'parkingRegulations') {
            const color = this.getZoneColorByName(props.z);
            return { color, weight: 3, opacity: 0.8, fillOpacity: 0.2 };
        }
        return { color: '#666', weight: 2, opacity: 0.6 };
    }

    /**
     * Get pooled style (for compatibility)
     */
    getPooledSweepingStyle(color) {
        return { color, weight: 3, opacity: 0.85 };
    }

    /**
     * Get the canvas street layer (returns a compatible interface)
     */
    getCanvasStreetLayer() {
        const self = this;
        return {
            setColorFunction(colorFn) {
                self._streetColorFn = colorFn;
                // Re-apply filters if any are active
                const filters = self.activeFilters.get('streetSweeping');
                if (filters && filters.weekday !== undefined) {
                    self.applyFilters('streetSweeping', filters);
                } else {
                    self.map.setStreetColorFunction(colorFn);
                }
            },
            refreshColors() {
                self.map.refreshStreetColors();
            },
            getTotalCount() {
                return self.layers.get('streetSweeping')?.features?.length || 0;
            },
            getVisibleCount() {
                return self.layers.get('streetSweeping')?.features?.length || 0;
            }
        };
    }

    /**
     * Refresh street sweeping colors
     */
    refreshStreetSweepingColors() {
        this.map.refreshStreetColors();
    }

    /**
     * Set street sweeping color function
     */
    setStreetSweepingColorFunction(colorFn) {
        this._streetColorFn = colorFn;
        this.map.setStreetColorFunction(colorFn);
    }

    /**
     * Create compact street popup
     */
    createCompactStreetPopup(layerName, props, color) {
        const streetName = props.n || 'Street Cleaning';
        const side = props.sd === 'L' ? 'Left side' : props.sd === 'R' ? 'Right side' : '';

        // Build schedule lines (new format: props.sc is array of schedules)
        const schedules = props.sc || [];

        // Group schedules by (time, week pattern, holiday flag) to collapse days
        const groups = new Map();
        for (const sc of schedules) {
            const key = `${sc.s}|${sc.e}|${sc.w || ''}|${sc.h || 0}`;
            if (!groups.has(key)) {
                groups.set(key, { s: sc.s, e: sc.e, w: sc.w, h: sc.h, days: new Set() });
            }
            groups.get(key).days.add(sc.d);
        }

        // Convert groups to schedule lines, sorted by earliest day then start time
        const scheduleLines = [...groups.values()]
            .map(g => ({
                ...g,
                days: [...g.days].sort((a, b) => a - b),
                minDay: Math.min(...g.days)
            }))
            .sort((a, b) => a.minDay !== b.minDay ? a.minDay - b.minDay : a.s - b.s)
            .map(g => {
                const dayStr = collapseDays(g.days);
                const fromHour = formatTime(g.s);
                const toHour = formatTime(g.e);
                const timeRange = fromHour && toHour ? `${fromHour}–${toHour}` : '';
                const weekInfo = formatWeekPattern(g.w);
                // Only show "(incl. holidays)" for regular weekdays, not for Holiday schedules
                const isHolidaySchedule = g.days.length === 1 && g.days[0] === 7;
                const holidayInfo = g.h && !isHolidaySchedule ? '(incl. holidays)' : '';
                return [dayStr, timeRange, weekInfo, holidayInfo].filter(Boolean).join(' ');
            });

        // RPP zone info
        let rppInfo = '';
        if (props.z) {
            const zones = props.z.split(',');
            const hrLimit = props.hr || 2;
            const zoneLabel = zones.length > 1 ? 'RPP Zones' : 'RPP Zone';
            rppInfo = `<div class="street-rpp-info">${zoneLabel} ${zones.join(', ')} · ${hrLimit}hr limit</div>`;
        }

        // Format schedules as list or single line
        let scheduleHtml = '';
        if (scheduleLines.length === 1) {
            scheduleHtml = `<div class="street-time-info">${scheduleLines[0]}${side ? ' · ' + side : ''}</div>`;
        } else if (scheduleLines.length > 1) {
            const listItems = scheduleLines.map(s => `<li>${s}</li>`).join('');
            scheduleHtml = `
                <div class="street-time-info">${side}</div>
                <ul class="street-schedule-list">${listItems}</ul>
            `;
        }

        return `
            <div class="street-hover-popup" style="border-color: ${color}">
                <strong>${streetName}</strong>
                ${scheduleHtml}
                ${rppInfo}
            </div>
        `;
    }

    /**
     * Create zone popup
     * @param {Object} props Zone properties
     * @param {string} color Zone color
     * @param {boolean} isFirst Whether this is the first zone in a multi-zone popup
     * @param {boolean} isLast Whether this is the last zone in a multi-zone popup
     */
    createZoneHoverPopup(props, color, isFirst = true, isLast = true) {
        const zoneName = props.z;
        const timeLimit = props.hr ? `${props.hr}hr limit` : '';

        // Add position classes for proper border styling in multi-zone popups
        const positionClasses = [
            'zone-hover-popup',
            isFirst ? 'zone-first' : '',
            isLast ? 'zone-last' : '',
            (!isFirst || !isLast) ? 'zone-multi' : ''
        ].filter(Boolean).join(' ');

        return `
            <div class="${positionClasses}" style="border-left-color: ${color}">
                <strong>RPP Zone ${zoneName || '?'}</strong>
                ${timeLimit ? `<div class="zone-time-info">${timeLimit}</div>` : ''}
            </div>
        `;
    }

    /**
     * Create parking meter popup
     */
    createMeterPopup(props, color) {
        const streetName = props.n || 'Parking Meter';
        const rates = props.r || '';
        const meterType = props.mt || '';
        const isActive = props.a !== false;

        return `
            <div class="meter-hover-popup" style="border-color: ${color}">
                <strong>${streetName}</strong>
                ${meterType ? `<div class="meter-type">${meterType}</div>` : ''}
                ${rates ? `<div class="meter-rates">${rates}</div>` : ''}
                ${!isActive ? '<div class="meter-inactive">Inactive</div>' : ''}
            </div>
        `;
    }

    /**
     * Create blue zone (accessible parking) popup
     */
    createBlueZonePopup(props, color) {
        const address = props.ad || 'Accessible Parking';
        const legend = props.lg || '';
        const detail = props.dt || '';
        const spaceLength = props.sl ? `${props.sl} ft` : '';

        return `
            <div class="blue-zone-hover-popup" style="border-color: ${color}">
                <strong>${address}</strong>
                ${legend ? `<div class="blue-zone-legend">${legend}</div>` : ''}
                ${detail ? `<div class="blue-zone-detail">${detail}</div>` : ''}
                ${spaceLength ? `<div class="blue-zone-length">${spaceLength}</div>` : ''}
            </div>
        `;
    }

    /**
     * Update feature count in UI
     */
    updateFeatureCount(layerName, count) {
        const countEl = document.querySelector(`[data-count="${layerName}"]`);
        if (countEl) {
            countEl.textContent = `(${count.toLocaleString()})`;
        }
    }

    /**
     * Apply filters to a layer
     */
    applyFilters(layerName, filters) {
        this.activeFilters.set(layerName, filters);

        if (layerName === 'streetSweeping') {
            // Re-apply street color function with filter
            this.map.setStreetColorFunction((props) => {
                // Check day filter
                const dayFilters = this.activeFilters.get('streetSweeping')?.weekday;
                if (dayFilters !== undefined) {
                    if (dayFilters.length === 0) {
                        return null;  // Hide all
                    }
                    // New format: props.sc is array of schedules
                    // Show segment if ANY schedule matches filter
                    const schedules = props.sc || [];
                    const hasMatchingDay = schedules.some(sc =>
                        dayFilters.includes(String(sc.d))
                    );
                    if (!hasMatchingDay) {
                        return null;  // Hide: no matching days
                    }
                }
                return this._streetColorFn(props);
            });
        }
    }

    /**
     * Clear filters
     */
    clearFilters(layerName) {
        this.activeFilters.delete(layerName);

        if (layerName === 'streetSweeping') {
            // Re-apply color function without filtering
            this.map.setStreetColorFunction(this._streetColorFn);
        }
    }
}
