/**
 * Main entry point for the SF Park application
 * Initializes the map, geolocation, data loading, and UI components
 */

import { SFParkMapAdapter } from './map/SFParkMapAdapter.js';
import { CustomGeolocationController } from './map/CustomGeolocationController.js';
import { CustomLayerManager } from './map/CustomLayerManager.js';
import { DataLoader } from './dataLoader.js';
import { UIController } from './ui.js';
import { SmartViewController } from './smartView.js';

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
        console.log('Initializing SF Park application...');

        // Initialize map
        const container = document.getElementById('map');
        app.map = new SFParkMapAdapter(container, {
            center: { lat: 37.7749, lng: -122.4194 },
            zoom: 13
        });
        console.log('Map initialized');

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
        console.log('Layer toggles initialized');

        // Start prefetching data in background (non-blocking)
        // Pass callback to enable checkboxes as data loads
        app.dataLoader.prefetchAllLayers((layerName, hasValidData) => {
            app.uiController.enableLayerCheckbox(layerName, hasValidData);
        });

        // After prefetch starts, initialize smart view (loads street sweeping + RPP)
        app.smartView.initializeSmartView();

        // Set up network status monitoring
        setupNetworkMonitoring();

        // Update last update time
        app.uiController.updateLastUpdateTime();

        // Hide loading overlay
        const loadingOverlay = document.getElementById('loading-overlay');
        if (loadingOverlay) {
            loadingOverlay.classList.add('hidden');
        }

        console.log('SF Park application initialized successfully');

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
    // Monitor online/offline status
    window.addEventListener('online', () => {
        console.log('Network connection restored');
        if (app.dataLoader) {
            app.dataLoader.hideStaleDataWarning();
        }

        // Show notification
        showNetworkNotification('Back online', 'success');
    });

    window.addEventListener('offline', () => {
        console.log('Network connection lost');
        if (app.dataLoader) {
            app.dataLoader.showStaleDataWarning();
        }

        // Show notification
        showNetworkNotification('No network connection - using cached data', 'warning');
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
