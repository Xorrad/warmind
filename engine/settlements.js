/**
 * @file Towns, villages and the roads between them, seeded by the map, so
 * a map always has the same. Mostly drawn (map.js); the game uses the
 * bridges: where a road crosses a river (see actions.js).
 *
 * Settlements: exactly one per land province: its capital (in the
 * middle, drawn by map.js), or else a town (some) or a village (most),
 * placed inside the province away from its middle (where its units stand)
 * and from the others. Each town and village has a name. Every foreign
 * province has one too (`foreign: true`, province -1), out to the map's
 * edge, linked to the same road network.
 *
 * Links, in three classes (as on an atlas): highways (red) join the
 * capitals; medium roads (two thin lines) bring the towns into that
 * network; small roads (a thin line) bring in the villages. Each class
 * first links its places into one network (Delaunay neighbours, shortest
 * first, skipping places already connected), then adds the links that
 * save a long detour (loops), as real networks have.
 *
 * Routes: each link follows the cheapest way over the land (A* on a grid):
 * plains are easy, forests and hills less so, mountains hard; seas, ranges
 * and foreign land are impassable; existing roads are cheaper, so new
 * links follow them (one road serves several places, with junctions and
 * crossroads, rather than parallel roads). Only the new stretches are
 * drawn: they follow the route's cells (winding with the land), smoothed,
 * with a slight hand-drawn jitter. A link is dropped when there is no
 * way, or only a long detour (around a sea). Crossing a river is costly
 * (a bridge): roads cross where another road already does, and keep to
 * their bank otherwise. Every border a road crosses a river on is bridged.
 */

import { Delaunay } from 'd3-delaunay';
import { createRng } from './rng.js';
import { cultureName, namePartsOf } from './cultures.js';
import { riversOf, borderKey } from './rivers.js';
import { foreignRing } from './foreign.js';

/** Chance that a province's settlement is a town (else a village), by terrain. */
const TOWN_CHANCE = { plains: 0.2, city: 0.6, forest: 0.12, hills: 0.12, mountains: 0.06 };
/** Route grid (map units per cell) and the cost of crossing each terrain. */
const CELL = 8;
const COST = { plains: 1, city: 1, forest: 1.7, hills: 2.2, mountains: 5, foreign: 1.3 };
/** Chance that a foreign province's settlement is a town. */
const FOREIGN_TOWN_CHANCE = 0.3;
/** A link is dropped when its route is more than this times the straight distance. */
const MAX_DETOUR = 2.2;
/** Highways join capitals across the country: longer detours allowed. */
const MAX_DETOUR_HIGHWAY = 3;
/** Routing cost of a cell an existing road already crosses (× its terrain's). */
const ROAD_REUSE = 0.45;
/**
 * Loops: a link is added between two neighbours already connected when the
 * way by road is more than `factor` times the straight distance, for
 * neighbours at most `reach` apart (map units).
 */
const LOOPS = { highway: { factor: 1.6, reach: Infinity }, medium: { factor: 2, reach: 170 }, small: { factor: 1.8, reach: 110 } };
/**
 * Highways: they keep to the country, wind with the land (terrain costs
 * raised to this power: valleys and plains much preferred), and meander
 * (a smooth, seeded cost field, up to this much extra, over waves about
 * MEANDER_WAVE cells long).
 */
const HIGHWAY_TERRAIN = 2;
const MEANDER = 1.6;
const MEANDER_WAVE = 6;
/**
 * And a broad meander, for their overall course: much longer waves (about
 * MEANDER_BROAD_WAVE cells), so a highway swings one way, then the other,
 * over long stretches rather than running straight.
 */
const MEANDER_BROAD = 3.5;
const MEANDER_BROAD_WAVE = 32;
/**
 * Highways go through the towns near their way: a town at most
 * WAYPOINT_REACH map units (and WAYPOINT_SHARE of the highway's length)
 * from the straight line between two capitals, and adding at most
 * WAYPOINT_DETOUR of that length, is a stop on it.
 */
const WAYPOINT_REACH = 80;
const WAYPOINT_SHARE = 0.25;
const WAYPOINT_DETOUR = 0.3;
/** Towns this close to a highway (map units) are linked to it if the way by road is long. */
const HIGHWAY_SPUR = 110;
const HIGHWAY_SPUR_DETOUR = 1.7;
/** A place this close to a road (map units) is on it; one that is not gets a road, with this detour allowed. */
const VISITED = 3;
/**
 * A place no road reaches moves onto a road at most MOVE_REACH map units
 * away (in its province, at least PLACE_APART from other places), or else
 * a small road at most BEND_REACH away bends to go through it.
 */
const MOVE_REACH = 28;
const PLACE_APART = 10;
const BEND_REACH = 70;
/** The margin kept around ranges costs this many times more where it may be crossed. */
const LOOSE_MARGIN = 3;
/** A* heuristic: straight distance × this (1: plain land; above ROAD_REUSE: a little greedy). */
const HEURISTIC = 1;
/** Routing cost of the cells along a river (× their terrain's): roads keep off the banks. */
const RIVER_BANK = 1.8;
/** Routing cost of crossing a river where no road crosses it yet (a new bridge). */
const RIVER_CROSSING = 12;
/** Hand-drawn jitter: largest sideways offset (map units). */
const JITTER = 0.9;

/**
 * @typedef {{ at: [number, number], kind: 'capital'|'town'|'village', province: number, name: string }} Settlement
 * @typedef {{ points: [number, number][], kind: 'highway'|'medium'|'small' }} Road
 */

const cache = new Map();

/**
 * The map's settlements, roads and bridges (computed once per map: owners
 * do not matter). `bridges` holds the borders (borderKey) a road crosses a
 * river on.
 * @param {import('./mapgen.js').GameMap} map
 * @returns {{ settlements: Settlement[], roads: Road[], bridges: Set<string>, isAbroad: (pt: [number, number]) => boolean }}
 */
export function settlementsOf(map) {
    const key = `${map.seed}|${map.version}|${map.width}x${map.height}|${map.provinces.length}`;
    if (!cache.has(key)) {
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        cache.set(key, generateSettlements(map));
    }
    return cache.get(key);
}

/** Whether a road crosses the river between two provinces (a bridge). */
export function bridgeBetween(map, a, b) {
    return settlementsOf(map).bridges.has(borderKey(a, b));
}

function generateSettlements(map) {
    // (land: every province a faction started with; conquests do not change it)
    const land = map.provinces.filter((p) => p.owner >= 0);
    const grid = costGrid(map);

    // Settlements
    const settlements = [];
    // (maps with cultures: not a foreign country's name either; those
    // endings are town endings in some cultures)
    const used = new Set([...map.provinces.map((p) => p.name), ...(map.cultures ? foreignRing(map).countries.map((c) => c.name) : [])]);
    for (const p of land) {
        if (p.isCapital) {
            settlements.push({ at: p.center, kind: 'capital', province: p.id, name: p.name });
            continue;
        }
        const rng = createRng(`${map.seed}:settlements:${p.id}`);
        const kind = rng.next() < (TOWN_CHANCE[p.terrain] ?? 0.12) ? 'town' : 'village';
        settlements.push({
            at: spot(p, rng, settlements, grid),
            kind,
            province: p.id,
            name: placeName(rng, used, kind, namePartsOf(map, p.culture), Boolean(map.cultures)),
        });
    }
    // Abroad: one in each foreign province next to the country
    for (const c of grid.foreignCells) {
        const rng = createRng(`${map.seed}:settlements:foreign:${c.id}`);
        const kind = rng.next() < FOREIGN_TOWN_CHANCE ? 'town' : 'village';
        settlements.push({
            at: spot(c, rng, settlements, grid),
            kind,
            province: -1,
            foreign: true,
            cell: c.id,
            name: placeName(rng, used, kind, namePartsOf(map, foreignRing(map).countries[c.country]?.culture), Boolean(map.cultures)),
        });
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
    // places are connected
    const onCell = new Int32Array(grid.nx * grid.ny).fill(-1);
    const bridges = new Set();
    const all = new UnionFind(settlements.length);
    const roads = [];
    /** A place of each network (to join networks a road runs into). */
    const roadNode = [];
    const { cellOf, cellCentre } = grid;
    /** The point of a road nearest to a point (to join it exactly). */
    const nearestOn = (r, [x, y]) =>
        roads[r].points.reduce((best, q) => (Math.hypot(q[0] - x, q[1] - y) < Math.hypot(best[0] - x, best[1] - y) ? q : best));
    /**
     * The road a step of a route runs on, or next to (within one cell: a
     * route alongside a road joins it rather than running beside it).
     */
    const roadOnStep = (k1) => {
        if (onCell[k1] >= 0) return onCell[k1];
        const [x, y] = [k1 % grid.nx, Math.floor(k1 / grid.nx)];
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                const [x2, y2] = [x + dx, y + dy];
                if (x2 < 0 || y2 < 0 || x2 >= grid.nx || y2 >= grid.ny) continue;
                const r = onCell[y2 * grid.nx + x2];
                if (r >= 0) return r;
            }
        return -1;
    };

    /**
     * Link settlements i and j: route between them (following existing
     * roads where it pays), then draw the stretches no road covers yet,
     * each from its end (a place, or a junction on a road) to the next.
     */
    const build = (i, j, kind, maxDetour, loose = false) => {
        // (j: a place, or a point { at } on a road)
        const [a, b] = [settlements[i].at, typeof j === 'number' ? settlements[j].at : j.at];
        const straight = Math.hypot(b[0] - a[0], b[1] - a[1]);
        // (small roads may squeeze past ranges, through the margin kept around them)
        const cells = route(
            grid,
            a,
            b,
            onCell,
            kind === 'highway' ? { national: true, winding: true } : { loose: loose || kind === 'small' },
        );
        if (!cells || cells.length * CELL * 0.85 > straight * maxDetour + 4 * CELL) return false;
        let start = null; // { at, index } of the stretch being followed
        let lastRoad = -1; // the road the route was last on (or beside)
        const finish = (endAt, endIndex) => {
            const piece = cells.slice(start.index, endIndex + 1);
            // (a stretch from a place to a road right by it may be nothing)
            const line = routeLine(piece, start.at, endAt, grid);
            const length = line.reduce((sum, q, n) => sum + (n ? Math.hypot(q[0] - line[n - 1][0], q[1] - line[n - 1][1]) : 0), 0);
            if (length >= 2) {
                const rng = createRng(`${map.seed}:road:${roads.length}`);
                const points = jitter(smoothRoute(line), rng);
                const id = roads.length;
                roads.push({ points, kind });
                roadNode.push(i);
                for (const k of piece) if (onCell[k] < 0) onCell[k] = id;
                for (let n = 1; n < piece.length; n++) {
                    const crossed = riverCrossed(grid, piece[n - 1], piece[n]);
                    if (crossed) bridges.add(crossed);
                }
            }
            start = null;
        };
        for (let c = 0; c < cells.length; c++) {
            const r = c === 0 ? -1 : roadOnStep(cells[c]);
            if (r >= 0) {
                lastRoad = r;
                all.join(i, roadNode[r]);
                // A stretch reaches a road: a junction
                if (start) finish(nearestOn(r, cellCentre(cells[c])), c);
                continue;
            }
            if (!start) {
                // Setting off, or leaving a road: a junction on it
                start = c === 0 ? { at: a, index: 0 } : { at: nearestOn(lastRoad, cellCentre(cells[c - 1])), index: c - 1 };
            }
        }
        if (start) finish(b, cells.length - 1);
        if (typeof j === 'number') all.join(i, j);
        return true;
    };

    /** Length of the way by road between two places, or Infinity beyond `limit`. */
    const roadDistance = (i, j, limit) => {
        const [from, to] = [cellOf(settlements[i].at), cellOf(typeof j === 'number' ? settlements[j].at : j.at)];
        const { best: dist, stamp } = grid.scratch;
        const run = ++grid.scratch.run;
        dist[from] = 0;
        stamp[from] = run;
        const open = new Heap();
        open.push(from, 0);
        while (open.size) {
            const k = open.pop();
            const d = dist[k];
            if (k === to) return d;
            if (d > limit) break;
            const x = k % grid.nx;
            const y = (k - x) / grid.nx;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const [x2, y2] = [x + dx, y + dy];
                    if ((!dx && !dy) || x2 < 0 || y2 < 0 || x2 >= grid.nx || y2 >= grid.ny) continue;
                    const n = y2 * grid.nx + x2;
                    if (onCell[n] < 0 && n !== to) continue;
                    const nd = d + (dx && dy ? Math.SQRT2 : 1) * CELL;
                    if (stamp[n] !== run || nd < dist[n]) {
                        stamp[n] = run;
                        dist[n] = nd;
                        open.push(n, nd);
                    }
                }
        }
        return Infinity;
    };

    /** A class of roads over `nodes` (settlement indices): connect them, then add loops. */
    /** The country's towns near the straight way from place i to place j, in order along it (highway stops). */
    const towns = settlements.flatMap((st, k) => (st.kind === 'town' && !st.foreign ? [k] : []));
    const stopsBetween = (i, j) => {
        const [a, b] = [settlements[i].at, settlements[j].at];
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const length = Math.hypot(dx, dy);
        const stops = [];
        for (const k of towns) {
            const [px, py] = settlements[k].at;
            const t = ((px - a[0]) * dx + (py - a[1]) * dy) / (length * length);
            if (t <= 0.05 || t >= 0.95) continue;
            const off = Math.abs((px - a[0]) * dy - (py - a[1]) * dx) / length;
            if (off <= Math.min(WAYPOINT_REACH, length * WAYPOINT_SHARE)) stops.push({ k, t });
        }
        stops.sort((u, v) => u.t - v.t);
        // Keep those that lengthen the way little (the nearest to the line first)
        const way = (ks) =>
            ks.reduce(
                (sum, k, n) =>
                    n
                        ? sum +
                          Math.hypot(
                              settlements[k].at[0] - settlements[ks[n - 1]].at[0],
                              settlements[k].at[1] - settlements[ks[n - 1]].at[1],
                          )
                        : 0,
                0,
            );
        let kept = [];
        for (const { k } of stops) {
            const tried = [...kept, k];
            if (way([i, ...tried, j]) <= length * (1 + WAYPOINT_DETOUR)) kept = tried;
        }
        return kept;
    };
    /** Link i and j, through the highway stops between them for a highway. */
    const link = (i, j, kind, maxDetour) => {
        const legs = kind === 'highway' ? [i, ...stopsBetween(i, j), j] : [i, j];
        for (let n = 1; n < legs.length; n++) build(legs[n - 1], legs[n], kind, maxDetour);
    };
    const network = (nodes, kind, maxDetour) => {
        const links = candidates(nodes.map((i) => settlements[i])).map((l) => ({ ...l, i: nodes[l.i], j: nodes[l.j] }));
        for (const { i, j } of links) if (!all.same(i, j)) link(i, j, kind, maxDetour);
        const { factor, reach } = LOOPS[kind];
        for (const { i, j, length } of links) {
            if (length > reach) continue;
            if (roadDistance(i, j, length * factor) > length * factor) link(i, j, kind, maxDetour);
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
    // Towns near a highway get a road to it, when the way round is long
    const highwayPoints = roads.filter((r) => r.kind === 'highway').flatMap((r) => r.points.filter((_, n) => n % 3 === 0));
    for (const i of indices((s) => s.kind === 'town' && !s.foreign)) {
        const at = settlements[i].at;
        let best = null;
        for (const q of highwayPoints) {
            const d = Math.hypot(q[0] - at[0], q[1] - at[1]);
            if (!best || d < best.d) best = { d, q };
        }
        if (!best || best.d > HIGHWAY_SPUR || best.d < 2 * CELL) continue;
        if (roadDistance(i, { at: best.q }, best.d * HIGHWAY_SPUR_DETOUR) > best.d * HIGHWAY_SPUR_DETOUR)
            build(i, { at: best.q }, 'medium', MAX_DETOUR);
    }
    network(
        indices(() => true),
        'small',
        MAX_DETOUR,
    );
    // Every place on a road, without adding links: a place no road reaches
    // moves onto a road passing nearby (in its own province), or else a
    // small road nearby bends to go through it. One far from every road
    // stays as it is (alone on an island, say).
    const SQUARE = 32;
    const filed = new Map();
    const fileRoad = (r, id) =>
        r.points.forEach((q, n) => {
            const k = `${Math.floor(q[0] / SQUARE)},${Math.floor(q[1] / SQUARE)}`;
            if (!filed.has(k)) filed.set(k, []);
            filed.get(k).push({ q, id, n });
        });
    roads.forEach(fileRoad);
    /** Road points within `reach` (map units) of a point, nearest first. */
    const roadsNear = ([x, y], reach, keep = () => true) => {
        const found = [];
        const r = Math.ceil(reach / SQUARE);
        const [i0, j0] = [Math.floor(x / SQUARE), Math.floor(y / SQUARE)];
        for (let i = i0 - r; i <= i0 + r; i++)
            for (let j = j0 - r; j <= j0 + r; j++)
                for (const hit of filed.get(`${i},${j}`) ?? []) {
                    const d = Math.hypot(hit.q[0] - x, hit.q[1] - y);
                    if (d <= reach && keep(hit)) found.push({ ...hit, d });
                }
        return found.sort((u, v) => u.d - v.d);
    };
    const cellsById = new Map(grid.foreignCells.map((c) => [c.id, c]));
    const shapeOf = (st) => (st.foreign ? cellsById.get(st.cell)?.polygon : map.provinces[st.province].polygon);
    const roomy = (pt, i) => settlements.every((o, j) => j === i || Math.hypot(o.at[0] - pt[0], o.at[1] - pt[1]) >= PLACE_APART);
    for (let i = 0; i < settlements.length; i++) {
        const st = settlements[i];
        if (st.kind === 'capital' || roadsNear(st.at, VISITED).length) continue;
        const shape = shapeOf(st);
        // On a road passing nearby, in its own province
        const onto = roadsNear(st.at, MOVE_REACH).find(({ q }) => shape && inside(q, shape) && roomy(q, i));
        if (onto) {
            st.at = [Math.round(onto.q[0] * 10) / 10, Math.round(onto.q[1] * 10) / 10];
            continue;
        }
        // Or a small road nearby bends to go through it
        const near = roadsNear(st.at, BEND_REACH, ({ id }) => roads[id].kind === 'small')[0];
        if (!near) continue;
        const road = roads[near.id];
        const bent = bendThrough(road.points, near.n, st.at, grid, onCell, createRng(`${map.seed}:bend:${i}`));
        if (!bent) continue;
        road.points = bent.points;
        for (const k of bent.cells) {
            if (onCell[k] < 0) onCell[k] = near.id;
        }
        for (let n = 1; n < bent.cells.length; n++) {
            const crossed = riverCrossed(grid, bent.cells[n - 1], bent.cells[n]);
            if (crossed) bridges.add(crossed);
        }
        fileRoad(road, near.id);
    }
    /** Whether a point is abroad (in no province of the map: foreign land or sea, or beyond). */
    const isAbroad = (pt) => grid.province[grid.cellOf(pt)] < 0;
    return { settlements, roads, bridges, isAbroad };
}

/**
 * A name for a town or village, in the local culture. On maps with
 * cultures, a village whose short names are all taken gets a longer one.
 */
function placeName(rng, used, kind, parts, cultured) {
    const name = cultureName(rng, used, parts, kind === 'village' ? 'village' : 'place');
    return name || !cultured ? name : cultureName(rng, used, parts, 'place');
}

/**
 * The cost of crossing each cell of a CELL grid over the country and the
 * foreign provinces bordering it: by terrain; Infinity on seas, ranges and
 * anywhere else. Its origin (ox, oy) may be outside the map.
 */
function costGrid(map) {
    const foreign = foreignRing(map).cells.filter((c) => !c.sea);
    const shapes = [...map.provinces.filter((p) => p.terrain !== 'sea').map((p) => p.polygon), ...foreign.map((c) => c.polygon)];
    const xsAll = shapes.flatMap((poly) => poly.map((q) => q[0]));
    const ysAll = shapes.flatMap((poly) => poly.map((q) => q[1]));
    const ox = Math.floor(Math.min(0, ...xsAll) / CELL) * CELL;
    const oy = Math.floor(Math.min(0, ...ysAll) / CELL) * CELL;
    const nx = Math.ceil((Math.max(map.width, ...xsAll) - ox) / CELL);
    const ny = Math.ceil((Math.max(map.height, ...ysAll) - oy) / CELL);
    const cost = new Float32Array(nx * ny).fill(Infinity);
    const province = new Int32Array(nx * ny).fill(-1);
    const bank = new Uint8Array(nx * ny);
    const gxOf = (x) => Math.floor((x - ox) / CELL);
    const gyOf = (y) => Math.floor((y - oy) / CELL);
    const centreOf = (gx, gy) => [ox + (gx + 0.5) * CELL, oy + (gy + 0.5) * CELL];
    /**
     * Set every cell whose centre is inside a polygon: row by row, between
     * the points where the row's centre line crosses the outline (even-odd).
     */
    const fill = (poly, c, id) =>
        eachCellInside(poly, (k) => {
            cost[k] = c;
            province[k] = id;
        });
    /** Call `visit` with every cell whose centre is inside a polygon. */
    function eachCellInside(poly, visit) {
        let [top, bottom] = [Infinity, -Infinity];
        for (const q of poly) [top, bottom] = [Math.min(top, q[1]), Math.max(bottom, q[1])];
        for (let gy = Math.max(0, gyOf(top)); gy <= Math.min(ny - 1, gyOf(bottom)); gy++) {
            const y = oy + (gy + 0.5) * CELL;
            const crossings = [];
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const [xi, yi] = poly[i];
                const [xj, yj] = poly[j];
                if (yi > y !== yj > y) crossings.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
            }
            crossings.sort((m, n) => m - n);
            for (let k = 0; k + 1 < crossings.length; k += 2) {
                // Cells whose centre x is in [left, right)
                const from = Math.max(0, Math.ceil((crossings[k] - ox) / CELL - 0.5));
                const to = Math.min(nx - 1, Math.ceil((crossings[k + 1] - ox) / CELL - 0.5) - 1);
                for (let gx = from; gx <= to; gx++) visit(gy * nx + gx);
            }
        }
    }
    // Abroad (no province of the map: -1), then the country's provinces
    for (const c of foreign) fill(c.polygon, COST.foreign, -1);
    for (const p of map.provinces) {
        if (p.terrain === 'range') continue;
        fill(p.polygon, p.terrain === 'sea' ? Infinity : (COST[p.terrain] ?? 1.5), p.id);
    }
    // River banks: the cells either side of a river border cost more, so
    // roads cross a river and move on rather than run along it (crossing
    // it again and again)
    const rivers = riversOf(map).borders;
    for (let k = 0; k < nx * ny; k++) {
        const x = k % nx;
        for (const n of [x + 1 < nx ? k + 1 : -1, k + nx < nx * ny ? k + nx : -1]) {
            if (n < 0) continue;
            const [a, b] = [province[k], province[n]];
            if (a < 0 || b < 0 || a === b || !rivers.has(borderKey(a, b))) continue;
            for (const c of [k, n])
                if (cost[c] !== Infinity && !bank[c]) {
                    bank[c] = 1;
                    cost[c] *= RIVER_BANK;
                }
        }
    }
    // Lakes: impassable (water), like the sea
    for (const lake of riversOf(map).lakes) eachCellInside(lake.points, (k) => (cost[k] = Infinity));
    // Ranges: impassable wherever they lie (they are drawn over borders),
    // and one cell around them, to keep a little away
    // (loose: for a place no road reaches otherwise, the margin may be
    // crossed, at LOOSE_MARGIN times the cost; never the range itself)
    const inRange = new Uint8Array(nx * ny);
    for (const r of map.provinces.filter((p) => p.terrain === 'range')) eachCellInside(r.polygon, (k) => (inRange[k] = 1));
    const loose = cost.map((c, k) => (inRange[k] ? Infinity : c));
    for (let k = 0; k < nx * ny; k++) {
        if (!inRange[k]) continue;
        const [x, y] = [k % nx, Math.floor(k / nx)];
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                const [x2, y2] = [x + dx, y + dy];
                if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
                const n = y2 * nx + x2;
                if (!inRange[n] && cost[n] !== Infinity) loose[n] = cost[n] * LOOSE_MARGIN;
                cost[n] = Infinity;
            }
    }
    const cellOf = ([x, y]) => Math.min(ny - 1, Math.max(0, gyOf(y))) * nx + Math.min(nx - 1, Math.max(0, gxOf(x)));
    const cellCentre = (k) => centreOf(k % nx, Math.floor(k / nx));
    // Connected stretches of land (a route between two never exists)
    const areasOf = (costs) => {
        const area = new Int32Array(nx * ny).fill(-1);
        for (let k0 = 0, next = 0; k0 < nx * ny; k0++) {
            if (costs[k0] === Infinity || area[k0] >= 0) continue;
            const stack = [k0];
            area[k0] = next;
            while (stack.length) {
                const k = stack.pop();
                const x = k % nx;
                const y = (k - x) / nx;
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const [x2, y2] = [x + dx, y + dy];
                        if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
                        const n = y2 * nx + x2;
                        if (costs[n] === Infinity || area[n] >= 0) continue;
                        if (dx && dy && (costs[y * nx + x2] === Infinity || costs[y2 * nx + x] === Infinity)) continue;
                        area[n] = next;
                        stack.push(n);
                    }
            }
            next++;
        }
        return area;
    };
    const area = areasOf(cost);
    const looseArea = areasOf(loose);
    // Working arrays for the searches (see route())
    const scratch = { best: new Float64Array(nx * ny), from: new Int32Array(nx * ny), stamp: new Uint32Array(nx * ny), run: 0 };
    return {
        nx,
        ny,
        cost,
        province,
        area,
        loose,
        looseArea,
        rivers: riversOf(map).borders,
        cellOf,
        cellCentre,
        foreignCells: foreign,
        scratch,
        seed: map.seed,
    };
}

/** The river border a step between two cells crosses (its borderKey), or null. */
function riverCrossed(grid, k, n) {
    const [a, b] = [grid.province[k], grid.province[n]];
    if (a < 0 || b < 0 || a === b) return null;
    const key = borderKey(a, b);
    return grid.rivers.has(key) ? key : null;
}

/**
 * The cheapest route between two points over the grid (A*, 8 directions),
 * cells with a road (`onCell`) being cheaper, crossing a river costly
 * unless a road already crosses there.
 * @returns {number[]|null} Its cells, from a to b.
 */
function route(grid, a, b, onCell, { national = false, winding = false, loose = false } = {}) {
    const { nx, ny, scratch } = grid;
    // (highways: their own costs, worked out once per grid; loose: the
    // margin around ranges allowed, see costGrid)
    const base = winding ? highwayCosts(grid) : loose ? grid.loose : grid.cost;
    const areas = loose ? grid.looseArea : grid.area;
    const cost = national
        ? (k) => (grid.province[k] < 0 ? Infinity : onCell[k] >= 0 ? base[k] * ROAD_REUSE : base[k])
        : (k) => (onCell[k] >= 0 ? base[k] * ROAD_REUSE : base[k]);
    const start = grid.cellOf(a);
    const goal = grid.cellOf(b);
    if (cost(start) === Infinity || cost(goal) === Infinity || areas[start] !== areas[goal]) return null;
    const [gx, gy] = [goal % nx, Math.floor(goal / nx)];
    // (the straight distance: a little greedy where roads make it cheaper,
    // which keeps the search small; routes are hardly worse)
    const h = (k) => Math.hypot((k % nx) - gx, Math.floor(k / nx) - gy) * HEURISTIC;
    // (best costs and the way back, in arrays reused from search to search:
    // a cell counts only if its stamp is this search's)
    const { best, from, stamp } = scratch;
    const run = ++scratch.run;
    best[start] = 0;
    stamp[start] = run;
    const open = new Heap();
    open.push(start, h(start));
    while (open.size) {
        const k = open.pop();
        if (k === goal) break;
        const x = k % nx;
        const y = (k - x) / nx;
        const ck = cost(k);
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue;
                const [x2, y2] = [x + dx, y + dy];
                if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
                const n = y2 * nx + x2;
                const cn = cost(n);
                if (cn === Infinity) continue;
                // Diagonals must not cut a blocked corner
                if (dx && dy && (cost(y * nx + x2) === Infinity || cost(y2 * nx + x) === Infinity)) continue;
                const bridge =
                    grid.province[k] !== grid.province[n] && riverCrossed(grid, k, n) && !(onCell[k] >= 0 && onCell[n] >= 0)
                        ? RIVER_CROSSING
                        : 0;
                const g = best[k] + (dx && dy ? Math.SQRT2 : 1) * (ck + cn) * 0.5 + bridge;
                if (stamp[n] !== run || g < best[n]) {
                    stamp[n] = run;
                    best[n] = g;
                    from[n] = k;
                    open.push(n, g + h(n));
                }
            }
    }
    if (stamp[goal] !== run) return null;
    const cells = [goal];
    while (cells.at(-1) !== start) cells.push(from[cells.at(-1)]);
    return cells.reverse();
}

/** Highway costs: terrain costs raised to HIGHWAY_TERRAIN, plus the meander (once per grid). */
function highwayCosts(grid) {
    if (grid.highway) return grid.highway;
    const meander = meanderField(grid);
    const broad = meanderField(grid, MEANDER_BROAD_WAVE);
    grid.highway = grid.cost.map((c, k) =>
        c === Infinity ? Infinity : c ** HIGHWAY_TERRAIN * (1 + MEANDER * meander[k] + MEANDER_BROAD * broad[k] ** 2),
    );
    return grid.highway;
}

/**
 * A smooth seeded field over the grid, 0 to 1 (value noise: random values
 * every MEANDER_WAVE cells, blended between), computed once per grid.
 */
function meanderField(grid, wave = MEANDER_WAVE) {
    grid.meanders ??= new Map();
    if (grid.meanders.has(wave)) return grid.meanders.get(wave);
    const { nx, ny } = grid;
    const rng = createRng(`${grid.seed}:meander${wave === MEANDER_WAVE ? '' : `:${wave}`}`);
    const [lx, ly] = [Math.ceil(nx / wave) + 2, Math.ceil(ny / wave) + 2];
    const knots = Float32Array.from({ length: lx * ly }, () => rng.next());
    const field = new Float32Array(nx * ny);
    const ease = (t) => t * t * (3 - 2 * t);
    for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++) {
            const [u, v] = [x / wave, y / wave];
            const [i, j] = [Math.floor(u), Math.floor(v)];
            const [fu, fv] = [ease(u - i), ease(v - j)];
            const k = (ii, jj) => knots[jj * lx + ii];
            const top = k(i, j) * (1 - fu) + k(i + 1, j) * fu;
            const bottom = k(i, j + 1) * (1 - fu) + k(i + 1, j + 1) * fu;
            field[y * nx + x] = top * (1 - fv) + bottom * fv;
        }
    grid.meanders.set(wave, field);
    return field;
}

/**
 * A road bent to go through a point: its stretch around point n (as long
 * on either side as the point is far from it, at least 12 units) is
 * replaced by a way from one end of that stretch to the point and on to
 * the other end (routed, smoothed, a little jittered). Null when there is
 * no such way, or only a long one.
 * @returns {{ points: [number, number][], cells: number[] } | null}
 */
function bendThrough(points, n, at, grid, onCell, rng) {
    const far = Math.max(12, Math.hypot(points[n][0] - at[0], points[n][1] - at[1]) * 1.2);
    const walk = (step) => {
        let [k, run] = [n, 0];
        while (k + step >= 0 && k + step < points.length && run < far) {
            run += Math.hypot(points[k + step][0] - points[k][0], points[k + step][1] - points[k][1]);
            k += step;
        }
        return k;
    };
    const [a, b] = [walk(-1), walk(1)];
    if (a === b) return null;
    const [from, to] = [points[a], points[b]];
    const there = route(grid, from, at, onCell, { loose: true });
    const back = route(grid, at, to, onCell, { loose: true });
    if (!there || !back) return null;
    const line = [...routeLine(there, from, at, grid), ...routeLine(back, at, to, grid).slice(1)];
    const length = line.reduce((sum, q, k) => sum + (k ? Math.hypot(q[0] - line[k - 1][0], q[1] - line[k - 1][1]) : 0), 0);
    const direct = Math.hypot(at[0] - from[0], at[1] - from[1]) + Math.hypot(to[0] - at[0], to[1] - at[1]);
    if (length > direct * 2 + 16) return null;
    const detour = jitter(smoothRoute(line), rng);
    return { points: [...points.slice(0, a), ...detour, ...points.slice(b + 1)], cells: [...there, ...back] };
}

/** A stretch of route as a polyline: its exact ends, and every other cell centre between. */
function routeLine(cells, a, b, grid) {
    const mid = cells
        .slice(1, -1)
        .filter((_, i) => i % 2 === 1)
        .map(grid.cellCentre);
    return [a, ...mid, b];
}

/** A polyline smoothed (corners rounded), its ends kept, rounded to 0.1. */
function smoothRoute(line) {
    return chaikin(line, 2).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}

/**
 * A slight hand-drawn jitter: the line is resampled every few units and
 * moved sideways by a smooth, seeded wobble (two waves of random length and
 * phase), at most JITTER, fading to nothing at both ends (so junctions
 * stay joined). The overall direction is unchanged.
 */
function jitter(line, rng) {
    const step = 2.5;
    const pts = [line[0]];
    for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
        for (let s = 1; s <= n; s++) pts.push([a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n]);
    }
    const waves = [
        { length: rng.range(14, 24), phase: rng.range(0, 2 * Math.PI), size: 0.65 },
        { length: rng.range(5, 8), phase: rng.range(0, 2 * Math.PI), size: 0.35 },
    ];
    let total = 0;
    const at = pts.map((p, i) => (total += i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0));
    return pts.map(([x, y], i) => {
        const [ax, ay] = pts[Math.max(0, i - 1)];
        const [bx, by] = pts[Math.min(pts.length - 1, i + 1)];
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const fade = Math.min(1, at[i] / 6, (total - at[i]) / 6);
        const d = JITTER * fade * waves.reduce((sum, w) => sum + w.size * Math.sin((2 * Math.PI * at[i]) / w.length + w.phase), 0);
        return [Math.round((x - ((by - ay) / len) * d) * 10) / 10, Math.round((y + ((bx - ax) / len) * d) * 10) / 10];
    });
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
    const reachable = (pt) => grid.cost[grid.cellOf(pt)] < Infinity;
    const round = (pt) => [Math.round(pt[0] * 10) / 10, Math.round(pt[1] * 10) / 10];
    for (const room of ROOM)
        for (let attempt = 0; attempt < room.tries; attempt++) {
            const pt = [rng.range(box[0], box[2]), rng.range(box[1], box[3])];
            if (!inside(pt, p.polygon) || edge(pt) < room.edge || !reachable(pt)) continue;
            if (Math.hypot(pt[0] - p.center[0], pt[1] - p.center[1]) < room.middle) continue;
            if (placed.some((s) => Math.hypot(s.at[0] - pt[0], s.at[1] - pt[1]) < room.apart)) continue;
            return round(pt);
        }
    // No room anywhere: the cell of the province nearest its middle that a
    // road can reach (crossing a range's margin if need be), never under a
    // range (a small province's middle can be)
    let best = null;
    const [k0, k1] = [grid.cellOf([box[0], box[1]]), grid.cellOf([box[2], box[3]])];
    for (let y = Math.floor(k0 / grid.nx); y <= Math.floor(k1 / grid.nx); y++)
        for (let x = k0 % grid.nx; x <= k1 % grid.nx; x++) {
            const k = y * grid.nx + x;
            if (grid.loose[k] === Infinity) continue;
            const c = grid.cellCentre(k);
            if (!inside(c, p.polygon)) continue;
            const d = Math.hypot(c[0] - p.center[0], c[1] - p.center[1]);
            if (!best || d < best.d) best = { d, c };
        }
    return round(best ? best.c : p.center);
}

/** Union-find: which places are connected. */
class UnionFind {
    constructor(n) {
        this.parent = Array.from({ length: n }, (_, i) => i);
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
        return true;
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
