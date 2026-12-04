/**
 * @file Foreign lands around the map: a ring of neighbouring provinces,
 * drawn only (no owner, no units, never part of the game). It keeps the
 * fade at the edges of the map sheet on land that does not matter.
 *
 * The foreign land is shared out between a few neighbouring countries
 * (grown from seeds over the provinces), each with a name and a colour:
 * the map draws their national borders and coasts only. Their towns and
 * roads are in settlements.js, their rivers in rivers.js.
 *
 * They continue the real provinces. Each province on the edge of the map
 * gets a twin beyond it, whose site is its own site reflected across that
 * edge: between two reflected sites, the Voronoi border is the reflection
 * of the real border, so every border reaching the edge carries on into
 * foreign land from the same point. Further out, more provinces of the
 * same size. All borders are jagged like the map's (jaggedCells), and a
 * twin of a sea is sea, so coasts carry on too.
 *
 * Version 2 maps (mapgen.js) have an irregular country: the cells outside
 * its outline are foreign provinces too, with the same jagged borders as
 * the country's own, so both sides fit.
 *
 * Deterministic for a given map (same seed, same foreign lands).
 */

import { Delaunay } from 'd3-delaunay';
import { createRng } from './rng.js';
import { cellSites, jaggedCells } from './mapgen.js';
import { cultureName, namePartsOf } from './cultures.js';

/** Width of the ring, as a share of the map's smaller side. */
export const RING_SHARE = 0.45;

/** Foreign land provinces per neighbouring country (about), and their number. */
const PROVINCES_PER_COUNTRY = 90;
const COUNTRIES = [4, 8];
/** Colours of the neighbouring countries (their border bands, faded like the factions'). */
export const COUNTRY_COLORS = ['#8a6f9e', '#5f8f6f', '#b0784a', '#6a7fae', '#a65a5a', '#8f8a42', '#4f8f9a', '#9a6a80'];

/**
 * @typedef {object} ForeignCell
 * @property {number} id Index in `cells`.
 * @property {[number, number][]} polygon In map coordinates (beyond the map's own edges).
 * @property {[number, number]} center
 * @property {boolean} sea
 * @property {number[]} neighbours Foreign cells sharing a border.
 * @property {boolean} touchesCountry Whether it borders the country.
 * @property {number} country Its neighbouring country (index), -1 at sea.
 *
 * @typedef {object} ForeignCountry
 * @property {string} name
 * @property {string} color
 * @property {[number, number]|null} label Where to write its name (near the country), if anywhere.
 * @property {number} [culture] Version 3 maps: index in GameMap.cultures (that of the map's province nearest it).
 *
 * @typedef {object} ForeignLands
 * @property {number} ring Width of the foreign lands around the map.
 * @property {ForeignCell[]} cells
 * @property {[number, number][][]} frontier Version 1 maps: the jagged frontier along the map's edges.
 * @property {ForeignCountry[]} countries
 * @property {{ national: { line: [number, number][], countries: number[] }[], frontier: { line: [number, number][], country: number }[], coast: [number, number][][] }} borders
 *   Lines between two neighbouring countries (and which), between one and
 *   the country (the frontier, from abroad), and between foreign land and sea.
 */

const cache = new Map();

/**
 * The foreign lands around a map (computed once per map).
 * @param {import('./mapgen.js').GameMap} map
 * @returns {ForeignLands}
 */
export function foreignRing(map) {
    const key = `${map.seed}|${map.version}|${map.width}x${map.height}|${map.provinces.length}`;
    if (!cache.has(key)) {
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        cache.set(key, generateForeign(map));
    }
    return cache.get(key);
}

function generateForeign(map) {
    const { width, height } = map;
    const ring = Math.round(Math.min(width, height) * RING_SHARE);
    const box = [-ring, -ring, width + ring, height + ring];
    const inside = ([x, y]) => x >= 0 && x <= width && y >= 0 && y <= height;

    // The map's own sites: in the country or not (version 2: outside its
    // outline), and whether each is sea (seas were merged into larger
    // provinces: look up the province around the site)
    // (ranges are thin ribbons over borders, not cells: never the province of
    // a site; a bounding box first, to skip most polygons quickly)
    const lookup = map.provinces
        .filter((p) => p.terrain !== 'range')
        .map((p) => {
            const xs = p.polygon.map((q) => q[0]);
            const ys = p.polygon.map((q) => q[1]);
            return { p, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
        });
    const provinceAt = ([x, y]) =>
        lookup.find(({ p, bbox }) => x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3] && pointInPolygon([x, y], p.polygon))?.p;
    const own = cellSites({ seed: map.seed, version: map.version, width, height }).map((site) => {
        const province = provinceAt(site);
        return { site, national: Boolean(province), sea: province?.terrain === 'sea' };
    });
    const spacing = Math.sqrt((width * height) / own.length);
    // Outside the country: sea along its seas, land elsewhere
    for (const c of own) {
        if (c.national) continue;
        let best = null;
        for (const n of own) {
            if (!n.national) continue;
            const d = Math.hypot(n.site[0] - c.site[0], n.site[1] - c.site[1]);
            if (!best || d < best.d) best = { d, sea: n.sea };
        }
        c.sea = Boolean(best && best.d < spacing * 1.6 && best.sea);
    }

    // Twins of the sites near an edge (cells on the edge), reflected across
    // each edge they are near, and across both near a corner
    const twins = [];
    const near = spacing * 1.2;
    for (const { site, sea } of own) {
        const [x, y] = site;
        const xs = [x < near && -x, x > width - near && 2 * width - x].filter((v) => v !== false);
        const ys = [y < near && -y, y > height - near && 2 * height - y].filter((v) => v !== false);
        for (const mx of xs) twins.push({ site: [mx, y], sea });
        for (const my of ys) twins.push({ site: [x, my], sea });
        for (const mx of xs) for (const my of ys) twins.push({ site: [mx, my], sea });
    }

    // Further out: a jittered grid, then relaxed so the provinces are even.
    // A site out there must not be nearer to any point of the map's edge
    // than the map's own sites are, or it would take that point from the
    // twins and a border would not carry on (edge sampled every 4 units).
    const edgePoints = [];
    for (let t = 0; t <= width; t += 4) edgePoints.push([t, 0], [t, height]);
    for (let t = 0; t <= height; t += 4) edgePoints.push([0, t], [width, t]);
    // (only sites near an edge can be the nearest to a point of it)
    const toEdge = ([x, y]) => Math.min(x, y, width - x, height - y);
    const nearEdge = own.filter(({ site }) => toEdge(site) < spacing * 3);
    const reach = edgePoints.map((e) => Math.min(...nearEdge.map(({ site }) => Math.hypot(site[0] - e[0], site[1] - e[1]))));
    const farthestReach = Math.max(...reach) + 2;
    // Distance from a point outside the map to the map's rectangle
    const outside = ([x, y]) => Math.hypot(Math.max(0, -x, x - width), Math.max(0, -y, y - height));
    const clear = (p) =>
        !inside(p) && (outside(p) > farthestReach || edgePoints.every((e, i) => Math.hypot(p[0] - e[0], p[1] - e[1]) > reach[i] + 2));
    const rng = createRng(`${map.seed}:foreign`);
    let outer = [];
    for (let y = box[1] + spacing / 2; y < box[3]; y += spacing) {
        for (let x = box[0] + spacing / 2; x < box[2]; x += spacing) {
            const p = [x + rng.range(-0.35, 0.35) * spacing, y + rng.range(-0.35, 0.35) * spacing];
            if (!clear(p) || twins.some((t) => Math.hypot(t.site[0] - p[0], t.site[1] - p[1]) < spacing * 0.8)) continue;
            outer.push(p);
        }
    }
    const fixed = [...own.map((c) => c.site), ...twins.map((t) => t.site)];
    for (let k = 0; k < 2; k++) {
        const voronoi = Delaunay.from([...fixed, ...outer]).voronoi(box);
        outer = outer.map((p, i) => {
            const c = centroid(voronoi.cellPolygon(fixed.length + i).slice(0, -1));
            return clear(c) ? c : p;
        });
    }

    // All the cells together: the real ones shape their twins
    const sites = [...fixed, ...outer];
    const voronoi = Delaunay.from(sites).voronoi(box);
    const cells = sites.map((_, i) => voronoi.cellPolygon(i)?.slice(0, -1) ?? []);
    // Borders inside the country are the map's own (not drawn from here).
    // Every other border is jagged like the map's: with the same edges and
    // the same jagging as mapgen, the country's borders with foreign cells
    // (version 2) match; between a cell of the map and its twin is the
    // frontier along the rectangle, which version 1 provinces take
    // (withFrontier) so both sides fit
    const isOwn = (i) => i < own.length;
    const national = (i) => isOwn(i) && own[i].national;
    const { polygons, edges } = jaggedCells(cells, sites, (a, b) => national(a) && national(b));
    const onEdge = ([x, y]) => Math.abs(x) < 0.5 || Math.abs(y) < 0.5 || Math.abs(x - width) < 0.5 || Math.abs(y - height) < 0.5;
    const frontier = edges
        .filter((e) => e.cells.length === 2 && e.cells.some(national) && e.cells.some((c) => !isOwn(c)) && onEdge(e.a) && onEdge(e.b))
        .filter((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) > 0.5)
        .map((e) => e.line);

    // A province further out is sea when the nearest twin is
    const seaOf = (p) => {
        let best = null;
        for (const t of twins) {
            const d = Math.hypot(t.site[0] - p[0], t.site[1] - p[1]);
            if (!best || d < best.d) best = { d, sea: t.sea };
        }
        return Boolean(best?.sea);
    };
    // The foreign cells, by site
    const bySite = new Map();
    const cellsOut = [];
    const add = (site, sea) => {
        if (polygons[site].length < 3) return;
        const cell = {
            id: cellsOut.length,
            polygon: polygons[site],
            center: centroid(polygons[site]),
            sea,
            neighbours: [],
            touchesCountry: false,
            country: -1,
        };
        bySite.set(site, cell);
        cellsOut.push(cell);
    };
    own.forEach((c, i) => c.national || add(i, c.sea));
    twins.forEach((t, i) => add(own.length + i, t.sea));
    outer.forEach((p, i) => add(own.length + twins.length + i, seaOf(p)));
    for (const e of edges) {
        if (e.cells.length !== 2) continue;
        const [a, b] = e.cells.map((site) => bySite.get(site));
        if (a && b) {
            a.neighbours.push(b.id);
            b.neighbours.push(a.id);
        } else if (a || b) {
            // A foreign cell and one of the country's
            const other = a ? e.cells[1] : e.cells[0];
            if (national(other)) (a ?? b).touchesCountry = true;
        }
    }
    const countries = shareOut(
        map,
        cellsOut,
        rng,
        spacing,
        own.filter((c) => c.national).map((c) => c.site),
    );

    // Borders drawn: between two countries, and coasts
    const borders = { national: [], frontier: [], coast: [] };
    for (const e of edges) {
        if (e.cells.length !== 2) continue;
        const [a, b] = e.cells.map((site) => bySite.get(site));
        // A foreign province and a land province of the country: the frontier
        if (Boolean(a) !== Boolean(b)) {
            const cell = a ?? b;
            const other = a ? e.cells[1] : e.cells[0];
            if (!cell.sea && national(other) && !own[other].sea)
                borders.frontier.push({ line: e.line, country: cell.country, cell: cell.id });
            continue;
        }
        if (!a || !b || (a.sea && b.sea)) continue;
        if (a.sea !== b.sea) borders.coast.push(e.line);
        else if (a.country !== b.country) borders.national.push({ line: e.line, countries: [a.country, b.country], cells: [a.id, b.id] });
    }
    // (the country's own seas meet foreign land too: coasts)
    const nationalSea = new Set(own.flatMap((c, i) => (c.national && c.sea ? [i] : [])));
    for (const e of edges) {
        if (e.cells.length !== 2) continue;
        const [a, b] = e.cells;
        const cell = bySite.get(a) ?? bySite.get(b);
        const other = bySite.has(a) ? b : a;
        if (cell && !cell.sea && nationalSea.has(other)) borders.coast.push(e.line);
    }
    return { ring, cells: cellsOut, frontier, countries, borders };
}

/**
 * Share the foreign land out between a few countries: seeds spread around
 * the country (farthest apart), each growing over the provinces next to
 * its own, the nearest first, with a little noise for irregular borders.
 * Each gets a name and a colour unlike its neighbours'.
 * @returns {ForeignCountry[]}
 */
function shareOut(map, cells, rng, spacing, nationalSites) {
    const land = cells.filter((c) => !c.sea);
    if (!land.length) return [];
    const count = Math.max(COUNTRIES[0], Math.min(COUNTRIES[1], Math.round(land.length / PROVINCES_PER_COUNTRY)));
    // Seeds: among the provinces bordering the country, farthest apart
    const near = land.filter((c) => c.touchesCountry);
    const pool = near.length >= count ? near : land;
    const seeds = [pool[Math.floor(rng.next() * pool.length)]];
    while (seeds.length < count) {
        let best = null;
        for (const c of pool) {
            const d = Math.min(...seeds.map((s) => Math.hypot(s.center[0] - c.center[0], s.center[1] - c.center[1])));
            if (!best || d > best.d) best = { c, d };
        }
        if (!best || best.d < spacing) break;
        seeds.push(best.c);
    }
    // Grow: nearest first (by centre distance along neighbours), noisy
    const noise = new Map(land.map((c) => [c.id, rng.range(0.8, 1.25)]));
    const dist = new Map();
    const frontier = seeds.map((c, i) => {
        c.country = i;
        dist.set(c.id, 0);
        return [0, c];
    });
    while (frontier.length) {
        frontier.sort((x, y) => x[0] - y[0]);
        const [d, c] = frontier.shift();
        if (d > dist.get(c.id)) continue;
        for (const n of c.neighbours) {
            const m = cells[n];
            if (m.sea) continue;
            const nd = d + Math.hypot(m.center[0] - c.center[0], m.center[1] - c.center[1]) * noise.get(m.id);
            if (nd < (dist.get(m.id) ?? Infinity)) {
                dist.set(m.id, nd);
                m.country = c.country;
                frontier.push([nd, m]);
            }
        }
    }
    // Islands no country reached: the nearest seed's
    for (const c of land)
        if (c.country < 0) {
            let best = 0;
            for (let i = 1; i < seeds.length; i++)
                if (
                    Math.hypot(seeds[i].center[0] - c.center[0], seeds[i].center[1] - c.center[1]) <
                    Math.hypot(seeds[best].center[0] - c.center[0], seeds[best].center[1] - c.center[1])
                )
                    best = i;
            c.country = best;
        }

    // Colours: each its own if there are enough, never a neighbour's
    const touching = seeds.map(() => new Set());
    for (const c of land)
        for (const n of c.neighbours) if (!cells[n].sea && cells[n].country !== c.country) touching[c.country].add(cells[n].country);
    const colours = [];
    for (let i = 0; i < seeds.length; i++) {
        const taken = new Set([...touching[i]].map((j) => colours[j]).filter(Boolean));
        const order = COUNTRY_COLORS.map((_, k) => COUNTRY_COLORS[(i + k) % COUNTRY_COLORS.length]);
        colours.push(order.find((col) => !taken.has(col) && !colours.includes(col)) ?? order.find((col) => !taken.has(col)) ?? order[0]);
    }
    // Cultures (version 3 maps): that of the province of the map nearest
    // each country's seed, as cultures cross borders
    const home = map.provinces.filter((p) => p.culture !== undefined && p.owner >= 0);
    const cultureOf = (seed) =>
        home.length
            ? home.reduce((best, p) =>
                  Math.hypot(p.center[0] - seed.center[0], p.center[1] - seed.center[1]) <
                  Math.hypot(best.center[0] - seed.center[0], best.center[1] - seed.center[1])
                      ? p
                      : best,
              ).culture
            : undefined;
    // Names, unlike the map's, in the country's culture
    const used = new Set([...map.provinces.map((p) => p.name), ...map.factions.map((f) => f.name)]);
    const name = (culture) => cultureName(rng, used, namePartsOf(map, culture), 'country');
    // Label: the middle of its provinces close to the country
    const toCountry = (c) => Math.min(...nationalSites.map(([x, y]) => Math.hypot(x - c.center[0], y - c.center[1])));
    return seeds.map((_, i) => {
        const close = land.filter((c) => c.country === i && toCountry(c) < spacing * 2.6);
        const label = close.length
            ? [close.reduce((s, c) => s + c.center[0], 0) / close.length, close.reduce((s, c) => s + c.center[1], 0) / close.length]
            : null;
        const culture = cultureOf(seeds[i]);
        return { name: name(culture), color: colours[i], label, ...(culture !== undefined ? { culture } : {}) };
    });
}

/**
 * A province of the map with its straight stretches along the map's edge
 * replaced by the jagged frontier (from foreignRing), so it fits the
 * foreign provinces beyond.
 * @param {[number, number][]} polygon
 * @param {[number, number][][]} frontier Jagged lines, each between two points of the map's edge.
 * @param {{ width: number, height: number }} size
 * @returns {[number, number][]}
 */
export function withFrontier(polygon, frontier, { width, height }) {
    const tol = 1;
    // Which side of the map a point is on: 0 top, 1 right, 2 bottom, 3 left (or -1)
    const sides = ([x, y]) =>
        [Math.abs(y) < tol, Math.abs(x - width) < tol, Math.abs(y - height) < tol, Math.abs(x) < tol].flatMap((on, i) => (on ? [i] : []));
    // Position along a side, and a line's two ends
    const along = (side, [x, y]) => (side % 2 === 0 ? x : y);
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
        const p = polygon[i];
        const q = polygon[(i + 1) % polygon.length];
        out.push(p);
        const side = sides(p).find((s) => sides(q).includes(s));
        if (side === undefined) continue;
        const [lo, hi] = [along(side, p), along(side, q)].sort((m, n) => m - n);
        const forward = along(side, q) > along(side, p);
        // The frontier lines on this stretch, from p to q
        const pieces = frontier
            .filter((line) => {
                const [a, b] = [line[0], line.at(-1)];
                return [a, b].every((e) => sides(e).includes(side) && along(side, e) >= lo - tol && along(side, e) <= hi + tol);
            })
            .map((line) => (along(side, line[0]) < along(side, line.at(-1)) === forward ? line : [...line].reverse()))
            .sort((m, n) => (forward ? 1 : -1) * (along(side, m[0]) - along(side, n[0])));
        // Their points between p and q (p is in already, q comes next)
        const isEnd = (pt) => Math.hypot(pt[0] - p[0], pt[1] - p[1]) < tol || Math.hypot(pt[0] - q[0], pt[1] - q[1]) < tol;
        for (const line of pieces) for (const pt of line) if (!isEnd(pt) && !samePoint(out.at(-1), pt)) out.push(pt);
    }
    return out;
}

/** Area-weighted centroid. */
function centroid(poly) {
    let a = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < poly.length; i++) {
        const [x0, y0] = poly[i];
        const [x1, y1] = poly[(i + 1) % poly.length];
        const f = x0 * y1 - x1 * y0;
        a += f;
        cx += (x0 + x1) * f;
        cy += (y0 + y1) * f;
    }
    return a ? [cx / (3 * a), cy / (3 * a)] : poly[0];
}

/** Ray casting. */
export function pointInPolygon([x, y], polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

const samePoint = (a, b) => Boolean(a) && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
