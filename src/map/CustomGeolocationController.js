/**
 * CustomGeolocationController - Geolocation for SFParkMap
 *
 * Handles browser geolocation and displays user position on the map.
 */

export class CustomGeolocationController {
    constructor(map) {
        this.map = map;
        this.watchId = null;
        this.hasLocation = false;
        this._lastCoords = null;
    }

    /**
     * Request user's current location
     */
    async requestLocation() {
        if (!navigator.geolocation) {
            console.warn('Geolocation not supported');
            return null;
        }

        return new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    const lat = position.coords.latitude;
                    const lng = position.coords.longitude;
                    this.updateUserLocation(position.coords);
                    this.map.setCenter(lat, lng);
                    this.map.setZoom(16);
                    resolve(position.coords);
                },
                (error) => {
                    console.warn('Geolocation failed:', error.message);
                    resolve(null);
                },
                { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
            );
        });
    }

    /**
     * Get current position (one-shot, no map update)
     */
    async getCurrentPosition() {
        if (!navigator.geolocation) {
            return null;
        }

        return new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    resolve({
                        lat: position.coords.latitude,
                        lng: position.coords.longitude
                    });
                },
                () => resolve(null),
                { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
            );
        });
    }

    /**
     * Start watching location
     */
    startWatching() {
        if (!navigator.geolocation || this.watchId) return;

        this.watchId = navigator.geolocation.watchPosition(
            (position) => this.updateUserLocation(position.coords),
            (error) => console.warn('Watch error:', error.message),
            { enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 }
        );
    }

    /**
     * Stop watching location
     */
    stopWatching() {
        if (this.watchId) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
        }
    }

    /**
     * Update user location on map
     */
    updateUserLocation(coords) {
        this._lastCoords = coords;
        this.map.setUserLocation(coords.latitude, coords.longitude, coords.accuracy);

        if (!this.hasLocation) {
            this.hasLocation = true;
            this.showRecenterButton();
        }
    }

    /**
     * Recenter on user location
     */
    recenter() {
        if (this._lastCoords) {
            this.map.setCenter(this._lastCoords.latitude, this._lastCoords.longitude);
            this.map.setZoom(16);
        }
    }

    /**
     * Show recenter button
     */
    showRecenterButton() {
        const btn = document.getElementById('recenter-btn');
        if (btn) {
            btn.classList.remove('hidden');
            if (!btn.hasAttribute('data-listener')) {
                btn.addEventListener('click', () => this.recenter());
                btn.setAttribute('data-listener', 'true');
            }
        }
    }

    /**
     * Cleanup
     */
    destroy() {
        this.stopWatching();
        this.map.clearUserLocation();
    }
}
