/**
 * CustomGeolocationController - Geolocation for custom SFParkMap
 *
 * Simplified geolocation controller that works with the custom map.
 */

export class CustomGeolocationController {
    constructor(mapAdapter) {
        this.adapter = mapAdapter;
        this.map = mapAdapter.map;
        this.userMarker = null;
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
                    console.log('Geolocation granted');
                    this.updateUserLocation(position.coords);
                    this.adapter.setView(
                        [position.coords.latitude, position.coords.longitude],
                        16
                    );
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

        if (!this.userMarker) {
            this.userMarker = this.adapter.addUserMarker(
                coords.latitude,
                coords.longitude,
                coords.accuracy
            );
            this.hasLocation = true;
            this.showRecenterButton();
        } else {
            this.userMarker.setLatLng([coords.latitude, coords.longitude]);
        }
    }

    /**
     * Recenter on user location
     */
    recenter() {
        if (this._lastCoords) {
            this.adapter.setView(
                [this._lastCoords.latitude, this._lastCoords.longitude],
                16
            );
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
        if (this.userMarker) {
            this.userMarker.remove();
            this.userMarker = null;
        }
    }
}
