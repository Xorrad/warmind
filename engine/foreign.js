/**
 * @file Foreign lands around the map: a ring of neighbouring provinces,
 * drawn only (no owner, no units, never part of the game). It keeps the
 * fade at the edges of the map sheet on land that does not matter.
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

/** Width of the ring, as a share of the map's smaller side. */
export const RING_SHARE = 0.45;

/**
 * @typedef {object} ForeignCell
 * @property {[number, number][]} polygon In map coordinates (beyond the map's own edges).
 * @property {boolean} sea
 */

/**
 * @param {import('./mapgen.js').GameMap} map
 * @returns {{ ring: number, cells: ForeignCell[] }}
 */
export function foreignRing(map) {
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
    const foreign = [];
    own.forEach((c, i) => c.national || foreign.push({ polygon: polygons[i], sea: c.sea }));
    twins.forEach((t, i) => foreign.push({ polygon: polygons[own.length + i], sea: t.sea }));
    outer.forEach((p, i) => foreign.push({ polygon: polygons[own.length + twins.length + i], sea: seaOf(p) }));
    return { ring, cells: foreign.filter((c) => c.polygon.length >= 3), frontier };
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
