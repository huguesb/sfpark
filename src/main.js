/**
 * Main entry point for the SF Park application
 * Initializes the map, geolocation, data loading, and UI components
 *
 * WebGL rendering backend:
 * - Auto-detects WebGL 2 support and uses it if available
 * - Override with ?webgl=0 (force Canvas) or ?webgl=1 (force WebGL)
 * - Falls back to Canvas 2D if WebGL initialization fails
 */

// Performance timing: enable via __PERF__=true in index.html

import { SFParkMap } from './map/SFParkMap.js';
import { SFParkMapWebGL } from './map/SFParkMapWebGL.js';
import { CustomGeolocationController } from './map/CustomGeolocationController.js';
import { CustomLayerManager } from './map/CustomLayerManager.js';
import { DataLoader } from './dataLoader.js';
import { UIController } from './ui.js';
import { SmartViewController } from './smartView.js';
import { showToast } from './utils.js';

/**
 * Detect WebGL 2 support
 * @returns {boolean} True if WebGL 2 is supported
 */
function detectWebGL2() {
    try {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2');
        return gl !== null;
    } catch {
        return false;
    }
}

/**
 * Determine which renderer to use based on support and URL override
 * @returns {{useWebGL: boolean, reason: string}}
 */
function selectRenderer() {
    const params = new URLSearchParams(window.location.search);
    const webglParam = params.get('webgl');

    // Explicit override via URL param
    if (webglParam === '0') {
        return { useWebGL: false, reason: 'disabled via URL' };
    }
    if (webglParam === '1') {
        return { useWebGL: true, reason: 'enabled via URL' };
    }

    // Auto-detect
    const supported = detectWebGL2();
    return {
        useWebGL: supported,
        reason: supported ? 'auto-detected' : 'not supported'
    };
}

const rendererSelection = selectRenderer();
let useWebGL = rendererSelection.useWebGL;
let rendererReason = rendererSelection.reason;
let actualRenderer = null; // Set after initialization

/**
 * Create map with automatic WebGL fallback to Canvas 2D
 * @param {HTMLElement} container Map container element
 * @param {Object} options Map options (center, zoom)
 * @param {boolean} preferWebGL Whether to try WebGL first
 * @returns {{map: Object, renderer: string, reason: string}} Map instance and renderer info
 */
function createMapWithFallback(container, options, preferWebGL) {
    const MapClass = preferWebGL ? SFParkMapWebGL : SFParkMap;
    const initialRenderer = preferWebGL ? 'webgl' : 'canvas';

    try {
        const map = new MapClass(container, options);
        return {
            map,
            renderer: initialRenderer,
            reason: rendererReason
        };
    } catch (e) {
        // If WebGL fails, fall back to Canvas 2D
        if (preferWebGL) {
            console.warn('WebGL initialization failed, falling back to Canvas 2D:', e.message);
            const map = new SFParkMap(container, options);
            return {
                map,
                renderer: 'canvas',
                reason: 'WebGL init failed'
            };
        } else {
            // Canvas 2D failed - this is fatal
            throw e;
        }
    }
}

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

        // Initialize map (auto-detect WebGL or use URL override)
        __PERF__ && console.time('⏱ map:init');
        const container = document.getElementById('map');

        const mapResult = createMapWithFallback(container, {
            center: { lat: 37.7749, lng: -122.4194 },
            zoom: 13
        }, useWebGL);

        app.map = mapResult.map;
        actualRenderer = mapResult.renderer;
        rendererReason = mapResult.reason;

        console.log(`Map initialized with ${actualRenderer === 'webgl' ? 'WebGL' : 'Canvas 2D'} renderer (${rendererReason})`);
        __PERF__ && console.timeEnd('⏱ map:init');

        // Initialize data loader
        app.dataLoader = new DataLoader();
        console.log('Data loader initialized');

        // Start fetching both data files in parallel immediately
        // Subsequent calls from CustomLayerManager and loadAllData will reuse these promises
        app.dataLoader.fetchAllParallel();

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

        // Initialize renderer indicator
        initRendererIndicator();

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
 * Initialize renderer indicator UI
 */
function initRendererIndicator() {
    const indicator = document.getElementById('renderer-indicator');
    if (!indicator) return;

    const isWebGL = actualRenderer === 'webgl';
    const otherRenderer = isWebGL ? 'Canvas' : 'WebGL';

    indicator.innerHTML = `
        <span class="renderer-name">${isWebGL ? 'WebGL' : 'Canvas'}</span>
        <span class="renderer-switch">→ ${otherRenderer}</span>
    `;
    indicator.title = `Currently using ${isWebGL ? 'WebGL 2' : 'Canvas 2D'} renderer (${rendererReason}). Click to switch to ${otherRenderer}.`;

    indicator.addEventListener('click', () => {
        switchRenderer(isWebGL ? 'canvas' : 'webgl');
    });
}

/**
 * Set up network status monitoring
 */
function setupNetworkMonitoring() {
    window.addEventListener('online', () => {
        console.log('Network connection restored');
        showToast('Back online', { type: 'success' });
    });

    window.addEventListener('offline', () => {
        console.log('Network connection lost');
        showToast('No network connection', { type: 'warning' });
    });
}

// Start the application when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

/**
 * Get current renderer information
 * @returns {{renderer: string, reason: string, webgl2Supported: boolean}}
 */
function getRendererInfo() {
    return {
        renderer: actualRenderer,
        reason: rendererReason,
        webgl2Supported: detectWebGL2()
    };
}

/**
 * Switch to a different renderer by reloading with appropriate URL param
 * @param {'webgl'|'canvas'} renderer - Target renderer
 */
function switchRenderer(renderer) {
    const url = new URL(window.location.href);
    if (renderer === 'webgl') {
        url.searchParams.set('webgl', '1');
    } else {
        url.searchParams.set('webgl', '0');
    }
    window.location.href = url.toString();
}

// Export app for debugging in console
window.sfParkApp = app;
window.sfParkApp.getRendererInfo = getRendererInfo;
window.sfParkApp.switchRenderer = switchRenderer;
