/**
 * @file Rivers, along province borders: seeded by the map, so a map always
 * has the same. They matter to the game: crossing a river where no road
 * bridges it costs more (see actions.js).
 *
 * The borders form a network of points (each shared by the provinces on
 * either side). From every point, the way downstream is the shortest way
 * along the borders to the coast or the country's frontier, a little
 * longer through hills and mountains (rivers go round them). Rivers rise
 * on high ground (by hills, mountains or a range) far enough inland,
 * spaced apart, some from a lake, and follow that way down, ending at the
 * sea, at the frontier, or where they meet another river (a tributary).
 * They never run under a mountain range.
 */

import { createRng } from './rng.js';

/** Rivers per land province (about one for 15), and their spacing (map units). */
const RIVERS_PER_PROVINCE = 1 / 15;
const SOURCE_SPACING = 85;
/** Shortest river kept (map units). */
const MIN_LENGTH = 60;
/** Relief of a province by terrain, and the height it adds (map units). */
const RELIEF = { hills: 1, mountains: 2 };
/** Rivers go round high ground: a border through it counts this much longer per relief level. */
const RELIEF_DETOUR = 0.35;
/** Share of the rivers rising from a lake. */
const LAKE_SOURCES = 0.2;
/** Sources are at least this far from the coast and the frontier (map units). */
const MIN_RISE = 60;
/** Lakes: radius range (map units). */
const LAKE_RADIUS = [5, 8];

/**
 * @typedef {{ points: [number, number][], lake: boolean }} River From its source to its mouth.
 * @typedef {{ points: [number, number][] }} Lake An outline.
 * @typedef {{ rivers: River[], lakes: Lake[], borders: Set<string> }} Rivers
 *   `borders`: the province pairs a river runs between, as borderKey(a, b).
 */

/** Key of the border between provinces a and b (either order). */
export function borderKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}

const cache = new Map();

/**
 * The map's rivers (computed once per map: owners do not matter).
 * @param {import('./mapgen.js').GameMap} map
 * @returns {Rivers}
 */
export function riversOf(map) {
    const key = `${map.seed}|${map.version}|${map.width}x${map.height}|${map.provinces.length}`;
    if (!cache.has(key)) {
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        cache.set(key, generateRivers(map));
    }
    return cache.get(key);
}

/** Whether a river runs along the border between two provinces. */
export function riverBetween(map, a, b) {
    return riversOf(map).borders.has(borderKey(a, b));
}

function generateRivers(map) {
    const rng = createRng(`${map.seed}:rivers`);
    const provinces = map.provinces;
    const isLand = (p) => p.terrain !== 'sea' && p.terrain !== 'range';
    const ranges = provinces.filter((p) => p.terrain === 'range').map((p) => ({ poly: p.polygon, box: boxOf(p.polygon) }));
    const underRange = ([x, y]) =>
        ranges.some(({ poly, box }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && inside([x, y], poly));

    // The border network: points (by "x,y") with their provinces, and the
    // links between consecutive points of a polygon
    const points = new Map(); // key -> { at, provinces: Set, next: Set }
    const pointOf = (q) => {
        const k = `${q[0]},${q[1]}`;
        if (!points.has(k)) points.set(k, { key: k, at: q, provinces: new Set(), next: new Set() });
        return points.get(k);
    };
    for (const p of provinces) {
        if (p.terrain === 'range') continue;
        const poly = p.polygon;
        for (let i = 0; i < poly.length; i++) {
            const [a, b] = [pointOf(poly[i]), pointOf(poly[(i + 1) % poly.length])];
            a.provinces.add(p.id);
            a.next.add(b.key);
            b.next.add(a.key);
        }
    }
    const provincesOf = (pt) => [...pt.provinces].map((id) => provinces[id]);
    // A mouth: by the sea, or on the edge of the country (one province only)
    const isMouth = (pt) => pt.provinces.size === 1 || provincesOf(pt).some((p) => p.terrain === 'sea');
    /** The two land provinces either side of a link, or null if it is not a land border. */
    const sides = (a, b) => {
        const both = [...a.provinces].filter((id) => b.provinces.has(id));
        if (both.length !== 2 || !both.every((id) => isLand(provinces[id]))) return null;
        return both;
    };

    /** Whether a river may run along the link a–b: a land border, not under a range. */
    const canFlow = (a, b) => sides(a, b) && !underRange([(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2]);

    // Downstream: the shortest way along the borders from every point to
    // the coast or the frontier (Dijkstra from all of them at once), a
    // little longer through hills and mountains (rivers go round them)
    const dist = new Map();
    const down = new Map(); // point key -> the next point towards the mouth
    const open = new Heap();
    for (const pt of points.values())
        if (isMouth(pt)) {
            dist.set(pt.key, 0);
            open.push(pt.key, 0);
        }
    const relief = (pt) => provincesOf(pt).reduce((sum, p) => sum + (RELIEF[p.terrain] ?? 0), 0) / pt.provinces.size;
    while (open.size) {
        const k = open.pop();
        const here = points.get(k);
        const d = dist.get(k);
        for (const n of here.next) {
            const pt = points.get(n);
            if (isMouth(pt) || !canFlow(here, pt)) continue;
            const step = Math.hypot(pt.at[0] - here.at[0], pt.at[1] - here.at[1]) * (1 + RELIEF_DETOUR * relief(pt));
            if (d + step < (dist.get(n) ?? Infinity)) {
                dist.set(n, d + step);
                down.set(n, k);
                open.push(n, d + step);
            }
        }
    }

    // Sources: points far enough from the sea, by hills, mountains or a
    // range, in random order
    const nearRange = (pt) =>
        ranges.some(({ box }) => pt.at[0] > box[0] - 20 && pt.at[0] < box[2] + 20 && pt.at[1] > box[1] - 20 && pt.at[1] < box[3] + 20);
    const candidates = [...points.values()].filter(
        (pt) => (dist.get(pt.key) ?? 0) >= MIN_RISE && (provincesOf(pt).some((p) => RELIEF[p.terrain]) || nearRange(pt)),
    );
    for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const landCount = provinces.filter(isLand).length;
    const wanted = Math.max(3, Math.round(landCount * RIVERS_PER_PROVINCE));

    const onRiver = new Set(); // point keys
    const rivers = [];
    const lakes = [];
    const borders = new Set();
    const far = (pt) =>
        rivers.every((r) => r.points.every((q, i) => i % 4 || Math.hypot(q[0] - pt.at[0], q[1] - pt.at[1]) > SOURCE_SPACING));
    for (const source of candidates) {
        if (rivers.length >= wanted) break;
        if (onRiver.has(source.key) || !far(source)) continue;
        // Downstream to the mouth, or into a river already there
        const path = [source];
        while (down.has(path.at(-1).key) && !(path.length > 1 && onRiver.has(path.at(-1).key)))
            path.push(points.get(down.get(path.at(-1).key)));
        const length = path.reduce(
            (sum, pt, i) => sum + (i ? Math.hypot(pt.at[0] - path[i - 1].at[0], pt.at[1] - path[i - 1].at[1]) : 0),
            0,
        );
        if (length < MIN_LENGTH) continue;
        for (let i = 1; i < path.length; i++) {
            const pair = sides(path[i - 1], path[i]);
            if (pair) borders.add(borderKey(pair[0], pair[1]));
        }
        for (const pt of path) onRiver.add(pt.key);
        // Some rise from a lake
        const lake = rng.next() < LAKE_SOURCES;
        rivers.push({ points: path.map((pt) => pt.at), lake });
        if (lake) lakes.push({ points: lakeOutline(source.at, rng) });
    }
    return { rivers, lakes, borders };
}

/** A small irregular lake around a point. */
function lakeOutline([x, y], rng) {
    const r = rng.range(...LAKE_RADIUS);
    const n = 12;
    const phase = rng.range(0, Math.PI * 2);
    return Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        const rr = r * (1 + 0.22 * Math.sin(2 * a + phase) + rng.range(-0.08, 0.08));
        return [Math.round((x + Math.cos(a) * rr * 1.3) * 10) / 10, Math.round((y + Math.sin(a) * rr) * 10) / 10];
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

/** Binary min-heap of keys by priority. */
class Heap {
    constructor() {
        this.items = [];
    }
    get size() {
        return this.items.length;
    }
    push(key, priority) {
        const a = this.items;
        a.push([priority, key]);
        for (let i = a.length - 1; i > 0;) {
            const p = (i - 1) >> 1;
            if (a[p][0] <= a[i][0]) break;
            [a[p], a[i]] = [a[i], a[p]];
            i = p;
        }
    }
    pop() {
        const a = this.items;
        const top = a[0][1];
        const last = a.pop();
        if (a.length) {
            a[0] = last;
            for (let i = 0; ;) {
                const [l, r] = [2 * i + 1, 2 * i + 2];
                let m = i;
                if (l < a.length && a[l][0] < a[m][0]) m = l;
                if (r < a.length && a[r][0] < a[m][0]) m = r;
                if (m === i) break;
                [a[m], a[i]] = [a[i], a[m]];
                i = m;
            }
        }
        return top;
    }
}
