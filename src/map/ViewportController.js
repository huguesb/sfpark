/**
 * ViewportController - Handles pan/zoom gestures and coordinate transforms
 *
 * Replaces Leaflet's map viewport management with a minimal implementation.
 * Uses Web Mercator projection (EPSG:3857) for tile compatibility.
 */

import { QUANT_ORIGIN_X, QUANT_ORIGIN_Y, QUANT_SCALE } from '../dataLoader.js';

// SF Bay Area bounds (expanded ~10% on each side for comfortable panning)
// Used to constrain viewport so users can't pan too far from SF
export const SF_BOUNDS = {
    south: 37.686,
    north: 37.854,
    west: -122.548,
    east: -122.332
};

const DEFAULT_CENTER = { lat: 37.7749, lng: -122.4194 };
const DEFAULT_ZOOM = 13;
const MIN_ZOOM = 11;
const MAX_ZOOM = 18;

// Web Mercator tile size at zoom 0 (standard for web maps)
export const TILE_SIZE = 256;

export class ViewportController {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this.zoom = options.zoom || DEFAULT_ZOOM;
        this.minZoom = options.minZoom || MIN_ZOOM;
        this.maxZoom = options.maxZoom || MAX_ZOOM;
        this.bounds = options.bounds || SF_BOUNDS;

        // Viewport dimensions (updated on resize)
        this.width = canvas.width;
        this.height = canvas.height;

        // Store top-left in world coordinates - simpler math than center
        const initialCenter = options.center || { ...DEFAULT_CENTER };
        const centerWorld = this._latLngToWorld(initialCenter.lat, initialCenter.lng);
        const scale = Math.pow(2, this.zoom);
        this._topLeftWorld = {
            x: centerWorld.x - (this.width / 2) / scale,
            y: centerWorld.y - (this.height / 2) / scale
        };

        // Convert bounds to world coords once
        this._boundsWorld = {
            minX: this._latLngToWorld(this.bounds.north, this.bounds.west).x,
            maxX: this._latLngToWorld(this.bounds.south, this.bounds.east).x,
            minY: this._latLngToWorld(this.bounds.north, this.bounds.west).y,
            maxY: this._latLngToWorld(this.bounds.south, this.bounds.east).y
        };

        // Gesture state
        this._dragging = false;
        this._dragStart = null;
        this._lastCenter = null;
        this._pinchStartDist = null;
        this._pinchStartZoom = null;
        this._touches = new Map();
        this._tapStart = null; // Track potential tap: { x, y, time }

        // Momentum state
        this._velocity = { x: 0, y: 0 };
        this._lastMoveTime = 0;
        this._momentumFrame = null;

        // Change listeners
        this._listeners = [];

        // Tap callback (for mobile click handling)
        this._tapCallback = null;

        // Bind methods
        this._onMouseDown = this._onMouseDown.bind(this);
        this._onMouseMove = this._onMouseMove.bind(this);
        this._onMouseUp = this._onMouseUp.bind(this);
        this._onWheel = this._onWheel.bind(this);
        this._onTouchStart = this._onTouchStart.bind(this);
        this._onTouchMove = this._onTouchMove.bind(this);
        this._onTouchEnd = this._onTouchEnd.bind(this);

        this._setupEventListeners();
    }

    // =========================================================================
    // Center accessor (for external API - computed from top-left)
    // =========================================================================

    get center() {
        const scale = this._getScale();
        const centerWorldX = this._topLeftWorld.x + (this.width / 2) / scale;
        const centerWorldY = this._topLeftWorld.y + (this.height / 2) / scale;
        return this._worldToLatLng(centerWorldX, centerWorldY);
    }

    // =========================================================================
    // Coordinate Transforms (Web Mercator)
    // =========================================================================

    /**
     * Convert lat/lng to pixel coordinates relative to canvas
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     * @returns {{x: number, y: number}} Pixel coordinates
     */
    latLngToPixel(lat, lng) {
        const scale = this._getScale();
        const pointWorld = this._latLngToWorld(lat, lng);
        return {
            x: (pointWorld.x - this._topLeftWorld.x) * scale,
            y: (pointWorld.y - this._topLeftWorld.y) * scale
        };
    }

    /**
     * Convert pixel coordinates to lat/lng
     * @param {number} x Pixel x
     * @param {number} y Pixel y
     * @returns {{lat: number, lng: number}} Geographic coordinates
     */
    pixelToLatLng(x, y) {
        const scale = this._getScale();
        const worldX = this._topLeftWorld.x + x / scale;
        const worldY = this._topLeftWorld.y + y / scale;
        return this._worldToLatLng(worldX, worldY);
    }

    /**
     * Convert lat/lng to world coordinates (Web Mercator, 0-256 at zoom 0)
     * Use this at external API boundaries to convert incoming lat/lng.
     *
     * Formula must match Go backend (process.go latLngToWorld):
     *   x = (lng + 180) / 360 * 256
     *   y = (1 - log(tan(latRad) + sec(latRad)) / π) / 2 * 256
     *
     * These are mathematically equivalent via identity:
     *   (1 + sin) / (1 - sin) = (tan + sec)²
     *
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     * @returns {{x: number, y: number}} World coordinates
     */
    latLngToWorld(lat, lng) {
        const x = (lng + 180) / 360 * TILE_SIZE;
        const sinLat = Math.sin(lat * Math.PI / 180);
        const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * TILE_SIZE;
        return { x, y };
    }

    // Alias for internal use (keeping existing calls working)
    _latLngToWorld(lat, lng) {
        return this.latLngToWorld(lat, lng);
    }

    /**
     * Convert world coordinates to lat/lng
     * Use this at external API boundaries when returning geographic coordinates.
     * @param {number} x World X coordinate
     * @param {number} y World Y coordinate
     * @returns {{lat: number, lng: number}} Geographic coordinates
     */
    worldToLatLng(x, y) {
        const lng = x / TILE_SIZE * 360 - 180;
        const n = Math.PI - 2 * Math.PI * y / TILE_SIZE;
        const lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
        return { lat, lng };
    }

    // Alias for internal use
    _worldToLatLng(x, y) {
        return this.worldToLatLng(x, y);
    }

    /**
     * Get the scale factor for current zoom level
     * @private
     */
    _getScale() {
        return Math.pow(2, this.zoom);
    }

    // =========================================================================
    // Viewport Queries
    // =========================================================================

    /**
     * Get visible bounds as lat/lng
     * @returns {{north: number, south: number, east: number, west: number}}
     */
    getBounds() {
        const topLeft = this.pixelToLatLng(0, 0);
        const bottomRight = this.pixelToLatLng(this.width, this.height);

        return {
            north: topLeft.lat,
            south: bottomRight.lat,
            west: topLeft.lng,
            east: bottomRight.lng
        };
    }

    /**
     * Get visible bounds in world coordinates (for R-tree queries)
     * @returns {{minX: number, maxX: number, minY: number, maxY: number}}
     */
    getBoundsWorld() {
        const scale = this._getScale();
        return {
            minX: this._topLeftWorld.x,
            maxX: this._topLeftWorld.x + this.width / scale,
            minY: this._topLeftWorld.y,
            maxY: this._topLeftWorld.y + this.height / scale
        };
    }

    /**
     * Convert world coordinates to screen pixel
     * @param {number} worldX
     * @param {number} worldY
     * @returns {{x: number, y: number}}
     */
    worldToPixel(worldX, worldY) {
        const scale = this._getScale();
        return {
            x: (worldX - this._topLeftWorld.x) * scale,
            y: (worldY - this._topLeftWorld.y) * scale
        };
    }

    /**
     * Get pre-computed transform constants for quantized coordinates.
     * Call once per frame, then use for all quantized coord transforms.
     *
     * Usage:
     *   const qt = viewport.getQuantizedTransform();
     *   const px = qt.offsetX + qx * qt.scale;
     *   const py = qt.offsetY + qy * qt.scale;
     *
     * @returns {{offsetX: number, offsetY: number, scale: number}}
     */
    getQuantizedTransform() {
        const zoomScale = this._getScale();
        return {
            offsetX: (QUANT_ORIGIN_X - this._topLeftWorld.x) * zoomScale,
            offsetY: (QUANT_ORIGIN_Y - this._topLeftWorld.y) * zoomScale,
            scale: zoomScale / QUANT_SCALE
        };
    }

    /**
     * Convert pixel coordinates to quantized coordinates
     * Use this for hit testing against quantized geometry
     *
     * @param {number} px Pixel x coordinate
     * @param {number} py Pixel y coordinate
     * @returns {{qx: number, qy: number}} Quantized coordinates
     */
    pixelToQuantized(px, py) {
        const scale = this._getScale();
        const worldX = this._topLeftWorld.x + px / scale;
        const worldY = this._topLeftWorld.y + py / scale;
        return {
            qx: (worldX - QUANT_ORIGIN_X) * QUANT_SCALE,
            qy: (worldY - QUANT_ORIGIN_Y) * QUANT_SCALE
        };
    }

    /**
     * Get visible bounds in quantized coordinates (for R-tree queries).
     * Quantized coords = (worldCoord - origin) * scale
     *
     * @returns {{minX: number, maxX: number, minY: number, maxY: number}}
     */
    getBoundsQuantized() {
        const worldBounds = this.getBoundsWorld();
        return {
            minX: (worldBounds.minX - QUANT_ORIGIN_X) * QUANT_SCALE,
            maxX: (worldBounds.maxX - QUANT_ORIGIN_X) * QUANT_SCALE,
            minY: (worldBounds.minY - QUANT_ORIGIN_Y) * QUANT_SCALE,
            maxY: (worldBounds.maxY - QUANT_ORIGIN_Y) * QUANT_SCALE
        };
    }

    /**
     * Convert a lat/lng point to quantized coordinates.
     * Useful for hit-testing: convert click point to quantized space for R-tree query.
     *
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     * @returns {{qx: number, qy: number}}
     */
    latLngToQuantized(lat, lng) {
        const world = this._latLngToWorld(lat, lng);
        return {
            qx: (world.x - QUANT_ORIGIN_X) * QUANT_SCALE,
            qy: (world.y - QUANT_ORIGIN_Y) * QUANT_SCALE
        };
    }

    /**
     * Get tile coordinates for visible area
     * @returns {{minX: number, maxX: number, minY: number, maxY: number, z: number}}
     */
    getVisibleTiles() {
        const z = Math.floor(this.zoom);
        const numTiles = Math.pow(2, z);

        const topLeft = this.pixelToLatLng(0, 0);
        const bottomRight = this.pixelToLatLng(this.width, this.height);

        const minTile = this._latLngToTile(topLeft.lat, topLeft.lng, z);
        const maxTile = this._latLngToTile(bottomRight.lat, bottomRight.lng, z);

        return {
            minX: Math.max(0, Math.floor(minTile.x) - 1),
            maxX: Math.min(numTiles - 1, Math.ceil(maxTile.x) + 1),
            minY: Math.max(0, Math.floor(minTile.y) - 1),
            maxY: Math.min(numTiles - 1, Math.ceil(maxTile.y) + 1),
            z
        };
    }

    /**
     * Convert lat/lng to tile coordinates
     * @private
     */
    _latLngToTile(lat, lng, z) {
        const n = Math.pow(2, z);
        const x = ((lng + 180) / 360) * n;
        const latRad = lat * Math.PI / 180;
        const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;
        return { x, y };
    }

    /**
     * Get tile pixel offset for smooth rendering
     * @param {number} tileX Tile X coordinate
     * @param {number} tileY Tile Y coordinate
     * @param {number} z Zoom level
     * @returns {{x: number, y: number}} Pixel position on canvas
     */
    getTilePixelPosition(tileX, tileY, z) {
        const n = Math.pow(2, z);
        const tileLng = tileX / n * 360 - 180;
        const tileLatRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * tileY / n)));
        const tileLat = tileLatRad * 180 / Math.PI;

        return this.latLngToPixel(tileLat, tileLng);
    }

    // =========================================================================
    // Viewport Manipulation
    // =========================================================================

    /**
     * Set the center of the viewport
     * @param {number} lat Latitude
     * @param {number} lng Longitude
     */
    setCenter(lat, lng) {
        const scale = this._getScale();
        const centerWorld = this._latLngToWorld(lat, lng);
        const topLeftX = centerWorld.x - (this.width / 2) / scale;
        const topLeftY = centerWorld.y - (this.height / 2) / scale;
        this._setTopLeftWorld(topLeftX, topLeftY);
    }

    /**
     * Set top-left using world coordinates (internal, with optional bounds clamping)
     * @private
     * @param {number} x
     * @param {number} y
     * @param {boolean} clamp - Whether to clamp to bounds (default true)
     */
    _setTopLeftWorld(x, y, clamp = true) {
        if (!clamp) {
            this._topLeftWorld = { x, y };
            this._notifyChange();
            return;
        }

        const scale = this._getScale();
        const viewW = this.width / scale;
        const viewH = this.height / scale;

        // Clamp so viewport stays within bounds
        const minX = this._boundsWorld.minX;
        const maxX = this._boundsWorld.maxX - viewW;
        const minY = this._boundsWorld.minY;
        const maxY = this._boundsWorld.maxY - viewH;

        let clampedX, clampedY;
        if (minX > maxX) {
            // Viewport wider than bounds - center horizontally
            clampedX = (this._boundsWorld.minX + this._boundsWorld.maxX - viewW) / 2;
        } else {
            clampedX = Math.max(minX, Math.min(maxX, x));
        }
        if (minY > maxY) {
            // Viewport taller than bounds - center vertically
            clampedY = (this._boundsWorld.minY + this._boundsWorld.maxY - viewH) / 2;
        } else {
            clampedY = Math.max(minY, Math.min(maxY, y));
        }

        this._topLeftWorld = { x: clampedX, y: clampedY };
        this._notifyChange();
    }

    /**
     * Calculate minimum zoom to fit bounds in viewport
     */
    _getEffectiveMinZoom() {
        const boundsWidth = this._boundsWorld.maxX - this._boundsWorld.minX;
        const boundsHeight = this._boundsWorld.maxY - this._boundsWorld.minY;

        // Zoom where bounds exactly fit viewport
        const zoomX = Math.log2(this.width / boundsWidth);
        const zoomY = Math.log2(this.height / boundsHeight);
        const fitZoom = Math.min(zoomX, zoomY);

        return Math.max(this.minZoom, fitZoom);
    }

    /**
     * Set the zoom level
     * @param {number} zoom Zoom level
     * @param {number} [pivotX] Pivot point X (for zoom toward point)
     * @param {number} [pivotY] Pivot point Y (for zoom toward point)
     */
    setZoom(zoom, pivotX, pivotY) {
        if (pivotX !== undefined && pivotY !== undefined) {
            // Convert screen pivot to world, then use setZoomToWorld
            const scale = Math.pow(2, this.zoom);
            const worldX = this._topLeftWorld.x + pivotX / scale;
            const worldY = this._topLeftWorld.y + pivotY / scale;
            this.setZoomToWorld(zoom, worldX, worldY, pivotX, pivotY);
        } else {
            // Zoom while preserving the current center
            const effectiveMinZoom = this._getEffectiveMinZoom();
            const newZoom = Math.max(effectiveMinZoom, Math.min(this.maxZoom, zoom));
            if (newZoom === this.zoom) return;

            // Calculate current center in world coords
            const oldScale = Math.pow(2, this.zoom);
            const centerWorldX = this._topLeftWorld.x + (this.width / 2) / oldScale;
            const centerWorldY = this._topLeftWorld.y + (this.height / 2) / oldScale;

            // Update zoom and recalculate topLeft to preserve center
            this.zoom = newZoom;
            const newScale = Math.pow(2, newZoom);
            const newTopLeftX = centerWorldX - (this.width / 2) / newScale;
            const newTopLeftY = centerWorldY - (this.height / 2) / newScale;
            this._setTopLeftWorld(newTopLeftX, newTopLeftY);
        }
    }

    /**
     * Set zoom level, keeping a world coordinate fixed at a screen position
     * @param {number} zoom Zoom level
     * @param {number} worldX World X coordinate to keep fixed
     * @param {number} worldY World Y coordinate to keep fixed
     * @param {number} screenX Screen X position where world point should stay
     * @param {number} screenY Screen Y position where world point should stay
     */
    setZoomToWorld(zoom, worldX, worldY, screenX, screenY) {
        const effectiveMinZoom = this._getEffectiveMinZoom();
        const newZoom = Math.max(effectiveMinZoom, Math.min(this.maxZoom, zoom));
        if (newZoom === this.zoom) return;

        const newScale = Math.pow(2, newZoom);

        // We want: screenX = (worldX - newTopLeft.x) * newScale
        // So: newTopLeft.x = worldX - screenX / newScale
        const newTopLeftX = worldX - screenX / newScale;
        const newTopLeftY = worldY - screenY / newScale;

        this.zoom = newZoom;
        // Don't clamp during zoom - allows smooth zoom-out at boundaries
        // Position will be clamped on next pan operation
        this._setTopLeftWorld(newTopLeftX, newTopLeftY, false);
    }

    /**
     * Pan the viewport by pixel delta
     * @param {number} dx Pixel delta X
     * @param {number} dy Pixel delta Y
     */
    panBy(dx, dy) {
        const scale = this._getScale();
        this._setTopLeftWorld(
            this._topLeftWorld.x - dx / scale,
            this._topLeftWorld.y - dy / scale
        );
    }

    /**
     * Update canvas dimensions
     * @param {number} width New width
     * @param {number} height New height
     */
    resize(width, height) {
        // Calculate current center before changing dimensions
        const scale = this._getScale();
        const centerWorldX = this._topLeftWorld.x + (this.width / 2) / scale;
        const centerWorldY = this._topLeftWorld.y + (this.height / 2) / scale;

        // Update dimensions
        this.width = width;
        this.height = height;

        // Re-validate zoom for new viewport size
        const effectiveMinZoom = this._getEffectiveMinZoom();
        if (this.zoom < effectiveMinZoom) {
            this.zoom = effectiveMinZoom;
        }

        // Recalculate top-left to preserve center
        const newScale = this._getScale();
        const newTopLeftX = centerWorldX - (this.width / 2) / newScale;
        const newTopLeftY = centerWorldY - (this.height / 2) / newScale;
        this._setTopLeftWorld(newTopLeftX, newTopLeftY);
    }

    // =========================================================================
    // Event Handling
    // =========================================================================

    _setupEventListeners() {
        // Mouse events
        this.canvas.addEventListener('mousedown', this._onMouseDown);
        this.canvas.addEventListener('wheel', this._onWheel, { passive: false });

        // Touch events
        this.canvas.addEventListener('touchstart', this._onTouchStart, { passive: false });
        this.canvas.addEventListener('touchmove', this._onTouchMove, { passive: false });
        this.canvas.addEventListener('touchend', this._onTouchEnd);
        this.canvas.addEventListener('touchcancel', this._onTouchEnd);

        // Mouse move/up on window to catch drags outside canvas
        window.addEventListener('mousemove', this._onMouseMove);
        window.addEventListener('mouseup', this._onMouseUp);
    }

    _onMouseDown(e) {
        if (e.button !== 0) return; // Left click only

        this._stopMomentum();
        this._dragging = true;
        this._dragStart = { x: e.clientX, y: e.clientY };
        this._lastCenter = { ...this.center };
        this._lastMoveTime = performance.now();
        this._velocity = { x: 0, y: 0 };

        this.canvas.style.cursor = 'grabbing';
        e.preventDefault();
    }

    _onMouseMove(e) {
        if (!this._dragging) return;

        // Convert screen-space delta to canvas-space delta
        // This accounts for any CSS transform (scale) on the canvas
        const rect = this.canvas.getBoundingClientRect();
        const scaleX = this.width / rect.width;
        const scaleY = this.height / rect.height;
        const dx = (e.clientX - this._dragStart.x) * scaleX;
        const dy = (e.clientY - this._dragStart.y) * scaleY;

        // Calculate velocity for momentum
        const now = performance.now();
        const dt = now - this._lastMoveTime;
        if (dt > 0) {
            this._velocity = {
                x: dx / dt * 16, // Normalize to ~60fps
                y: dy / dt * 16
            };
        }
        this._lastMoveTime = now;
        this._dragStart = { x: e.clientX, y: e.clientY };

        this.panBy(dx, dy);
    }

    _onMouseUp(e) {
        if (!this._dragging) return;

        this._dragging = false;
        this.canvas.style.cursor = 'grab';
        this._velocity = { x: 0, y: 0 };
    }

    _onWheel(e) {
        e.preventDefault();

        const rect = this.canvas.getBoundingClientRect();
        // Convert visual coordinates to original canvas coordinates
        // This accounts for any CSS transform (scale) on the canvas
        const x = (e.clientX - rect.left) * (this.width / rect.width);
        const y = (e.clientY - rect.top) * (this.height / rect.height);

        // Zoom by scroll amount
        const delta = -e.deltaY * 0.002;

        // If there's a wheel callback (for CSS transform compensation), use it
        if (this._onWheelCallback) {
            this._onWheelCallback(this.zoom + delta, x, y);
        } else {
            this.setZoom(this.zoom + delta, x, y);
        }
    }

    /**
     * Set callback for wheel events (allows parent to compensate for CSS transforms)
     * @param {Function} callback (newZoom, x, y) => void
     */
    setWheelCallback(callback) {
        this._onWheelCallback = callback;
    }

    setTapCallback(callback) {
        this._tapCallback = callback;
    }

    _onTouchStart(e) {
        e.preventDefault();

        // Track potential tap (single touch only)
        if (e.touches.length === 1) {
            const touch = e.touches[0];
            this._tapStart = {
                x: touch.clientX,
                y: touch.clientY,
                time: performance.now()
            };
        } else {
            this._tapStart = null;
        }
        this._stopMomentum();

        for (const touch of e.changedTouches) {
            this._touches.set(touch.identifier, {
                x: touch.clientX,
                y: touch.clientY
            });
        }

        if (this._touches.size === 1) {
            // Single touch - start drag
            const touch = e.touches[0];
            this._dragStart = { x: touch.clientX, y: touch.clientY };
            this._lastMoveTime = performance.now();
            this._velocity = { x: 0, y: 0 };
        } else if (this._touches.size === 2) {
            // Two touches - start pinch
            const [t1, t2] = Array.from(this._touches.values());
            this._pinchStartDist = Math.hypot(t2.x - t1.x, t2.y - t1.y);
            this._pinchStartZoom = this.zoom;
        }
    }

    _onTouchMove(e) {
        e.preventDefault();

        // Cancel tap if moved too far
        if (this._tapStart && e.touches.length === 1) {
            const touch = e.touches[0];
            const dx = touch.clientX - this._tapStart.x;
            const dy = touch.clientY - this._tapStart.y;
            if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
                this._tapStart = null;
            }
        }

        // Update touch positions
        for (const touch of e.changedTouches) {
            if (this._touches.has(touch.identifier)) {
                this._touches.set(touch.identifier, {
                    x: touch.clientX,
                    y: touch.clientY
                });
            }
        }

        if (this._touches.size === 1 && e.touches.length === 1) {
            // Single touch - pan
            // Convert screen-space delta to canvas-space delta
            const rect = this.canvas.getBoundingClientRect();
            const scaleX = this.width / rect.width;
            const scaleY = this.height / rect.height;
            const touch = e.touches[0];
            const dx = (touch.clientX - this._dragStart.x) * scaleX;
            const dy = (touch.clientY - this._dragStart.y) * scaleY;

            // Calculate velocity
            const now = performance.now();
            const dt = now - this._lastMoveTime;
            if (dt > 0) {
                this._velocity = {
                    x: dx / dt * 16,
                    y: dy / dt * 16
                };
            }
            this._lastMoveTime = now;
            this._dragStart = { x: touch.clientX, y: touch.clientY };

            this.panBy(dx, dy);
        } else if (this._touches.size === 2 && e.touches.length === 2) {
            // Two touches - pinch zoom
            const [t1, t2] = Array.from(this._touches.values());
            const dist = Math.hypot(t2.x - t1.x, t2.y - t1.y);

            if (this._pinchStartDist) {
                const scale = dist / this._pinchStartDist;
                const newZoom = this._pinchStartZoom + Math.log2(scale);

                // Zoom toward center of pinch
                // Convert visual coordinates to original canvas coordinates
                const rect = this.canvas.getBoundingClientRect();
                const centerX = ((t1.x + t2.x) / 2 - rect.left) * (this.width / rect.width);
                const centerY = ((t1.y + t2.y) / 2 - rect.top) * (this.height / rect.height);

                this.setZoom(newZoom, centerX, centerY);
            }
        }
    }

    _onTouchEnd(e) {
        // Check for tap before clearing touch state
        if (this._tapStart && e.changedTouches.length === 1 && this._touches.size === 1) {
            const elapsed = performance.now() - this._tapStart.time;
            if (elapsed < 300) { // Quick tap (< 300ms)
                const touch = e.changedTouches[0];
                if (this._tapCallback) {
                    this._tapCallback(touch.clientX, touch.clientY);
                }
            }
        }
        this._tapStart = null;

        for (const touch of e.changedTouches) {
            this._touches.delete(touch.identifier);
        }

        if (this._touches.size === 0) {
            // All touches ended
            this._velocity = { x: 0, y: 0 };
            this._pinchStartDist = null;
            this._pinchStartZoom = null;
        } else if (this._touches.size === 1) {
            // Went from 2 touches to 1 - reset drag start
            const touch = Array.from(this._touches.values())[0];
            this._dragStart = { x: touch.x, y: touch.y };
            this._pinchStartDist = null;
        }
    }

    // =========================================================================
    // Momentum Scrolling
    // =========================================================================

    _startMomentum() {
        const friction = 0.95;

        const animate = () => {
            this._velocity.x *= friction;
            this._velocity.y *= friction;

            if (Math.abs(this._velocity.x) < 0.1 && Math.abs(this._velocity.y) < 0.1) {
                this._momentumFrame = null;
                return;
            }

            this.panBy(this._velocity.x, this._velocity.y);
            this._momentumFrame = requestAnimationFrame(animate);
        };

        this._momentumFrame = requestAnimationFrame(animate);
    }

    _stopMomentum() {
        if (this._momentumFrame) {
            cancelAnimationFrame(this._momentumFrame);
            this._momentumFrame = null;
        }
        this._velocity = { x: 0, y: 0 };
    }

    // =========================================================================
    // Change Listeners
    // =========================================================================

    /**
     * Register a listener for viewport changes
     * @param {Function} callback Called on pan/zoom
     * @returns {Function} Unsubscribe function
     */
    onChange(callback) {
        this._listeners.push(callback);
        return () => {
            const idx = this._listeners.indexOf(callback);
            if (idx >= 0) this._listeners.splice(idx, 1);
        };
    }

    _notifyChange() {
        for (const listener of this._listeners) {
            listener(this);
        }
    }

    // =========================================================================
    // Cleanup
    // =========================================================================

    destroy() {
        this._stopMomentum();

        this.canvas.removeEventListener('mousedown', this._onMouseDown);
        this.canvas.removeEventListener('wheel', this._onWheel);
        this.canvas.removeEventListener('touchstart', this._onTouchStart);
        this.canvas.removeEventListener('touchmove', this._onTouchMove);
        this.canvas.removeEventListener('touchend', this._onTouchEnd);
        this.canvas.removeEventListener('touchcancel', this._onTouchEnd);

        window.removeEventListener('mousemove', this._onMouseMove);
        window.removeEventListener('mouseup', this._onMouseUp);

        this._listeners = [];
    }
}
