/**
 * Main entry point for the SF Park application
 * Initializes the map, geolocation, data loading, and UI components
 */

import { initializeMap } from './map.js';
import { GeolocationController } from './geolocation.js';
import { DataLoader } from './dataLoader.js';
import { LayerManager } from './layers.js';
import { UIController } from './ui.js';

// Application state
const app = {
    map: null,
    geolocation: null,
    dataLoader: null,
    layerManager: null,
    uiController: null
};

/**
 * Initialize the application
 */
async function init() {
    try {
        console.log('Initializing SF Park application...');

        // Initialize map
        app.map = initializeMap();
        console.log('Map initialized');

        // Initialize geolocation
        app.geolocation = new GeolocationController(app.map);
        const userLocation = await app.geolocation.requestLocation();

        if (userLocation) {
            console.log('User location detected:', userLocation);
            app.geolocation.startWatching();
        } else {
            console.log('Using default SF center location');
        }

        // Initialize data loader
        app.dataLoader = new DataLoader();
        console.log('Data loader initialized');

        // Initialize layer manager
        app.layerManager = new LayerManager(app.map, app.dataLoader);
        console.log('Layer manager initialized');

        // Initialize UI controller
        app.uiController = new UIController(
            app.map,
            app.layerManager,
            app.geolocation,
            app.dataLoader
        );
        console.log('UI controller initialized');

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
            const message = loadingOverlay.querySelector('p');
            if (message) {
                message.textContent = 'Failed to load application. Please refresh the page.';
                message.style.color = '#f44336';
            }
        }
    }
}

// Start the application when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// Export app for debugging in console
window.sfParkApp = app;
