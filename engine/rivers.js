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
/**
 * Lakes lie along their river's valley (see lakeAlong): sizes, with the
 * share of lakes of each, their length and largest width (map units).
 */
const LAKE_SIZES = [
    { share: 0.45, length: [14, 26], width: [5, 8] },
    { share: 0.35, length: [26, 46], width: [7, 12] },
    { share: 0.2, length: [46, 80], width: [10, 18] },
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
    const roomAt = ([x, y]) => Math.min(...centres.map(([cx, cy]) => Math.hypot(cx - x, cy - y))) - LAKE_CLEARANCE;
    /** Every river leads to the sea, into another river, or else into a lake at its end. */
    const endInLake = (path) => {
        const end = path.at(-1);
        if (path.length > 1 && onRiver.has(end.key)) return;
        if (isSea(end)) return;
        // (along the river's last stretch, upstream from its end)
        lakes.push({
            at: end.at,
            points: lakeAlong(
                [...path].reverse().map((pt) => pt.at),
                rng,
                roomAt,
            ),
        });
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
        if (lake)
            lakes.push({
                at: source.at,
                points: lakeAlong(
                    path.map((pt) => pt.at),
                    rng,
                    roomAt,
                ),
            });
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
        if (lake)
            lakes.push({
                at: source.at,
                points: lakeAlong(
                    path.map((pt) => pt.at),
                    rng,
                    roomAt,
                ),
            });
        made++;
    }
    return { rivers, lakes, borders };
}

/**
 * A lake along a river's valley, like a glacial lake: it follows the
 * river from `line[0]` (the river's end, or its source) for the lake's
 * length (LAKE_SIZES), smoothed; narrow at both ends, its width varying
 * along each shore separately (bays and headlands: two waves of random
 * length), with a fine roughness. It stops short of, and narrows to keep
 * clear of, any province's middle (`room`: the width allowed at a point).
 * @param {[number, number][]} line
 * @param {(pt: [number, number]) => number} room
 */
function lakeAlong(line, rng, room = () => Infinity) {
    let pick = rng.next();
    const size = LAKE_SIZES.find((sz) => (pick -= sz.share) < 0) ?? LAKE_SIZES[0];
    const [length, width] = [rng.range(...size.length), rng.range(...size.width)];
    // The valley: the river's first `length` units, smoothed, every 1.5 units
    const valley = [line[0]];
    let run = 0;
    for (let i = 1; i < line.length && run < length; i++) {
        run += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        valley.push(line[i]);
    }
    let smooth = valley;
    for (let k = 0; k < 3; k++) {
        const out = [smooth[0]];
        for (let i = 0; i < smooth.length - 1; i++) {
            const [a, b] = [smooth[i], smooth[i + 1]];
            out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
        }
        out.push(smooth.at(-1));
        smooth = out;
    }
    const spine = [smooth[0]];
    for (const q of smooth.slice(1)) if (Math.hypot(q[0] - spine.at(-1)[0], q[1] - spine.at(-1)[1]) >= 1.5) spine.push(q);
    // Not too short: a river that is, gets a round little lake
    if (spine.length < 4) {
        const [x, y] = line[0];
        const r = Math.max(2.5, Math.min(width / 2, room(line[0])));
        return Array.from({ length: 16 }, (_, i) => {
            const a = (i / 16) * Math.PI * 2;
            const rr = r * rng.range(0.8, 1.15);
            return [Math.round((x + Math.cos(a) * rr) * 10) / 10, Math.round((y + Math.sin(a) * rr) * 10) / 10];
        });
    }
    const shore = () => [
        { length: rng.range(8, 16), phase: rng.range(0, Math.PI * 2), size: rng.range(0.15, 0.4) },
        { length: rng.range(3, 6), phase: rng.range(0, Math.PI * 2), size: rng.range(0.05, 0.18) },
    ];
    const sides = [shore(), shore()];
    let total = 0;
    const along = spine.map((q, i) => (total += i ? Math.hypot(q[0] - spine[i - 1][0], q[1] - spine[i - 1][1]) : 0));
    const left = [];
    const right = [];
    spine.forEach(([x, y], i) => {
        const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(spine.length - 1, i + 1)]];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [nx, ny] = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
        const t = along[i] / total;
        // Narrow at both ends (a little blunter at the river's end)
        const taper = Math.max(0.12, Math.sin(Math.PI * (0.08 + 0.84 * t)) ** 0.7);
        const allowed = Math.max(1, room([x, y]));
        sides.forEach((waves, side) => {
            const wave = waves.reduce((sum, w) => sum + w.size * Math.sin((2 * Math.PI * along[i]) / w.length + w.phase), 0);
            const half = Math.min(allowed, (width / 2) * taper * Math.max(0.25, 1 + wave + rng.range(-0.06, 0.06)));
            const pt = [x + nx * half * (side ? -1 : 1), y + ny * half * (side ? -1 : 1)];
            (side ? right : left).push([Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10]);
        });
    });
    return [...left, ...right.reverse()];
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
