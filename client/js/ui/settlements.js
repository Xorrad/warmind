/**
 * @file Towns, villages and the roads between them: drawn only (the game
 * knows nothing of them), seeded by the map, so a map always shows the same.
 *
 * Settlements: exactly one per land province: its capital (in the
 * middle, drawn by map.js), or else a town (some) or a village (most),
 * placed inside the province away from its middle (where its units stand)
 * and from the others. Each town and village has a name.
 *
 * Links, in three classes (as on an atlas): highways (red) join the
 * capitals; medium roads (doubled lines) bring the towns into that network;
 * small roads (thin lines) bring in the villages. Each class is a minimum
 * spanning tree of Delaunay neighbours, over places not yet connected.
 *
 * Routes: each link follows the cheapest way over the land (A* on a grid):
 * plains are easy, forests and hills less so, mountains hard; seas, ranges
 * and foreign land are impassable. So roads wind around mountains and keep
 * off ranges. A link is dropped when there is no way, or only a long
 * detour (around a sea). Roads never cross: a new road that reaches one
 * already built stops there (a junction) and joins its network.
 */

import { Delaunay } from 'd3-delaunay';
import { createRng } from '/engine/rng.js';
import { NAME_PARTS } from '/engine/config.js';

/** Chance that a province's settlement is a town (else a village), by terrain. */
const TOWN_CHANCE = { plains: 0.2, city: 0.6, forest: 0.12, hills: 0.12, mountains: 0.06 };
/** Route grid (map units per cell) and the cost of crossing each terrain. */
const CELL = 8;
const COST = { plains: 1, city: 1, forest: 1.7, hills: 2.2, mountains: 5 };
/** A link is dropped when its route is more than this times the straight distance. */
const MAX_DETOUR = 2.2;
/** Highways join capitals across the country: longer detours allowed. */
const MAX_DETOUR_HIGHWAY = 3;

/**
 * @typedef {{ at: [number, number], kind: 'capital'|'town'|'village', province: number, name: string }} Settlement
 * @typedef {{ points: [number, number][], kind: 'highway'|'medium'|'small' }} Road
 */

/**
 * @param {import('/engine/mapgen.js').GameMap} map
 * @returns {{ settlements: Settlement[], roads: Road[] }}
 */
export function settlementsOf(map) {
    const land = map.provinces.filter((p) => p.owner >= 0);
    const grid = costGrid(map);

    // Settlements
    const settlements = [];
    const used = new Set(map.provinces.map((p) => p.name));
    for (const p of land) {
        if (p.isCapital) {
            settlements.push({ at: p.center, kind: 'capital', province: p.id, name: p.name });
            continue;
        }
        const rng = createRng(`${map.seed}:settlements:${p.id}`);
        const kind = rng.next() < (TOWN_CHANCE[p.terrain] ?? 0.12) ? 'town' : 'village';
        settlements.push({ at: spot(p, rng, settlements, grid), kind, province: p.id, name: placeName(rng, used, kind) });
    }

    // Candidate links: Delaunay neighbours, shortest first
    const candidates = (nodes) => {
        if (nodes.length < 2) return [];
        const { halfedges, triangles } = Delaunay.from(nodes.map((s) => s.at));
        const out = [];
        for (let e = 0; e < triangles.length; e++) {
            if (e < halfedges[e]) continue; // each edge once
            const [i, j] = [triangles[e], triangles[e % 3 === 2 ? e - 2 : e + 1]];
            const [a, b] = [nodes[i].at, nodes[j].at];
            out.push({ i, j, length: Math.hypot(b[0] - a[0], b[1] - a[1]) });
        }
        return out.sort((x, y) => x.length - y.length);
    };
    // The network so far: which road is on each grid cell, and which
    // places are connected (each road's network is that of its first place)
    const onCell = new Int32Array(grid.nx * grid.ny).fill(-1);
    const all = new UnionFind(settlements.length);
    const roads = [];
    const roadNode = [];
    const cellCentre = (k) => [((k % grid.nx) + 0.5) * CELL, (Math.floor(k / grid.nx) + 0.5) * CELL];
    /** The point of a road nearest to a point (to join it exactly). */
    const nearestOn = (r, [x, y]) =>
        roads[r].points.reduce((best, q) => (Math.hypot(q[0] - x, q[1] - y) < Math.hypot(best[0] - x, best[1] - y) ? q : best));

    /**
     * Build a road from settlement i towards j. It stops at the first road
     * it meets (joining that network), or starts again from a road of its
     * own network that it runs into; so roads never cross.
     */
    const build = (i, j, kind, maxDetour) => {
        const [a, b] = [settlements[i].at, settlements[j].at];
        const straight = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const cells = route(grid, a, b);
        if (!cells || cells.length * CELL * 0.85 > straight * maxDetour + 4 * CELL) return false;
        let from = { at: a, index: 0, node: i };
        let to = { at: b, index: cells.length - 1, node: j };
        const roadAt = (k) => onCell[k];
        for (let c = 1; c < cells.length - 1; c++) {
            // (a diagonal step between two cells of the same road crosses it)
            const [x0, y0, x1, y1] = [
                cells[c - 1] % grid.nx,
                Math.floor(cells[c - 1] / grid.nx),
                cells[c] % grid.nx,
                Math.floor(cells[c] / grid.nx),
            ];
            let r = roadAt(cells[c]);
            if (r < 0 && x0 !== x1 && y0 !== y1) {
                const [k1, k2] = [y0 * grid.nx + x1, y1 * grid.nx + x0];
                if (roadAt(k1) >= 0 && roadAt(k1) === roadAt(k2)) r = roadAt(k1);
            }
            if (r < 0) continue;
            const network = all.root(roadNode[r]);
            if (network === all.root(i)) {
                // Our own network: start from here instead
                from = { at: nearestOn(r, cellCentre(cells[c])), index: c, node: roadNode[r] };
                continue;
            }
            // Another road: a junction, the road ends here
            to = { at: nearestOn(r, cellCentre(cells[c])), index: c, node: roadNode[r] };
            break;
        }
        if (to.index - from.index < 1) {
            all.join(from.node, to.node);
            return true;
        }
        const piece = cells.slice(from.index, to.index + 1);
        const points = smoothRoute(piece, from.at, to.at, grid.nx);
        const id = roads.length;
        roads.push({ points, kind });
        roadNode.push(from.node);
        for (const k of piece) if (onCell[k] < 0) onCell[k] = id;
        all.join(from.node, to.node);
        return true;
    };
    /** A class of roads: a spanning tree over `nodes` (settlement indices), skipping places already connected. */
    const network = (nodes, kind, maxDetour) => {
        for (const l of candidates(nodes.map((i) => settlements[i]))) {
            const [i, j] = [nodes[l.i], nodes[l.j]];
            if (!all.same(i, j)) build(i, j, kind, maxDetour);
        }
    };
    const indices = (pred) => settlements.flatMap((s, i) => (pred(s) ? [i] : []));
    network(
        indices((s) => s.kind === 'capital'),
        'highway',
        MAX_DETOUR_HIGHWAY,
    );
    network(
        indices((s) => s.kind !== 'village'),
        'medium',
        MAX_DETOUR,
    );
    network(
        indices(() => true),
        'small',
        MAX_DETOUR,
    );
    return { settlements, roads };
}

/** A name for a town or village, in the style of the provinces'. */
function placeName(rng, used, kind) {
    for (let tries = 0; tries < 30; tries++) {
        const name =
            kind === 'village'
                ? rng.pick(NAME_PARTS.start) + rng.pick(NAME_PARTS.end)
                : rng.pick(NAME_PARTS.start) + rng.pick(NAME_PARTS.middle) + rng.pick(NAME_PARTS.end);
        if (!used.has(name)) {
            used.add(name);
            return name;
        }
    }
    return '';
}

/**
 * The cost of crossing each cell of a CELL grid over the map: by terrain;
 * Infinity on seas, ranges and outside the country.
 */
function costGrid(map) {
    const nx = Math.ceil(map.width / CELL);
    const ny = Math.ceil(map.height / CELL);
    const cost = new Float32Array(nx * ny).fill(Infinity);
    // Each cell: the terrain of the province around its centre
    for (const p of map.provinces) {
        if (p.terrain === 'range') continue;
        const xs = p.polygon.map((q) => q[0]);
        const ys = p.polygon.map((q) => q[1]);
        const c = p.terrain === 'sea' ? Infinity : (COST[p.terrain] ?? 1.5);
        for (let gy = Math.max(0, Math.floor(Math.min(...ys) / CELL)); gy <= Math.min(ny - 1, Math.floor(Math.max(...ys) / CELL)); gy++)
            for (
                let gx = Math.max(0, Math.floor(Math.min(...xs) / CELL));
                gx <= Math.min(nx - 1, Math.floor(Math.max(...xs) / CELL));
                gx++
            ) {
                if (inside([(gx + 0.5) * CELL, (gy + 0.5) * CELL], p.polygon)) cost[gy * nx + gx] = c;
            }
    }
    // Ranges: impassable wherever they lie (they are drawn over borders)
    for (const r of map.provinces.filter((p) => p.terrain === 'range')) {
        const xs = r.polygon.map((q) => q[0]);
        const ys = r.polygon.map((q) => q[1]);
        for (
            let gy = Math.max(0, Math.floor(Math.min(...ys) / CELL) - 1);
            gy <= Math.min(ny - 1, Math.floor(Math.max(...ys) / CELL) + 1);
            gy++
        )
            for (
                let gx = Math.max(0, Math.floor(Math.min(...xs) / CELL) - 1);
                gx <= Math.min(nx - 1, Math.floor(Math.max(...xs) / CELL) + 1);
                gx++
            ) {
                const [cx, cy] = [(gx + 0.5) * CELL, (gy + 0.5) * CELL];
                // The cell or its corners in the range: keep a little away from it
                const near = [
                    [cx, cy],
                    [cx - CELL / 2, cy - CELL / 2],
                    [cx + CELL / 2, cy - CELL / 2],
                    [cx - CELL / 2, cy + CELL / 2],
                    [cx + CELL / 2, cy + CELL / 2],
                ].some((pt) => inside(pt, r.polygon));
                if (near) cost[gy * nx + gx] = Infinity;
            }
    }
    return { nx, ny, cost };
}

/**
 * The cheapest route between two points over the grid (A*, 8 directions).
 * @returns {number[]|null} Its cells, from a to b.
 */
function route(grid, a, b) {
    const { nx, ny, cost } = grid;
    const cellOf = ([x, y]) =>
        Math.min(ny - 1, Math.max(0, Math.floor(y / CELL))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / CELL)));
    const start = cellOf(a);
    const goal = cellOf(b);
    if (cost[start] === Infinity || cost[goal] === Infinity) return null;
    const [gx, gy] = [goal % nx, Math.floor(goal / nx)];
    const h = (k) => Math.hypot((k % nx) - gx, Math.floor(k / nx) - gy);
    const best = new Map([[start, 0]]);
    const from = new Map();
    const open = new Heap();
    open.push(start, h(start));
    while (open.size) {
        const k = open.pop();
        if (k === goal) break;
        const [x, y] = [k % nx, Math.floor(k / nx)];
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue;
                const [x2, y2] = [x + dx, y + dy];
                if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
                const n = y2 * nx + x2;
                if (cost[n] === Infinity) continue;
                // Diagonals must not cut a blocked corner
                if (dx && dy && (cost[y * nx + x2] === Infinity || cost[y2 * nx + x] === Infinity)) continue;
                const g = best.get(k) + Math.hypot(dx, dy) * (cost[k] + cost[n]) * 0.5;
                if (g < (best.get(n) ?? Infinity)) {
                    best.set(n, g);
                    from.set(n, k);
                    open.push(n, g + h(n));
                }
            }
    }
    if (!best.has(goal)) return null;
    const cells = [goal];
    while (cells.at(-1) !== start) cells.push(from.get(cells.at(-1)));
    return cells.reverse();
}

/**
 * A route's grid cells as a road: cell centres (every other one) between
 * its exact ends, smoothed, with a slight hand-drawn wobble.
 */
function smoothRoute(cells, a, b, nx) {
    const mid = cells
        .slice(1, -1)
        .filter((_, i) => i % 2 === 1)
        .map((k) => [((k % nx) + 0.5) * CELL, (Math.floor(k / nx) + 0.5) * CELL]);
    const rng = createRng(`${a}|${b}`);
    const wobbly = mid.map(([x, y]) => [x + rng.range(-1.5, 1.5), y + rng.range(-1.5, 1.5)]);
    return chaikin([a, ...wobbly, b], 2).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}

/** Chaikin corner cutting; keeps both ends. */
function chaikin(line, passes) {
    for (let k = 0; k < passes; k++) {
        const out = [line[0]];
        for (let i = 0; i < line.length - 1; i++) {
            const [x0, y0] = line[i];
            const [x1, y1] = line[i + 1];
            out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
        }
        out.push(line.at(-1));
        line = out;
    }
    return line;
}

/** Path data of a road. */
export function roadPath({ points }) {
    const f = (n) => n.toFixed(1);
    return `M${points.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}`;
}

/**
 * Room wanted around a settlement, from the best to the least: distance to
 * the province's border, to its middle (the unit counter) and to the other
 * settlements; then random tries with each.
 */
const ROOM = [
    { edge: 9, middle: 18, apart: 22, tries: 40 },
    { edge: 6, middle: 13, apart: 14, tries: 60 },
    { edge: 3, middle: 8, apart: 8, tries: 80 },
];

/**
 * A place for a province's settlement: inside it, with as much room as
 * possible (ROOM), on a cell a road can reach. Every province gets one: in
 * a tiny province, it may end up in the middle.
 */
function spot(p, rng, placed, grid) {
    const box = boxOf(p.polygon);
    const edge = (pt) => Math.min(...p.polygon.map(([x, y]) => Math.hypot(x - pt[0], y - pt[1])));
    const reachable = ([x, y]) => grid.cost[Math.floor(y / CELL) * grid.nx + Math.floor(x / CELL)] < Infinity;
    const round = (pt) => [Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10];
    for (const room of ROOM)
        for (let attempt = 0; attempt < room.tries; attempt++) {
            const pt = [rng.range(box[0], box[2]), rng.range(box[1], box[3])];
            if (!inside(pt, p.polygon) || edge(pt) < room.edge || !reachable(pt)) continue;
            if (Math.hypot(pt[0] - p.center[0], pt[1] - p.center[1]) < room.middle) continue;
            if (placed.some((s) => Math.hypot(s.at[0] - pt[0], s.at[1] - pt[1]) < room.apart)) continue;
            return round(pt);
        }
    return round(p.center);
}

/** Union-find, with `split` to undo the last join of two sets (for a dropped link). */
class UnionFind {
    constructor(n) {
        this.parent = Array.from({ length: n }, (_, i) => i);
        this.last = null;
    }
    root(i) {
        while (this.parent[i] !== i) i = this.parent[i];
        return i;
    }
    same(i, j) {
        return this.root(i) === this.root(j);
    }
    /** Join the sets of i and j; false if they were joined already. */
    join(i, j) {
        const [a, b] = [this.root(i), this.root(j)];
        if (a === b) return false;
        this.parent[a] = b;
        this.last = a;
        return true;
    }
    /** Undo the last join. */
    split() {
        if (this.last !== null) this.parent[this.last] = this.last;
        this.last = null;
    }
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
