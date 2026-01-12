/**
 * Utility functions for the SF Park application
 * Includes formatting, geocoding, and data transformation helpers
 */

/**
 * Format a date/time string
 * @param {Date|string|number} date Date to format
 * @returns {string} Formatted date string
 */
export function formatDate(date) {
    const d = new Date(date);
    return d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
}

/**
 * Format a time string
 * @param {Date|string|number} date Date to format
 * @returns {string} Formatted time string
 */
export function formatTime(date) {
    const d = new Date(date);
    return d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
    });
}

/**
 * Build Nominatim geocoding URL
 * @param {string} query Search query
 * @returns {string} Geocoding URL
 */
export function buildGeocodingURL(query) {
    const params = new URLSearchParams({
        q: `${query}, San Francisco, CA`,
        format: 'json',
        limit: '5',
        bounded: '1',
        viewbox: '-122.52,37.71,-122.35,37.83', // SF bounds
        addressdetails: '1'
    });

    return `https://nominatim.openstreetmap.org/search?${params.toString()}`;
}

/**
 * Debounce a function
 * @param {Function} func Function to debounce
 * @param {number} wait Wait time in milliseconds
 * @returns {Function} Debounced function
 */
export function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

/**
 * Extract unique values from layer features
 * @param {Object} data Layer data with features array
 * @param {string} propertyPath Path to property (e.g., 'z' or 'props.zone')
 * @returns {Array} Array of unique values
 */
export function extractUniqueValues(data, propertyPath) {
    const values = new Set();

    if (!data || !data.features) {
        return [];
    }

    data.features.forEach(feature => {
        const value = getNestedProperty(feature, propertyPath);
        if (value !== undefined && value !== null) {
            values.add(value);
        }
    });

    return Array.from(values).sort();
}

/**
 * Get nested property from object
 * @param {Object} obj Object to get property from
 * @param {string} path Property path (e.g., 'properties.zone')
 * @returns {*} Property value
 */
function getNestedProperty(obj, path) {
    return path.split('.').reduce((current, key) => current?.[key], obj);
}

/**
 * Check if a point is within SF bounds
 * @param {number} lat Latitude
 * @param {number} lng Longitude
 * @returns {boolean} True if within SF bounds
 */
export function isWithinSFBounds(lat, lng) {
    return lat >= 37.70 && lat <= 37.84 && lng >= -122.53 && lng <= -122.35;
}

/**
 * Calculate distance between two points (haversine formula)
 * @param {number} lat1 Latitude of point 1
 * @param {number} lng1 Longitude of point 1
 * @param {number} lat2 Latitude of point 2
 * @param {number} lng2 Longitude of point 2
 * @returns {number} Distance in meters
 */
export function calculateDistance(lat1, lng1, lat2, lng2) {
    const R = 6371e3; // Earth's radius in meters
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lng2 - lng1) * Math.PI / 180;

    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) *
        Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
}

// =========================================================================
// Toast Notification System
// =========================================================================

const TOAST_COLORS = {
    success: '#4CAF50',
    warning: '#ff9800',
    error: '#f44336',
    info: '#2196F3'
};

/**
 * Show a toast notification
 * @param {string} message Message to display (can include HTML)
 * @param {Object} options Toast options
 * @param {string} options.type Type of toast: 'success', 'warning', 'error', 'info'
 * @param {string} options.id Optional unique ID to prevent duplicates
 * @param {number} options.duration Duration in ms before auto-dismiss (0 = no auto-dismiss)
 * @param {string} options.position Position: 'top' or 'bottom'
 * @returns {HTMLElement} The toast element (for manual removal if needed)
 */
export function showToast(message, options = {}) {
    const {
        type = 'info',
        id = null,
        duration = 3000,
        position = 'top'
    } = options;

    // Prevent duplicate toasts with same ID
    if (id && document.getElementById(id)) {
        return document.getElementById(id);
    }

    const toast = document.createElement('div');
    if (id) toast.id = id;
    toast.className = 'sfpark-toast';

    const positionY = position === 'bottom' ? 'bottom: 20px;' : 'top: 80px;';

    toast.style.cssText = `
        position: fixed;
        ${positionY}
        left: 50%;
        transform: translateX(-50%);
        background: ${TOAST_COLORS[type] || TOAST_COLORS.info};
        color: white;
        padding: 12px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 16px rgba(0,0,0,0.2);
        z-index: 10000;
        font-family: system-ui, sans-serif;
        font-size: 14px;
        text-align: center;
        max-width: 90vw;
        animation: slideDown 0.3s ease;
    `;
    toast.innerHTML = message;

    document.body.appendChild(toast);

    if (duration > 0) {
        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transition = 'opacity 0.3s';
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    return toast;
}

/**
 * Show an error toast with retry link
 * @param {string} title Error title
 * @param {string} message Error message
 * @param {Object} options Additional toast options
 */
export function showErrorToast(title, message, options = {}) {
    const html = `
        <strong>${title}</strong><br>
        ${message}<br>
        <a href="javascript:location.reload()" style="color: white; text-decoration: underline;">Retry</a>
    `;
    return showToast(html, { type: 'error', duration: 0, position: 'bottom', ...options });
}

// =========================================================================
// Dropdown Positioning Utilities
// =========================================================================

/**
 * Position a dropdown relative to its trigger button with smart edge detection.
 * Uses fixed positioning to escape overflow:hidden containers.
 *
 * @param {HTMLElement} button The trigger button
 * @param {HTMLElement} dropdown The dropdown element
 * @param {Object} options Positioning options
 * @param {string} options.align Horizontal alignment: 'left', 'right', or 'center'
 * @param {number} options.gap Gap between button and dropdown in pixels
 * @param {number} options.maxHeight Maximum dropdown height for flip detection
 */
export function positionDropdown(button, dropdown, options = {}) {
    const {
        align = 'left',
        gap = 4,
        maxHeight = 280
    } = options;

    const rect = button.getBoundingClientRect();
    const viewportHeight = window.innerHeight;

    dropdown.style.position = 'fixed';

    // Horizontal positioning
    if (align === 'right') {
        dropdown.style.right = `${window.innerWidth - rect.right}px`;
        dropdown.style.left = 'auto';
    } else if (align === 'center') {
        dropdown.style.left = `${rect.left + rect.width / 2}px`;
        dropdown.style.transform = 'translateX(-50%)';
    } else {
        dropdown.style.left = `${rect.left}px`;
        dropdown.style.right = 'auto';
    }

    dropdown.style.minWidth = `${rect.width}px`;

    // Vertical positioning: flip above if not enough room below
    if (rect.bottom + maxHeight > viewportHeight && rect.top > maxHeight) {
        // Position above
        dropdown.style.top = 'auto';
        dropdown.style.bottom = `${viewportHeight - rect.top + gap}px`;
    } else {
        // Position below
        dropdown.style.top = `${rect.bottom + gap}px`;
        dropdown.style.bottom = 'auto';
    }
}

/**
 * Set up dropdown event handlers with scroll/resize repositioning
 * @param {HTMLElement} button The trigger button
 * @param {HTMLElement} dropdown The dropdown element
 * @param {Object} options Options including positioning options
 * @param {Function} options.onOpen Callback when dropdown opens
 * @param {Function} options.onClose Callback when dropdown closes
 * @returns {Function} Cleanup function to remove event listeners
 */
export function setupDropdown(button, dropdown, options = {}) {
    const { onOpen, onClose, ...positionOptions } = options;

    const reposition = () => {
        if (!dropdown.classList.contains('hidden') && !dropdown.classList.contains('show')) {
            // Dropdown is visible (check both class conventions)
            positionDropdown(button, dropdown, positionOptions);
        } else if (dropdown.classList.contains('show')) {
            positionDropdown(button, dropdown, positionOptions);
        }
    };

    const close = () => {
        dropdown.classList.add('hidden');
        dropdown.classList.remove('show');
        button.classList.remove('active');
        onClose?.();
    };

    const toggle = (e) => {
        e.stopPropagation();
        const willOpen = dropdown.classList.contains('hidden') || !dropdown.classList.contains('show');

        if (willOpen) {
            dropdown.classList.remove('hidden');
            dropdown.classList.add('show');
            button.classList.add('active');
            positionDropdown(button, dropdown, positionOptions);
            onOpen?.();
        } else {
            close();
        }
    };

    const onClickOutside = (e) => {
        if (!dropdown.contains(e.target) && e.target !== button && !button.contains(e.target)) {
            close();
        }
    };

    // Prevent dropdown interactions from bubbling to map
    const stopPropagation = (e) => e.stopPropagation();

    button.addEventListener('click', toggle);
    document.addEventListener('click', onClickOutside);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    dropdown.addEventListener('click', stopPropagation);
    dropdown.addEventListener('wheel', stopPropagation, { passive: true });
    dropdown.addEventListener('touchstart', stopPropagation, { passive: true });
    dropdown.addEventListener('touchmove', stopPropagation, { passive: true });

    // Return cleanup function
    return () => {
        button.removeEventListener('click', toggle);
        document.removeEventListener('click', onClickOutside);
        window.removeEventListener('scroll', reposition, true);
        window.removeEventListener('resize', reposition);
        dropdown.removeEventListener('click', stopPropagation);
        dropdown.removeEventListener('wheel', stopPropagation);
        dropdown.removeEventListener('touchstart', stopPropagation);
        dropdown.removeEventListener('touchmove', stopPropagation);
    };
}
