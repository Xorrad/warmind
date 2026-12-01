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
 * They never run under a mountain range. A river that reaches neither
 * the sea nor another river ends in a lake (and never runs off the map).
 *
 * The foreign provinces around the country are part of the network:
 * rivers flow out of the country into foreign land (to a foreign sea, or
 * off the map: the map's outer edge counts as a mouth OFF_MAP further
 * away than a sea), a few rise abroad and flow into the country, and
 * others run all over the foreign lands, out to the map's edge.
 * Only the country's borders matter to the game (`borders`).
 */

import { createRng } from './rng.js';
import { foreignRing, withFrontier } from './foreign.js';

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
/** The map's outer edge as a mouth: as far as this much more river (map units). */
const OFF_MAP = 150;
/**
 * Foreign land beyond the provinces near the country, as a mouth: as far
 * as this much more river (map units). Lower: more rivers leave the country.
 */
const ABROAD = 20;
/** Rivers rising abroad (near the country) and flowing into it. */
const FOREIGN_RIVERS = 3;
/** Rivers stop this far from the edge of the drawn map (and end in a lake there). */
const EDGE_STOP = 45;
/** Lake sizes: the share of lakes of each, and their radius range (map units). */
const LAKE_SIZES = [
    { share: 0.45, radius: [5, 9] },
    { share: 0.35, radius: [9, 16] },
    { share: 0.2, radius: [16, 28] },
];
/** A lake keeps this far from the middle of every province (units, capitals stand there). */
const LAKE_CLEARANCE = 10;

/**
 * @typedef {{ points: [number, number][], lake: boolean }} River From its source to its mouth.
 * @typedef {{ at: [number, number], points: [number, number][] }} Lake Its middle and outline.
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
    const foreign = foreignRing(map);
    // Every province, the country's (id >= 0) and the foreign ones (id < 0)
    const byId = new Map();
    for (const p of map.provinces) byId.set(p.id, { id: p.id, terrain: p.terrain, polygon: p.polygon, national: true });
    for (const c of foreign.cells)
        byId.set(-1 - c.id, { id: -1 - c.id, terrain: c.sea ? 'sea' : 'foreign', polygon: c.polygon, national: false });
    const isLand = (p) => p.terrain !== 'sea' && p.terrain !== 'range';
    const ranges = map.provinces.filter((p) => p.terrain === 'range').map((p) => ({ poly: p.polygon, box: boxOf(p.polygon) }));
    const underRange = ([x, y]) =>
        ranges.some(({ poly, box }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && inside([x, y], poly));

    // The border network: points (by "x,y") with their provinces, and the
    // links between consecutive points of a polygon
    const points = new Map(); // key -> { i, at, provinces: Set, next: Set }
    const all = []; // the same, by number (i)
    // (a number for a key: coordinates are rounded to 0.1, within ±50,000)
    const pointOf = (q) => {
        const k = (Math.round(q[0] * 10) + 500000) * 1000003 + Math.round(q[1] * 10) + 500000;
        if (!points.has(k)) {
            const pt = { key: k, i: all.length, at: q, provinces: new Set(), next: new Set() };
            points.set(k, pt);
            all.push(pt);
        }
        return points.get(k);
    };
    for (const p of byId.values()) {
        if (p.terrain === 'range') continue;
        // (version 1 maps: the country's edge as it meets the foreign lands)
        const poly = p.national ? withFrontier(p.polygon, foreign.frontier, map) : p.polygon;
        for (let i = 0; i < poly.length; i++) {
            const [a, b] = [pointOf(poly[i]), pointOf(poly[(i + 1) % poly.length])];
            a.provinces.add(p.id);
            a.next.add(b.key);
            b.next.add(a.key);
        }
    }
    // (what the searches ask of a point many times is worked out once, on it)
    const provincesOf = (pt) => (pt.list ??= [...pt.provinces].map((id) => byId.get(id)));
    // A mouth: by the sea, or on the map's outer edge (one province only)
    const offMap = (pt) => pt.provinces.size === 1;
    /** The two land provinces either side of a link, or null if it is not a land border. */
    const sides = (a, b) => {
        const both = [...a.provinces].filter((id) => b.provinces.has(id));
        if (both.length !== 2 || !both.every((id) => isLand(byId.get(id)))) return null;
        return both;
    };

    /** Whether a river may run along the link a–b: a land border, not under a range. */
    const canFlow = (a, b) => sides(a, b) && !underRange([(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2]);

    // Foreign land near the country: the provinces bordering it, and theirs
    const near = new Set();
    for (const c of foreign.cells) if (c.touchesCountry && !c.sea) for (const id of [c.id, ...c.neighbours]) near.add(-1 - id);
    const isSea = (pt) => (pt.sea ??= provincesOf(pt).some((p) => p.terrain === 'sea'));
    // (out of reach: abroad, beyond the foreign land near the country)
    const farAbroad = (pt) => (pt.farAbroad ??= provincesOf(pt).every((p) => !p.national) && ![...pt.provinces].some((id) => near.has(id)));
    /** The points a river may flow to from a point (links it may run along). */
    const flowsOf = (pt) => (pt.flows ??= [...pt.next].map((k) => points.get(k)).filter((n) => canFlow(pt, n)));

    /**
     * Downstream: the shortest way along the borders from every point to a
     * mouth (Dijkstra from all of them at once, each starting at `start`
     * of it, null if it is no mouth), a little longer through hills and
     * mountains (rivers go round them).
     * @returns {Map<string, string>} Point key -> the next point towards the mouth.
     */
    const relief = (pt) => (pt.relief ??= provincesOf(pt).reduce((sum, p) => sum + (RELIEF[p.terrain] ?? 0), 0) / pt.provinces.size);
    const downstream = (start) => {
        const dist = new Float64Array(all.length).fill(Infinity);
        const next = new Int32Array(all.length).fill(-1);
        const open = new Heap();
        for (const pt of all) {
            const d = start(pt);
            if (d === null) continue;
            dist[pt.i] = d;
            open.push(pt.i, d);
        }
        while (open.size) {
            const i = open.pop();
            const here = all[i];
            const d = dist[i];
            for (const pt of flowsOf(here)) {
                if (start(pt) !== null) continue;
                const step = Math.hypot(pt.at[0] - here.at[0], pt.at[1] - here.at[1]) * (1 + RELIEF_DETOUR * relief(pt));
                if (d + step < dist[pt.i]) {
                    dist[pt.i] = d + step;
                    next[pt.i] = i;
                    open.push(pt.i, d + step);
                }
            }
        }
        return {
            /** Length of the way down from a point (undefined if there is none). */
            distOf: (pt) => (dist[pt.i] === Infinity ? undefined : dist[pt.i]),
            /** The next point down from a point, or null (a mouth, or no way). */
            nextOf: (pt) => (next[pt.i] < 0 ? null : all[next[pt.i]]),
        };
    };
    // The way down: to the sea, or out of the country into foreign land
    // further off (ABROAD) or off the map (OFF_MAP)...
    const main = downstream((pt) => (isSea(pt) ? 0 : offMap(pt) ? OFF_MAP : farAbroad(pt) ? ABROAD : null));
    // ... and from there on, to a sea or off the map (drawn only)
    const beyond = downstream((pt) => (isSea(pt) || offMap(pt) ? 0 : null));
    /** A river's course from a source: down to its mouth, or into a river already there. */
    // (the edge of the drawn map: a river never runs off it, it ends in a
    // lake EDGE_STOP before it)
    const ring = foreign.ring;
    const nearEdge = ({ at: [x, y] }) => Math.min(x + ring, y + ring, map.width + ring - x, map.height + ring - y) < EDGE_STOP;
    const course = (source) => {
        const path = [source];
        const joined = () => path.length > 1 && onRiver.has(path.at(-1).key);
        const stop = () => joined() || nearEdge(path.at(-1));
        while (main.nextOf(path.at(-1)) && !stop()) path.push(main.nextOf(path.at(-1)));
        while (!stop() && !isSea(path.at(-1)) && !offMap(path.at(-1)) && beyond.nextOf(path.at(-1))) path.push(beyond.nextOf(path.at(-1)));
        return path;
    };
    /** How large a lake at a point may be: clear of every province's middle. */
    const centres = map.provinces.filter((p) => p.terrain !== 'sea' && p.terrain !== 'range').map((p) => p.center);
    const roomAt = ([x, y]) => Math.min(...centres.map(([cx, cy]) => Math.hypot(cx - x, cy - y))) / Math.SQRT2 - LAKE_CLEARANCE;
    /** Every river leads to the sea, into another river, or else into a lake at its end. */
    const endInLake = (path) => {
        const end = path.at(-1);
        if (path.length > 1 && onRiver.has(end.key)) return;
        if (isSea(end)) return;
        lakes.push({ at: end.at, points: lakeOutline(end.at, rng, roomAt(end.at)) });
    };

    // Sources: points far enough from the sea, by hills, mountains or a
    // range, in random order
    const nearRange = (pt) =>
        ranges.some(({ box }) => pt.at[0] > box[0] - 20 && pt.at[0] < box[2] + 20 && pt.at[1] > box[1] - 20 && pt.at[1] < box[3] + 20);
    const inCountry = (pt) => provincesOf(pt).some((p) => p.national);
    const candidates = [...points.values()].filter(
        (pt) => inCountry(pt) && (main.distOf(pt) ?? 0) >= MIN_RISE && (provincesOf(pt).some((p) => RELIEF[p.terrain]) || nearRange(pt)),
    );
    for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const landCount = map.provinces.filter(isLand).length;
    const wanted = Math.max(3, Math.round(landCount * RIVERS_PER_PROVINCE));

    const onRiver = new Set(); // point keys
    const rivers = [];
    const lakes = [];
    const borders = new Set();
    // Every 4th point of each river, filed by SOURCE_SPACING square: a new
    // source must be at least that far from all of them
    const spaced = new Map();
    const square = (x, y) => Math.floor(x / SOURCE_SPACING) * 100003 + Math.floor(y / SOURCE_SPACING);
    const far = (pt) => {
        const [x, y] = pt.at;
        for (let i = -1; i <= 1; i++)
            for (let j = -1; j <= 1; j++)
                for (const [qx, qy] of spaced.get(square(x + i * SOURCE_SPACING, y + j * SOURCE_SPACING)) ?? [])
                    if (Math.hypot(qx - x, qy - y) <= SOURCE_SPACING) return false;
        return true;
    };
    /** A river's points are taken: none can be a source, others join it there. */
    const record = (path) => {
        path.forEach((pt, i) => {
            onRiver.add(pt.key);
            if (i % 4) return;
            const k = square(...pt.at);
            if (!spaced.has(k)) spaced.set(k, []);
            spaced.get(k).push(pt.at);
        });
    };
    for (const source of candidates) {
        if (rivers.length >= wanted) break;
        if (onRiver.has(source.key) || !far(source)) continue;
        // Downstream to the mouth, or into a river already there
        const path = course(source);
        const length = path.reduce(
            (sum, pt, i) => sum + (i ? Math.hypot(pt.at[0] - path[i - 1].at[0], pt.at[1] - path[i - 1].at[1]) : 0),
            0,
        );
        if (length < MIN_LENGTH) continue;
        for (let i = 1; i < path.length; i++) {
            const pair = sides(path[i - 1], path[i]);
            if (pair && pair.every((id) => id >= 0)) borders.add(borderKey(pair[0], pair[1]));
        }
        endInLake(path);
        record(path);
        // Some rise from a lake
        const lake = rng.next() < LAKE_SOURCES;
        rivers.push({ points: path.map((pt) => pt.at), lake });
        if (lake) lakes.push({ at: source.at, points: lakeOutline(source.at, rng, roomAt(source.at)) });
    }

    // A few rising abroad, near the country, and flowing into it
    // (near: in a foreign province bordering the country, or next to one)
    const abroad = [...points.values()].filter(
        (pt) => !inCountry(pt) && main.nextOf(pt) && provincesOf(pt).every(isLand) && [...pt.provinces].some((id) => near.has(id)),
    );
    for (let i = abroad.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [abroad[i], abroad[j]] = [abroad[j], abroad[i]];
    }
    let inflowing = 0;
    for (const source of abroad) {
        if (inflowing >= FOREIGN_RIVERS) break;
        if (onRiver.has(source.key) || !far(source)) continue;
        const path = course(source);
        // It must run inside the country for a while
        let within = 0;
        for (let i = 1; i < path.length; i++) {
            const pair = sides(path[i - 1], path[i]);
            if (pair && pair.every((id) => id >= 0)) within++;
        }
        if (within < 4) continue;
        for (let i = 1; i < path.length; i++) {
            const pair = sides(path[i - 1], path[i]);
            if (pair && pair.every((id) => id >= 0)) borders.add(borderKey(pair[0], pair[1]));
        }
        endInLake(path);
        record(path);
        rivers.push({ points: path.map((pt) => pt.at), lake: false });
        inflowing++;
    }

    // And rivers all over the foreign lands, out to the map's edge: from
    // high enough ground, down to a sea, off the map or into another river
    const foreignLand = foreign.cells.filter((c) => !c.sea).length;
    const wantedAbroad = Math.round(foreignLand * RIVERS_PER_PROVINCE);
    const springs = [...points.values()].filter(
        (pt) => !inCountry(pt) && provincesOf(pt).every(isLand) && (main.distOf(pt) ?? beyond.distOf(pt) ?? 0) >= MIN_RISE,
    );
    for (let i = springs.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [springs[i], springs[j]] = [springs[j], springs[i]];
    }
    let made = 0;
    for (const source of springs) {
        if (made >= wantedAbroad) break;
        if (onRiver.has(source.key) || !far(source)) continue;
        const path = course(source);
        const length = path.reduce(
            (sum, pt, i) => sum + (i ? Math.hypot(pt.at[0] - path[i - 1].at[0], pt.at[1] - path[i - 1].at[1]) : 0),
            0,
        );
        if (length < MIN_LENGTH) continue;
        for (let i = 1; i < path.length; i++) {
            const pair = sides(path[i - 1], path[i]);
            if (pair && pair.every((id) => id >= 0)) borders.add(borderKey(pair[0], pair[1]));
        }
        endInLake(path);
        record(path);
        const lake = rng.next() < LAKE_SOURCES;
        rivers.push({ points: path.map((pt) => pt.at), lake });
        if (lake) lakes.push({ at: source.at, points: lakeOutline(source.at, rng, roomAt(source.at)) });
        made++;
    }
    return { rivers, lakes, borders };
}

/**
 * An irregular lake around a point: mostly small, some larger (LAKE_SIZES),
 * at most `room` across in radius; drawn out in a random direction, with
 * bays and headlands (a few waves of random size around it) and a little
 * roughness. Star-shaped around the point, so it never crosses itself.
 */
function lakeOutline([x, y], rng, room = Infinity) {
    let pick = rng.next();
    const size = LAKE_SIZES.find((sz) => (pick -= sz.share) < 0) ?? LAKE_SIZES[0];
    const r = Math.max(3, Math.min(room, rng.range(...size.radius)));
    const stretch = rng.range(1, 1.9);
    const turn = rng.range(0, Math.PI);
    const waves = [2, 3, 4, 5, 7].map((k) => ({ k, size: rng.range(0, 0.32 / Math.sqrt(k - 1)), phase: rng.range(0, Math.PI * 2) }));
    const n = 32;
    return Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        const wobble = waves.reduce((sum, w) => sum + w.size * Math.sin(w.k * a + w.phase), 0);
        const rr = r * Math.max(0.4, 1 + wobble + rng.range(-0.05, 0.05));
        // (drawn out along `turn`, then turned)
        const [u, v] = [Math.cos(a) * rr * Math.sqrt(stretch), (Math.sin(a) * rr) / Math.sqrt(stretch)];
        const [px, py] = [u * Math.cos(turn) - v * Math.sin(turn), u * Math.sin(turn) + v * Math.cos(turn)];
        return [Math.round((x + px) * 10) / 10, Math.round((y + py) * 10) / 10];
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
