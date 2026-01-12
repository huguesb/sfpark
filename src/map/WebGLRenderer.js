/**
 * WebGLRenderer - GPU-accelerated rendering backend for SFParkMap
 *
 * Replaces Canvas 2D rendering with WebGL for potential performance gains.
 * Uses the same coordinate system (quantized int32) as the Canvas backend.
 *
 * Key features:
 * - Single transform matrix uniform for viewport
 * - Instanced line rendering with quad expansion for width
 * - Polygon triangulation for fills
 * - Batched draw calls grouped by color
 */

import { QUANT_ORIGIN_X, QUANT_ORIGIN_Y, QUANT_SCALE } from '../dataLoader.js';

// Vertex shader for lines (instanced quads)
const LINE_VS = `#version 300 es
precision highp float;

// Per-vertex (quad corners): 0,0 0,1 1,0 1,1
layout(location = 0) in vec2 a_corner;

// Per-instance (line segment endpoints + color)
layout(location = 1) in vec2 a_start;
layout(location = 2) in vec2 a_end;
layout(location = 3) in vec4 a_color;

uniform mat3 u_transform;
uniform float u_lineWidth;
uniform vec2 u_resolution;

out vec4 v_color;

void main() {
    vec2 start = a_start;
    vec2 end = a_end;

    // Direction and perpendicular
    vec2 dir = end - start;
    float len = length(dir);
    if (len < 0.001) {
        dir = vec2(1.0, 0.0);
    } else {
        dir = dir / len;
    }
    vec2 perp = vec2(-dir.y, dir.x);

    // Expand corner to quad position
    // a_corner.x: 0=start, 1=end
    // a_corner.y: 0=left, 1=right (perpendicular)
    vec2 pos = mix(start, end, a_corner.x);

    // Apply transform to get screen position
    vec3 screenPos = u_transform * vec3(pos, 1.0);

    // Calculate perpendicular offset in screen space
    vec3 perpScreen = u_transform * vec3(perp, 0.0);
    vec2 perpDir = normalize(perpScreen.xy);

    // Offset by half line width in screen pixels
    float offset = (a_corner.y - 0.5) * u_lineWidth;
    screenPos.xy += perpDir * offset;

    // Convert to clip space
    gl_Position = vec4(
        (screenPos.x / u_resolution.x) * 2.0 - 1.0,
        1.0 - (screenPos.y / u_resolution.y) * 2.0,
        0.0, 1.0
    );

    v_color = a_color;
}
`;

// Fragment shader for lines
const LINE_FS = `#version 300 es
precision highp float;

in vec4 v_color;
out vec4 fragColor;

void main() {
    fragColor = v_color;
}
`;

// Vertex shader for polygons (triangulated)
const POLY_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_position;
layout(location = 1) in vec4 a_color;

uniform mat3 u_transform;
uniform vec2 u_resolution;

out vec4 v_color;

void main() {
    vec3 screenPos = u_transform * vec3(a_position, 1.0);

    gl_Position = vec4(
        (screenPos.x / u_resolution.x) * 2.0 - 1.0,
        1.0 - (screenPos.y / u_resolution.y) * 2.0,
        0.0, 1.0
    );

    v_color = a_color;
}
`;

// Fragment shader for polygons
const POLY_FS = `#version 300 es
precision highp float;

in vec4 v_color;
out vec4 fragColor;

void main() {
    fragColor = v_color;
}
`;

// Vertex shader for points (instanced circles)
const POINT_VS = `#version 300 es
precision highp float;

// Per-vertex (unit circle)
layout(location = 0) in vec2 a_vertex;

// Per-instance
layout(location = 1) in vec2 a_center;
layout(location = 2) in vec4 a_color;

uniform mat3 u_transform;
uniform float u_radius;
uniform vec2 u_resolution;

out vec4 v_color;
out vec2 v_uv;

void main() {
    // Transform center to screen space
    vec3 screenCenter = u_transform * vec3(a_center, 1.0);

    // Add vertex offset in screen space
    vec2 screenPos = screenCenter.xy + a_vertex * u_radius;

    gl_Position = vec4(
        (screenPos.x / u_resolution.x) * 2.0 - 1.0,
        1.0 - (screenPos.y / u_resolution.y) * 2.0,
        0.0, 1.0
    );

    v_color = a_color;
    v_uv = a_vertex;
}
`;

// Fragment shader for points (circle with antialiasing)
const POINT_FS = `#version 300 es
precision highp float;

in vec4 v_color;
in vec2 v_uv;
out vec4 fragColor;

void main() {
    float dist = length(v_uv);
    float alpha = 1.0 - smoothstep(0.8, 1.0, dist);
    if (alpha < 0.01) discard;
    fragColor = vec4(v_color.rgb, v_color.a * alpha);
}
`;

/**
 * Parse hex color to RGBA floats
 */
function parseColor(hex, alpha = 1.0) {
    if (!hex || hex === 'transparent') return [0, 0, 0, 0];

    // Handle #RGB or #RRGGBB
    if (hex[0] === '#') hex = hex.slice(1);
    if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }

    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;

    return [r, g, b, alpha];
}

/**
 * Compute signed area of polygon (positive = CCW, negative = CW)
 * Uses coordinate differences to avoid precision issues with large quantized values
 */
function signedArea(coords) {
    const n = coords.length / 2;
    if (n < 3) return 0;

    // Use first point as origin to reduce coordinate magnitudes
    const ox = coords[0], oy = coords[1];
    let area = 0;

    for (let i = 1; i < n - 1; i++) {
        // Triangle: origin, point i, point i+1
        const ax = coords[i * 2] - ox;
        const ay = coords[i * 2 + 1] - oy;
        const bx = coords[(i + 1) * 2] - ox;
        const by = coords[(i + 1) * 2 + 1] - oy;
        area += ax * by - bx * ay;
    }

    return area / 2;
}

/**
 * Check if polygon is convex
 * All cross products of consecutive edges should have the same sign
 */
function isConvex(coords) {
    const n = coords.length / 2;
    if (n < 3) return false;

    let sign = 0;
    for (let i = 0; i < n; i++) {
        const i1 = (i + 1) % n;
        const i2 = (i + 2) % n;

        const ax = coords[i * 2], ay = coords[i * 2 + 1];
        const bx = coords[i1 * 2], by = coords[i1 * 2 + 1];
        const cx = coords[i2 * 2], cy = coords[i2 * 2 + 1];

        const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);

        if (sign === 0) {
            sign = cross > 0 ? 1 : cross < 0 ? -1 : 0;
        } else if ((cross > 0 && sign < 0) || (cross < 0 && sign > 0)) {
            return false;
        }
    }

    return true;
}

/**
 * Simple fan triangulation for convex polygons
 * Uses first vertex as fan center
 */
function triangulateFan(n) {
    const indices = [];
    for (let i = 1; i < n - 1; i++) {
        indices.push(0, i, i + 1);
    }
    return indices;
}

/**
 * Polygon triangulation
 * Uses fan triangulation for convex polygons (faster, more reliable)
 * Falls back to ear clipping for concave polygons
 */
function triangulate(coords) {
    const n = coords.length / 2;
    if (n < 3) return [];

    // For convex polygons, use simple fan triangulation
    if (isConvex(coords)) {
        return triangulateFan(n);
    }

    // For concave polygons, use ear clipping
    return triangulateEarClip(coords);
}

/**
 * Ear clipping triangulation for concave polygons
 */
function triangulateEarClip(coords) {
    const n = coords.length / 2;
    if (n < 3) return [];

    // Detect winding order: positive area = CCW, negative = CW
    const area = signedArea(coords);
    const ccw = area > 0;

    // Create index array
    const indices = [];
    const remaining = [];
    for (let i = 0; i < n; i++) remaining.push(i);

    // Ear clipping
    let safety = n * 2;
    while (remaining.length > 3 && safety-- > 0) {
        let earFound = false;
        for (let i = 0; i < remaining.length; i++) {
            const prev = remaining[(i - 1 + remaining.length) % remaining.length];
            const curr = remaining[i];
            const next = remaining[(i + 1) % remaining.length];

            // Check if this is an ear (convex and no points inside)
            if (isEar(coords, remaining, prev, curr, next, ccw)) {
                indices.push(prev, curr, next);
                remaining.splice(i, 1);
                earFound = true;
                break;
            }
        }
        if (!earFound) {
            // Fallback: if ear clipping fails, try fan triangulation as last resort
            // This may produce incorrect results for concave polygons, but at least
            // something will be drawn
            console.warn('Ear clipping failed, falling back to fan triangulation');
            return triangulateFan(n);
        }
    }

    // Add remaining triangle
    if (remaining.length === 3) {
        indices.push(remaining[0], remaining[1], remaining[2]);
    }

    return indices;
}

function isEar(coords, remaining, prev, curr, next, ccw) {
    const ax = coords[prev * 2], ay = coords[prev * 2 + 1];
    const bx = coords[curr * 2], by = coords[curr * 2 + 1];
    const cx = coords[next * 2], cy = coords[next * 2 + 1];

    // Check if convex - sign depends on winding order
    // CCW: cross > 0 is convex, CW: cross < 0 is convex
    const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (ccw ? (cross <= 0) : (cross >= 0)) return false;

    // Check no other point inside triangle
    for (const idx of remaining) {
        if (idx === prev || idx === curr || idx === next) continue;
        const px = coords[idx * 2], py = coords[idx * 2 + 1];
        if (pointInTriangle(px, py, ax, ay, bx, by, cx, cy)) {
            return false;
        }
    }

    return true;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
    // Use sign of cross products to determine if point is inside
    // More robust than barycentric for large coordinates
    const sign = (x1, y1, x2, y2, x3, y3) =>
        (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);

    const d1 = sign(px, py, ax, ay, bx, by);
    const d2 = sign(px, py, bx, by, cx, cy);
    const d3 = sign(px, py, cx, cy, ax, ay);

    const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);

    return !(hasNeg && hasPos);
}

/**
 * Compile a WebGL shader
 */
function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error('Shader compile error:', gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
    }

    return shader;
}

/**
 * Create a WebGL program from vertex and fragment shaders
 */
function createProgram(gl, vsSource, fsSource) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);

    if (!vs || !fs) return null;

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(program));
        gl.deleteProgram(program);
        return null;
    }

    return program;
}

export class WebGLRenderer {
    constructor(canvas) {
        this.canvas = canvas;

        // Get WebGL2 context
        this.gl = canvas.getContext('webgl2', {
            alpha: false,
            antialias: true,
            premultipliedAlpha: false,
            preserveDrawingBuffer: false
        });

        if (!this.gl) {
            throw new Error('WebGL2 not supported');
        }

        const gl = this.gl;

        // Enable blending
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

        // Create shader programs
        this.lineProgram = createProgram(gl, LINE_VS, LINE_FS);
        this.polyProgram = createProgram(gl, POLY_VS, POLY_FS);
        this.pointProgram = createProgram(gl, POINT_VS, POINT_FS);

        // Get uniform locations
        this.lineUniforms = {
            transform: gl.getUniformLocation(this.lineProgram, 'u_transform'),
            lineWidth: gl.getUniformLocation(this.lineProgram, 'u_lineWidth'),
            resolution: gl.getUniformLocation(this.lineProgram, 'u_resolution')
        };

        this.polyUniforms = {
            transform: gl.getUniformLocation(this.polyProgram, 'u_transform'),
            resolution: gl.getUniformLocation(this.polyProgram, 'u_resolution')
        };

        this.pointUniforms = {
            transform: gl.getUniformLocation(this.pointProgram, 'u_transform'),
            radius: gl.getUniformLocation(this.pointProgram, 'u_radius'),
            resolution: gl.getUniformLocation(this.pointProgram, 'u_resolution')
        };

        // Create static geometry buffers

        // Quad corners for instanced lines (0,0 0,1 1,0 1,1 -> 2 triangles)
        this.quadBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
            0, 0,  0, 1,  1, 0,
            1, 0,  0, 1,  1, 1
        ]), gl.STATIC_DRAW);

        // Unit circle for points (16 segments)
        const circleVerts = [];
        const segments = 16;
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2;
            const a1 = ((i + 1) / segments) * Math.PI * 2;
            circleVerts.push(0, 0);
            circleVerts.push(Math.cos(a0), Math.sin(a0));
            circleVerts.push(Math.cos(a1), Math.sin(a1));
        }
        this.circleBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.circleBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(circleVerts), gl.STATIC_DRAW);
        this.circleVertexCount = segments * 3;

        // Dynamic buffers for instance data
        this.lineInstanceBuffer = gl.createBuffer();
        this.polyVertexBuffer = gl.createBuffer();
        this.polyIndexBuffer = gl.createBuffer();
        this.pointInstanceBuffer = gl.createBuffer();

        // VAOs for each draw type
        this.lineVAO = this._createLineVAO();
        this.polyVAO = this._createPolyVAO();
        this.pointVAO = this._createPointVAO();

        // Cached geometry data
        this._basemapLandTris = null;
        this._basemapParksTris = null;
        this._basemapWaterTris = null;
        this._basemapRoads = null;
    }

    _createLineVAO() {
        const gl = this.gl;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        // Attribute 0: quad corners (per-vertex)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        // Attributes 1-3: instance data (start, end, color)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineInstanceBuffer);

        // a_start (2 floats)
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 32, 0);
        gl.vertexAttribDivisor(1, 1);

        // a_end (2 floats)
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 8);
        gl.vertexAttribDivisor(2, 1);

        // a_color (4 floats)
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, 16);
        gl.vertexAttribDivisor(3, 1);

        gl.bindVertexArray(null);
        return vao;
    }

    _createPolyVAO() {
        const gl = this.gl;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.polyVertexBuffer);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.polyIndexBuffer);

        // a_position (2 floats)
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);

        // a_color (4 floats)
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);

        gl.bindVertexArray(null);
        return vao;
    }

    _createPointVAO() {
        const gl = this.gl;
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        // Attribute 0: circle vertices (per-vertex)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.circleBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        // Attributes 1-2: instance data (center, color)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.pointInstanceBuffer);

        // a_center (2 floats)
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 0);
        gl.vertexAttribDivisor(1, 1);

        // a_color (4 floats)
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 24, 8);
        gl.vertexAttribDivisor(2, 1);

        gl.bindVertexArray(null);
        return vao;
    }

    /**
     * Resize the renderer
     */
    resize(width, height, dpr) {
        this.width = width;
        this.height = height;
        this.dpr = dpr;

        this.canvas.width = width * dpr;
        this.canvas.height = height * dpr;

        this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    /**
     * Build transform matrix from viewport state
     * Converts quantized coords to physical screen pixels (accounting for DPR)
     */
    buildTransformMatrix(viewport) {
        const zoomScale = Math.pow(2, viewport.zoom);
        const dpr = this.dpr;

        // Transform: screenPos = (quantCoord / QUANT_SCALE + QUANT_ORIGIN - topLeft) * zoomScale * dpr
        // The DPR factor is needed because the canvas is sized in physical pixels
        // but viewport calculations are in CSS pixels
        //
        // As matrix:
        // [ scale    0      tx ]   where scale = zoomScale * dpr / QUANT_SCALE
        // [  0     scale    ty ]         tx = (QUANT_ORIGIN_X - topLeft.x) * zoomScale * dpr
        // [  0       0       1 ]         ty = (QUANT_ORIGIN_Y - topLeft.y) * zoomScale * dpr

        const scale = (zoomScale * dpr) / QUANT_SCALE;
        const tx = (QUANT_ORIGIN_X - viewport._topLeftWorld.x) * zoomScale * dpr;
        const ty = (QUANT_ORIGIN_Y - viewport._topLeftWorld.y) * zoomScale * dpr;

        // Column-major for WebGL
        return new Float32Array([
            scale, 0, 0,
            0, scale, 0,
            tx, ty, 1
        ]);
    }

    /**
     * Clear the canvas
     */
    clear(color = [0.96, 0.96, 0.96, 1]) {
        const gl = this.gl;
        gl.clearColor(color[0], color[1], color[2], color[3]);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    /**
     * Draw filled polygons
     * @param {Array} polygons Array of {coords: Int32Array, color: [r,g,b,a]}
     */
    drawPolygons(polygons, transform) {
        if (!polygons || polygons.length === 0) return;

        const gl = this.gl;

        // Build vertex and index buffers
        const vertices = [];
        const indices = [];
        let vertexOffset = 0;

        for (const poly of polygons) {
            const coords = poly.coords;
            const color = poly.color;

            // Triangulate polygon
            const triIndices = triangulate(coords);
            if (triIndices.length === 0) continue;

            // Add vertices
            const numPoints = coords.length / 2;
            for (let i = 0; i < numPoints; i++) {
                vertices.push(
                    coords[i * 2],      // x (quantized)
                    coords[i * 2 + 1],  // y (quantized)
                    color[0], color[1], color[2], color[3]
                );
            }

            // Add indices (offset by vertexOffset)
            for (const idx of triIndices) {
                indices.push(vertexOffset + idx);
            }

            vertexOffset += numPoints;
        }

        if (indices.length === 0) return;

        // Upload data
        gl.bindBuffer(gl.ARRAY_BUFFER, this.polyVertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.polyIndexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.DYNAMIC_DRAW);

        // Draw
        gl.useProgram(this.polyProgram);
        gl.uniformMatrix3fv(this.polyUniforms.transform, false, transform);
        gl.uniform2f(this.polyUniforms.resolution, this.width * this.dpr, this.height * this.dpr);

        gl.bindVertexArray(this.polyVAO);
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
        gl.bindVertexArray(null);
    }

    /**
     * Draw lines (streets, roads)
     * @param {Array} lines Array of {coords: Int32Array, color: [r,g,b,a]}
     * @param {number} lineWidth Line width in pixels
     */
    drawLines(lines, lineWidth, transform) {
        if (!lines || lines.length === 0) return;

        const gl = this.gl;

        // Build instance data: each line segment becomes one instance
        const instances = [];

        for (const line of lines) {
            const coords = line.coords;
            const color = line.color;

            // Create instances for each segment
            const numPoints = coords.length / 2;
            for (let i = 0; i < numPoints - 1; i++) {
                instances.push(
                    coords[i * 2],          // start x
                    coords[i * 2 + 1],      // start y
                    coords[(i + 1) * 2],    // end x
                    coords[(i + 1) * 2 + 1], // end y
                    color[0], color[1], color[2], color[3]
                );
            }
        }

        if (instances.length === 0) return;

        const instanceCount = instances.length / 8;

        // Upload instance data
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineInstanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(instances), gl.DYNAMIC_DRAW);

        // Draw
        gl.useProgram(this.lineProgram);
        gl.uniformMatrix3fv(this.lineUniforms.transform, false, transform);
        gl.uniform1f(this.lineUniforms.lineWidth, lineWidth * this.dpr);
        gl.uniform2f(this.lineUniforms.resolution, this.width * this.dpr, this.height * this.dpr);

        gl.bindVertexArray(this.lineVAO);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, instanceCount);
        gl.bindVertexArray(null);
    }

    /**
     * Draw points (meters, markers)
     * @param {Array} points Array of {x, y, color: [r,g,b,a]}
     * @param {number} radius Radius in pixels
     */
    drawPoints(points, radius, transform) {
        if (!points || points.length === 0) return;

        const gl = this.gl;

        // Build instance data
        const instances = [];
        for (const pt of points) {
            instances.push(
                pt.x, pt.y,
                pt.color[0], pt.color[1], pt.color[2], pt.color[3]
            );
        }

        // Upload instance data
        gl.bindBuffer(gl.ARRAY_BUFFER, this.pointInstanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(instances), gl.DYNAMIC_DRAW);

        // Draw
        gl.useProgram(this.pointProgram);
        gl.uniformMatrix3fv(this.pointUniforms.transform, false, transform);
        gl.uniform1f(this.pointUniforms.radius, radius * this.dpr);
        gl.uniform2f(this.pointUniforms.resolution, this.width * this.dpr, this.height * this.dpr);

        gl.bindVertexArray(this.pointVAO);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, this.circleVertexCount, points.length);
        gl.bindVertexArray(null);
    }

    /**
     * Draw a filled rectangle (for background)
     */
    drawRect(x, y, w, h, color) {
        const coords = new Int32Array([
            x, y,
            x + w, y,
            x + w, y + h,
            x, y + h
        ]);
        this.drawPolygons([{ coords, color }], new Float32Array([
            1, 0, 0,
            0, 1, 0,
            0, 0, 1
        ]));
    }

    /**
     * Prepare basemap geometry (triangulate once, reuse each frame)
     */
    prepareBasemap(basemapData) {
        if (!basemapData) return;

        const waterColor = parseColor('#cce5ff');
        const landColor = parseColor('#f5f5f5');
        const parkColor = parseColor('#d4edda');

        // Triangulate land polygons
        if (basemapData.land && basemapData.land.length > 0) {
            this._basemapLandTris = basemapData.land
                .filter(coords => coords && coords.length >= 6)
                .map(coords => ({ coords, color: landColor }));
        }

        // Triangulate parks
        if (basemapData.parks && basemapData.parks.length > 0) {
            this._basemapParksTris = basemapData.parks
                .filter(p => p.coords && p.coords.length >= 6)
                .map(p => ({ coords: p.coords, color: parkColor }));
        }

        // Triangulate water bodies
        if (basemapData.water && basemapData.water.length > 0) {
            this._basemapWaterTris = basemapData.water
                .filter(w => w.coords && w.coords.length >= 6)
                .map(w => ({ coords: w.coords, color: waterColor }));
        }

        // Store roads with colors
        if (basemapData.roads && basemapData.roads.length > 0) {
            const roadColors = {
                1: parseColor('#999999'),  // motorway
                2: parseColor('#aaaaaa'),  // trunk
                3: parseColor('#bbbbbb'),  // primary
                4: parseColor('#cccccc'),  // secondary
                5: parseColor('#cccccc'),  // tertiary
                6: parseColor('#dddddd'),  // residential
            };

            this._basemapRoads = new Map();
            for (const road of basemapData.roads) {
                const tier = road.tier || 6;
                if (!this._basemapRoads.has(tier)) {
                    this._basemapRoads.set(tier, []);
                }
                this._basemapRoads.get(tier).push({
                    coords: road.coords,
                    color: roadColors[tier] || roadColors[6]
                });
            }
        }
    }

    /**
     * Render the basemap
     */
    renderBasemap(transform, viewport, bounds) {
        const gl = this.gl;
        const zoom = viewport.zoom;

        // 1. Fill with water color
        this.clear(parseColor('#cce5ff'));

        // 2. Draw land polygons
        if (this._basemapLandTris) {
            this.drawPolygons(this._basemapLandTris, transform);
        }

        // 3. Draw water bodies on top
        if (this._basemapWaterTris) {
            this.drawPolygons(this._basemapWaterTris, transform);
        }

        // 4. Draw parks
        if (this._basemapParksTris) {
            this.drawPolygons(this._basemapParksTris, transform);
        }

        // 5. Draw roads by tier (residential first, motorway on top)
        if (this._basemapRoads) {
            const zoomScale = Math.pow(2, (zoom - 14) / 2);

            // Road widths by tier
            const baseWidths = { 1: 4, 2: 3.5, 3: 3, 4: 2.5, 5: 2, 6: 1.5 };

            for (let tier = 6; tier >= 1; tier--) {
                const roads = this._basemapRoads.get(tier);
                if (!roads) continue;

                const width = Math.max(1, baseWidths[tier] * zoomScale);
                this.drawLines(roads, width, transform);
            }
        }
    }

    /**
     * Destroy renderer and free resources
     */
    destroy() {
        const gl = this.gl;

        gl.deleteProgram(this.lineProgram);
        gl.deleteProgram(this.polyProgram);
        gl.deleteProgram(this.pointProgram);

        gl.deleteBuffer(this.quadBuffer);
        gl.deleteBuffer(this.circleBuffer);
        gl.deleteBuffer(this.lineInstanceBuffer);
        gl.deleteBuffer(this.polyVertexBuffer);
        gl.deleteBuffer(this.polyIndexBuffer);
        gl.deleteBuffer(this.pointInstanceBuffer);

        gl.deleteVertexArray(this.lineVAO);
        gl.deleteVertexArray(this.polyVAO);
        gl.deleteVertexArray(this.pointVAO);
    }
}

// Export utilities
export { parseColor, triangulate };
