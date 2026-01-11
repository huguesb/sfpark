/**
 * Main entry point for the SF Park application
 * Initializes the map, geolocation, data loading, and UI components
 *
 * WebGL rendering backend:
 * - Add ?webgl=1 to URL to enable experimental WebGL rendering
 * - Falls back to Canvas 2D if WebGL is not supported
 */

// Performance timing: enable via __PERF__=true in index.html

import { SFParkMap } from './map/SFParkMap.js';
import { SFParkMapWebGL } from './map/SFParkMapWebGL.js';
import { CustomGeolocationController } from './map/CustomGeolocationController.js';
import { CustomLayerManager } from './map/CustomLayerManager.js';
import { DataLoader } from './dataLoader.js';
import { UIController } from './ui.js';
import { SmartViewController } from './smartView.js';

// Check URL parameter for WebGL mode
const useWebGL = new URLSearchParams(window.location.search).get('webgl') === '1';

// Application state
const app = {
    map: null,
    geolocation: null,
    dataLoader: null,
    layerManager: null,
    uiController: null,
    smartView: null
};

/**
 * Initialize the application
 */
async function init() {
    try {
        __PERF__ && console.time('⏱ app:total');
        __PERF__ && console.time('⏱ app:init');

        // Initialize map (use WebGL if ?webgl=1 in URL)
        __PERF__ && console.time('⏱ map:init');
        const container = document.getElementById('map');
        const MapClass = useWebGL ? SFParkMapWebGL : SFParkMap;

        try {
            app.map = new MapClass(container, {
                center: { lat: 37.7749, lng: -122.4194 },
                zoom: 13
            });
            console.log(`Map initialized with ${useWebGL ? 'WebGL' : 'Canvas 2D'} renderer`);
        } catch (e) {
            // Fall back to Canvas 2D if WebGL fails
            if (useWebGL) {
                console.warn('WebGL initialization failed, falling back to Canvas 2D:', e.message);
                app.map = new SFParkMap(container, {
                    center: { lat: 37.7749, lng: -122.4194 },
                    zoom: 13
                });
                console.log('Map initialized with Canvas 2D renderer (fallback)');
            } else {
                throw e;
            }
        }
        __PERF__ && console.timeEnd('⏱ map:init');

        // Initialize data loader
        app.dataLoader = new DataLoader();
        console.log('Data loader initialized');

        // Initialize geolocation and layer manager
        app.geolocation = new CustomGeolocationController(app.map);
        app.layerManager = new CustomLayerManager(app.map, app.dataLoader);
        console.log('Geolocation and layer manager initialized');

        // Non-blocking GPS request - will center if available, fail silently if not
        app.geolocation.requestLocation().then(coords => {
            if (coords) {
                console.log('GPS location detected and centered');
            } else {
                console.log('GPS not available, using default SF center');
            }
        });

        // Initialize UI controller
        app.uiController = new UIController(
            app.map,
            app.layerManager,
            app.geolocation,
            app.dataLoader
        );
        console.log('UI controller initialized');

        // Initialize smart view controller
        app.smartView = new SmartViewController(
            app.map,
            app.layerManager,
            app.uiController
        );
        console.log('Smart view controller initialized');

        // Re-initialize layer toggles now that SmartViewController has created the checkboxes
        app.uiController.initializeLayerToggles();
        app.uiController.initializeDayFilterDropdown();

        __PERF__ && console.timeEnd('⏱ app:init');

        // Load data in background (non-blocking)
        // Pass callback to enable checkboxes as each layer is decoded
        app.dataLoader.loadAllData((layerName, hasValidData) => {
            app.uiController.enableLayerCheckbox(layerName, hasValidData);
        });

        // After prefetch starts, initialize smart view (loads street sweeping + RPP)
        __PERF__ && console.time('⏱ smartView:init');
        app.smartView.initializeSmartView();
        __PERF__ && console.timeEnd('⏱ smartView:init');

        // Set up network status monitoring
        setupNetworkMonitoring();

        // Update last update time
        app.uiController.updateLastUpdateTime();

        // Hide loading overlay
        const loadingOverlay = document.getElementById('loading-overlay');
        if (loadingOverlay) {
            loadingOverlay.classList.add('hidden');
        }

        __PERF__ && console.timeEnd('⏱ app:total');
        console.log('App ready');

    } catch (error) {
        console.error('Failed to initialize application:', error);

        // Show error to user
        const loadingOverlay = document.getElementById('loading-overlay');
        if (loadingOverlay) {
            const spinner = loadingOverlay.querySelector('.spinner');
            const message = loadingOverlay.querySelector('p');

            if (spinner) spinner.style.display = 'none';
            if (message) {
                message.textContent = 'Failed to load application. Please refresh the page.';
                message.style.color = '#f44336';
            }

            // Add retry button
            const retryBtn = document.createElement('button');
            retryBtn.textContent = 'Retry';
            retryBtn.style.cssText = `
                margin-top: 16px;
                padding: 10px 24px;
                background: #2196F3;
                color: white;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                font-size: 16px;
            `;
            retryBtn.onclick = () => location.reload();
            loadingOverlay.appendChild(retryBtn);
        }
    }
}

/**
 * Set up network status monitoring
 */
function setupNetworkMonitoring() {
    window.addEventListener('online', () => {
        console.log('Network connection restored');
        showNetworkNotification('Back online', 'success');
    });

    window.addEventListener('offline', () => {
        console.log('Network connection lost');
        showNetworkNotification('No network connection', 'warning');
    });
}

/**
 * Show network status notification
 * @param {string} message Notification message
 * @param {string} type Notification type (success, warning, error)
 */
function showNetworkNotification(message, type) {
    const colors = {
        success: '#4CAF50',
        warning: '#ff9800',
        error: '#f44336'
    };

    const notification = document.createElement('div');
    notification.textContent = message;
    notification.style.cssText = `
        position: fixed;
        top: 80px;
        left: 50%;
        transform: translateX(-50%);
        background: ${colors[type] || colors.warning};
        color: white;
        padding: 12px 24px;
        border-radius: 8px;
        box-shadow: 0 4px 16px rgba(0,0,0,0.2);
        z-index: 10000;
        font-size: 14px;
    `;

    document.body.appendChild(notification);

    setTimeout(() => {
        notification.style.opacity = '0';
        notification.style.transition = 'opacity 0.3s';
        setTimeout(() => notification.remove(), 300);
    }, 3000);
}

// Start the application when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// Export app for debugging in console
window.sfParkApp = app;
