/**
 * Geolocation controller for GPS/user location tracking
 * Handles requesting location, tracking updates, and showing user position on map
 */

export class GeolocationController {
    constructor(map) {
        this.map = map;
        this.userMarker = null;
        this.watchId = null;
        this.hasLocation = false;
    }

    /**
     * Request user's current location
     * @returns {Promise<GeolocationCoordinates|null>} User coordinates or null if denied/unavailable
     */
    async requestLocation() {
        if (!navigator.geolocation) {
            console.warn('Geolocation not supported by browser');
            return null;
        }

        return new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    console.log('Geolocation permission granted');
                    this.updateUserLocation(position.coords);

                    // Center map on user location
                    this.map.setView(
                        [position.coords.latitude, position.coords.longitude],
                        16
                    );

                    resolve(position.coords);
                },
                (error) => {
                    console.warn('Geolocation denied or failed:', error.message);
                    resolve(null); // Fail gracefully
                },
                {
                    enableHighAccuracy: true,
                    timeout: 5000,
                    maximumAge: 0
                }
            );
        });
    }

    /**
     * Start watching user's location for continuous updates
     */
    startWatching() {
        if (!navigator.geolocation || this.watchId) {
            return;
        }

        this.watchId = navigator.geolocation.watchPosition(
            (position) => {
                this.updateUserLocation(position.coords);
            },
            (error) => {
                console.warn('Geolocation watch error:', error.message);
            },
            {
                enableHighAccuracy: false, // Balance battery vs accuracy
                timeout: 10000,
                maximumAge: 30000 // Accept positions up to 30s old
            }
        );

        console.log('Started watching user location');
    }

    /**
     * Stop watching user's location
     */
    stopWatching() {
        if (this.watchId) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
            console.log('Stopped watching user location');
        }
    }

    /**
     * Update user location marker on map
     * @param {GeolocationCoordinates} coords User coordinates
     */
    updateUserLocation(coords) {
        const latlng = [coords.latitude, coords.longitude];

        if (!this.userMarker) {
            // Create new marker
            this.userMarker = L.circleMarker(latlng, {
                radius: 8,
                fillColor: '#4285f4',
                color: 'white',
                weight: 2,
                fillOpacity: 1,
                interactive: false
            }).addTo(this.map);

            // Add accuracy circle
            this.accuracyCircle = L.circle(latlng, {
                radius: coords.accuracy,
                fillColor: '#4285f4',
                fillOpacity: 0.15,
                stroke: false,
                interactive: false
            }).addTo(this.map);

            this.hasLocation = true;

            // Show recenter button
            this.showRecenterButton();
        } else {
            // Update existing marker
            this.userMarker.setLatLng(latlng);

            if (this.accuracyCircle) {
                this.accuracyCircle.setLatLng(latlng);
                this.accuracyCircle.setRadius(coords.accuracy);
            }
        }
    }

    /**
     * Recenter map on user location
     */
    recenter() {
        if (this.userMarker) {
            this.map.setView(this.userMarker.getLatLng(), 16, {
                animate: true,
                duration: 0.5
            });
        }
    }

    /**
     * Show recenter button in UI
     */
    showRecenterButton() {
        const recenterBtn = document.getElementById('recenter-btn');
        if (recenterBtn) {
            recenterBtn.classList.remove('hidden');

            // Add click handler if not already added
            if (!recenterBtn.hasAttribute('data-listener')) {
                recenterBtn.addEventListener('click', () => this.recenter());
                recenterBtn.setAttribute('data-listener', 'true');
            }
        }
    }

    /**
     * Clean up resources
     */
    destroy() {
        this.stopWatching();

        if (this.userMarker) {
            this.map.removeLayer(this.userMarker);
            this.userMarker = null;
        }

        if (this.accuracyCircle) {
            this.map.removeLayer(this.accuracyCircle);
            this.accuracyCircle = null;
        }
    }
}
