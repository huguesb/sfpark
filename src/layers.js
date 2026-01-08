/**
 * Layer manager for handling map data layers
 * Manages layer visibility, styling, and filtering
 */

export class LayerManager {
    constructor(map, dataLoader) {
        this.map = map;
        this.dataLoader = dataLoader;
        this.layers = new Map();
        this.layerGroups = new Map();
    }

    /**
     * Show a layer on the map
     * @param {string} layerName Name of the layer
     */
    async showLayer(layerName) {
        console.log(`Showing layer: ${layerName}`);

        // TODO: Implement layer showing logic
        // - Check if layer already loaded
        // - Fetch data if needed
        // - Create Leaflet layer with appropriate styling
        // - Add to map
        // - Store in layerGroups
    }

    /**
     * Hide a layer from the map
     * @param {string} layerName Name of the layer
     */
    hideLayer(layerName) {
        console.log(`Hiding layer: ${layerName}`);

        const layerGroup = this.layerGroups.get(layerName);
        if (layerGroup) {
            this.map.removeLayer(layerGroup);
        }
    }

    /**
     * Toggle a layer on/off
     * @param {string} layerName Name of the layer
     * @param {boolean} visible Whether layer should be visible
     */
    async toggleLayer(layerName, visible) {
        if (visible) {
            await this.showLayer(layerName);
        } else {
            this.hideLayer(layerName);
        }
    }

    /**
     * Apply filters to a layer
     * @param {string} layerName Name of the layer
     * @param {Object} filters Filter criteria
     */
    applyFilters(layerName, filters) {
        console.log(`Applying filters to ${layerName}:`, filters);

        // TODO: Implement filtering logic
        // - Get layer features
        // - Match against filter criteria
        // - Update feature visibility/opacity
    }

    /**
     * Get layer data if already loaded
     * @param {string} layerName Name of the layer
     * @returns {Object|null} Layer data or null
     */
    getLayerData(layerName) {
        return this.layers.get(layerName) || null;
    }

    /**
     * Check if layer is currently visible
     * @param {string} layerName Name of the layer
     * @returns {boolean} True if visible
     */
    isLayerVisible(layerName) {
        const layerGroup = this.layerGroups.get(layerName);
        return layerGroup && this.map.hasLayer(layerGroup);
    }
}
