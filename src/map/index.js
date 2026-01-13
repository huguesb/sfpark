/**
 * Custom map implementation for SF Park
 *
 * Architecture:
 * - SFParkMapBase: Shared logic (data layers, hit testing, popups, events)
 * - SFParkMap: Canvas 2D renderer (default)
 * - SFParkMapWebGL: WebGL renderer (add ?webgl=1 to URL)
 * - ViewportController: Pan/zoom gestures and coordinate transforms
 * - CustomLayerManager: Layer visibility and data loading
 * - CustomGeolocationController: GPS location handling
 *
 * Features:
 * - Single canvas render loop (no lag between layers)
 * - Vector basemap (OSM roads/parks/water, pre-processed)
 * - R-tree spatial indexing for fast hit testing
 * - Direct integration with parking data
 */

export { SFParkMapBase } from './SFParkMapBase.js';
export { SFParkMap } from './SFParkMap.js';
export { SFParkMapWebGL } from './SFParkMapWebGL.js';
export { ViewportController } from './ViewportController.js';
export { CustomLayerManager } from './CustomLayerManager.js';
export { CustomGeolocationController } from './CustomGeolocationController.js';
