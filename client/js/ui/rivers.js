/**
 * @file Rivers and lakes: drawn only (the game knows nothing of them),
 * seeded by the map, so a map always shows the same.
 *
 * Over a grid of the country, the height of each cell is its distance to
 * the nearest sea or frontier (water leaves the country there), plus a
 * little slow noise; ranges are walls. Rivers rise in hills and mountains,
 * spaced apart, and run downhill cell by cell, ending at the sea, at the
 * frontier, or where they meet another river (a tributary). A river that
 * gets stuck in a hollow ends in a lake; a few rise from one.
 */

import { createRng } from '/engine/rng.js';

/** Grid size (map units per cell). */
const CELL = 8;
/** How many rivers at most, and how far apart their sources are (cells). */
const MAX_RIVERS = 12;
const SOURCE_SPACING = 9;
/** A source is at least this far from the sea or the frontier (cells). */
const MIN_RISE = 7;
/** Share of the rivers rising from a lake. */
const LAKE_SOURCE = 0.25;

const LAND = 0;
const WATER = 1; // sea, or outside the country: where rivers end
const WALL = 2; // mountain ranges

/**
 * @typedef {{ points: [number, number][] }} River From its source to its mouth.
 * @typedef {{ points: [number, number][] }} Lake Outline.
 */

/**
 * @param {import('/engine/mapgen.js').GameMap} map
 * @returns {{ rivers: River[], lakes: Lake[] }}
 */
export function riversOf(map) {
    const rng = createRng(`${map.seed}:rivers`);
    const nx = Math.ceil(map.width / CELL);
    const ny = Math.ceil(map.height / CELL);
    const centre = (k) => [((k % nx) + 0.5) * CELL, (Math.floor(k / nx) + 0.5) * CELL];

    // What each cell is, and (for land) its terrain
    const kind = new Uint8Array(nx * ny).fill(WATER);
    const terrain = new Array(nx * ny).fill(null);
    for (const p of map.provinces) {
        if (p.terrain === 'range') continue;
        const box = boxOf(p.polygon);
        for (let gy = Math.max(0, Math.floor(box[1] / CELL)); gy <= Math.min(ny - 1, Math.floor(box[3] / CELL)); gy++)
            for (let gx = Math.max(0, Math.floor(box[0] / CELL)); gx <= Math.min(nx - 1, Math.floor(box[2] / CELL)); gx++) {
                const k = gy * nx + gx;
                if (!inside(centre(k), p.polygon)) continue;
                kind[k] = p.terrain === 'sea' ? WATER : LAND;
                terrain[k] = p.terrain;
            }
    }
    for (const r of map.provinces.filter((p) => p.terrain === 'range')) {
        const box = boxOf(r.polygon);
        for (let gy = Math.max(0, Math.floor(box[1] / CELL)); gy <= Math.min(ny - 1, Math.floor(box[3] / CELL)); gy++)
            for (let gx = Math.max(0, Math.floor(box[0] / CELL)); gx <= Math.min(nx - 1, Math.floor(box[2] / CELL)); gx++) {
                const k = gy * nx + gx;
                if (kind[k] === LAND && inside(centre(k), r.polygon)) kind[k] = WALL;
            }
    }

    // Height: distance (in cells) from water, through land, plus slow noise
    const height = new Float32Array(nx * ny).fill(Infinity);
    const queue = [];
    for (let k = 0; k < kind.length; k++)
        if (kind[k] === WATER) {
            height[k] = 0;
            queue.push(k);
        }
    for (let q = 0; q < queue.length; q++) {
        const k = queue[q];
        for (const n of neighbours(k, nx, ny))
            if (kind[n] === LAND && height[n] === Infinity) {
                height[n] = height[k] + 1;
                queue.push(n);
            }
    }
    // Slow and finer noise, so rivers wander instead of running straight
    // down the distance field
    const waves = Array.from({ length: 5 }, (_, i) => ({
        fx: rng.range(-1, 1) * (i + 1) * 0.006,
        fy: rng.range(-1, 1) * (i + 1) * 0.006,
        p: rng.range(0, Math.PI * 2),
        w: 1 / (i + 1),
    }));
    const noise = (k) => {
        const [x, y] = centre(k);
        return waves.reduce((s, w) => s + w.w * Math.sin(x * w.fx + y * w.fy + w.p), 0);
    };
    const level = (k) => height[k] + 3.2 * noise(k);

    // Sources: high ground in hills and mountains, spaced apart
    const candidates = [];
    for (let k = 0; k < kind.length; k++)
        if (kind[k] === LAND && height[k] >= MIN_RISE && height[k] < Infinity && (terrain[k] === 'hills' || terrain[k] === 'mountains'))
            candidates.push(k);
    const sources = [];
    for (const k of rng.shuffle(candidates)) {
        if (sources.length >= MAX_RIVERS) break;
        const [x, y] = [k % nx, Math.floor(k / nx)];
        if (sources.some((s) => Math.hypot((s % nx) - x, Math.floor(s / nx) - y) < SOURCE_SPACING)) continue;
        sources.push(k);
    }

    // Each river runs downhill until water, another river, or a hollow
    const taken = new Int32Array(nx * ny).fill(-1);
    const rivers = [];
    const lakes = [];
    for (const source of sources) {
        const cells = [source];
        let end = 'hollow';
        for (let steps = 0; steps < 400; steps++) {
            const k = cells.at(-1);
            let next = -1;
            let best = level(k);
            for (const n of neighbours(k, nx, ny)) {
                if (kind[n] === WALL || cells.includes(n)) continue;
                const l = kind[n] === WATER ? -Infinity : level(n) + rng.range(0, 0.9);
                if (l < best) [best, next] = [l, n];
            }
            if (next < 0) break; // a hollow
            cells.push(next);
            if (kind[next] === WATER) {
                end = 'water';
                break;
            }
            if (taken[next] >= 0) {
                end = 'river';
                break;
            }
        }
        if (cells.length < 6) continue;
        const id = rivers.length;
        for (const k of cells) if (taken[k] < 0 && kind[k] === LAND) taken[k] = id;
        rivers.push({ points: smooth(cells.map(centre), rng) });
        // A lake where it ends in a hollow, and at some sources
        if (end === 'hollow') lakes.push({ points: lakeAt(centre(cells.at(-1)), rng) });
        if (rng.next() < LAKE_SOURCE) lakes.push({ points: lakeAt(centre(source), rng) });
    }
    return { rivers, lakes };
}

/** The 8 cells around a cell. */
function neighbours(k, nx, ny) {
    const [x, y] = [k % nx, Math.floor(k / nx)];
    const out = [];
    for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const [x2, y2] = [x + dx, y + dy];
            if (x2 >= 0 && y2 >= 0 && x2 < nx && y2 < ny) out.push(y2 * nx + x2);
        }
    return out;
}

/** A river's course: wobbled a little, then smoothed (Chaikin). */
function smooth(points, rng) {
    let line = points.map(([x, y], i) =>
        i === 0 || i === points.length - 1 ? [x, y] : [x + rng.range(-2.5, 2.5), y + rng.range(-2.5, 2.5)],
    );
    for (let pass = 0; pass < 3; pass++) {
        const out = [line[0]];
        for (let i = 0; i < line.length - 1; i++) {
            const [x0, y0] = line[i];
            const [x1, y1] = line[i + 1];
            out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
        }
        out.push(line.at(-1));
        line = out;
    }
    return line.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}

/** A small lake: a wobbly, slightly elongated loop around a point. */
function lakeAt([cx, cy], rng) {
    const [rx, ry] = [rng.range(8, 15), rng.range(5, 9)];
    const turn = rng.range(0, Math.PI);
    const n = 12;
    return Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        const wobble = rng.range(0.8, 1.15);
        const [x, y] = [Math.cos(a) * rx * wobble, Math.sin(a) * ry * wobble];
        return [
            Math.round((cx + x * Math.cos(turn) - y * Math.sin(turn)) * 10) / 10,
            Math.round((cy + x * Math.sin(turn) + y * Math.cos(turn)) * 10) / 10,
        ];
    });
}

function boxOf(poly) {
    const xs = poly.map((q) => q[0]);
    const ys = poly.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Ray casting. */
function inside([x, y], poly) {
    let isIn = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isIn = !isIn;
    }
    return isIn;
}
