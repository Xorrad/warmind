/**
 * @file SVG map rendering, selection and highlights.
 *
 * This module only draws a GameMap and reports clicks; it never changes
 * game state itself.
 */

import { TERRAINS } from '/engine/config.js';
import { movesLeft, echelonOf, battalionCount } from '/engine/units.js';
import { foreignRing, withFrontier } from '/engine/foreign.js';
import { createRng } from '/engine/rng.js';
import { createMapFrame } from './map-frame.js';
import { settlementsOf } from '/engine/settlements.js';
import { riversOf } from '/engine/rivers.js';
import { t as translate, tn, localName } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Outer share of the foreign lands that fades into the paper. */
const EDGE_FADE_SHARE = 0.3;
/** Grid (map units) of the cells kept clear of terrain icons: roads and settlements. */
const CLEAR_CELL = 5;

/**
 * The cells of a CLEAR_CELL grid taken by roads (sampled along them) and
 * settlements (a small disc around each), as "x,y" keys.
 * @param {ReturnType<typeof settlementsOf>} places
 */
function occupiedCells({ settlements, roads }) {
    const cells = new Set();
    const mark = (x, y) => cells.add(`${Math.floor(x / CLEAR_CELL)},${Math.floor(y / CLEAR_CELL)}`);
    for (const { points } of roads)
        for (let s = 1; s < points.length; s++) {
            const [[ax, ay], [bx, by]] = [points[s - 1], points[s]];
            const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
            for (let i = 0; i <= n; i++) {
                const [x, y] = [ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n];
                for (const [dx, dy] of [
                    [0, 0],
                    [3, 0],
                    [-3, 0],
                    [0, 3],
                    [0, -3],
                ])
                    mark(x + dx, y + dy);
            }
        }
    for (const {
        at: [x, y],
        kind,
    } of settlements) {
        const r = kind === 'village' ? 7 : 10;
        for (let dx = -r; dx <= r; dx += CLEAR_CELL / 2)
            for (let dy = -r; dy <= r; dy += CLEAR_CELL / 2) if (dx * dx + dy * dy <= r * r) mark(x + dx, y + dy);
    }
    return cells;
}

/** Path data of a road (or any polyline). */
function roadPath({ points }) {
    const f = (n) => n.toFixed(1);
    return `M${points.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}`;
}

/** Width of the band of a faction's colour along its borders, and along the country's frontier (map units). */
const BAND = 4.5;
const FRONTIER_BAND = 5;

/**
 * A band along a border, on the side of one province: the border moved
 * by `half` towards the inside of `polygon` (whichever side most of a few
 * test points say), as path data, to be stroked `2 × half` wide.
 * @param {[number, number][]} points The border.
 * @param {[number, number][]} polygon The province on the band's side.
 */
function inwardBand(points, polygon, half) {
    const left = offsetLine(points, half);
    const samples = [0.25, 0.5, 0.75].map((t) => left[Math.min(left.length - 1, Math.floor(t * left.length))]);
    const inside = samples.filter((pt) => inPolygon(pt, polygon)).length;
    return roadPath({ points: inside >= 2 ? left : offsetLine(points, -half) });
}

/** Half the gap between the two lines of a medium road (map units). */
const MEDIUM_ROAD_HALF_GAP = 0.95;

/**
 * A line moved sideways by `d` (to the left of its direction; negative:
 * to the right), each point along the normal of the line there.
 * @param {[number, number][]} points
 */
export function offsetLine(points, d) {
    return points.map(([x, y], i) => {
        const [ax, ay] = points[Math.max(0, i - 1)];
        const [bx, by] = points[Math.min(points.length - 1, i + 1)];
        const len = Math.hypot(bx - ax, by - ay) || 1;
        return [x - ((by - ay) / len) * d, y + ((bx - ax) / len) * d];
    });
}

/** Radius kept clear of roads inside the sign of a town and a capital (map units). */
const SIGN_HOLE = { town: 4.2, capital: 6 };

/** Size of the buckets holes are filed in (map units). */
const HOLE_BUCKET = 16;

/**
 * Circles filed by grid square, to find those near a segment quickly.
 * @param {{ at: [number, number], r: number }[]} holes
 */
export function holeIndex(holes) {
    const buckets = new Map();
    const key = (i, j) => i * 100003 + j;
    for (const h of holes) {
        const [x, y] = h.at;
        for (let i = Math.floor((x - h.r) / HOLE_BUCKET); i <= Math.floor((x + h.r) / HOLE_BUCKET); i++)
            for (let j = Math.floor((y - h.r) / HOLE_BUCKET); j <= Math.floor((y + h.r) / HOLE_BUCKET); j++) {
                const k = key(i, j);
                if (!buckets.has(k)) buckets.set(k, []);
                buckets.get(k).push(h);
            }
    }
    return {
        /** The circles that may touch the box from (x0, y0) to (x1, y1). */
        near(x0, y0, x1, y1) {
            const found = new Set();
            for (let i = Math.floor(Math.min(x0, x1) / HOLE_BUCKET); i <= Math.floor(Math.max(x0, x1) / HOLE_BUCKET); i++)
                for (let j = Math.floor(Math.min(y0, y1) / HOLE_BUCKET); j <= Math.floor(Math.max(y0, y1) / HOLE_BUCKET); j++)
                    for (const h of buckets.get(key(i, j)) ?? []) found.add(h);
            return found;
        },
    };
}

/**
 * A line with the parts inside some circles taken out (exactly, segment by
 * segment): the pieces left, each a polyline.
 * @param {[number, number][]} points
 * @param {{ at: [number, number], r: number }[] | ReturnType<typeof holeIndex>} holes A list, or an index of them (faster, for many lines).
 * @returns {[number, number][][]}
 */
export function cutOut(points, holes) {
    const index = Array.isArray(holes) ? holeIndex(holes) : holes;
    const pieces = [];
    let current = null;
    for (let s = 1; s < points.length; s++) {
        const [p, q] = [points[s - 1], points[s]];
        const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
        const a = dx * dx + dy * dy;
        if (!a) continue; // (a repeated point)
        // Parts of the segment (0..1) inside a hole
        const inside = [];
        for (const { at, r } of index.near(p[0], p[1], q[0], q[1])) {
            const [fx, fy] = [p[0] - at[0], p[1] - at[1]];
            if (Math.min(Math.hypot(fx, fy), Math.hypot(q[0] - at[0], q[1] - at[1])) > r + Math.sqrt(a)) continue;
            const b = 2 * (fx * dx + fy * dy);
            const c = fx * fx + fy * fy - r * r;
            const disc = b * b - 4 * a * c;
            if (disc <= 0) continue;
            const t0 = (-b - Math.sqrt(disc)) / (2 * a);
            const t1 = (-b + Math.sqrt(disc)) / (2 * a);
            if (t1 > 0 && t0 < 1) inside.push([Math.max(0, t0), Math.min(1, t1)]);
        }
        inside.sort((u, v) => u[0] - v[0]);
        const at = (t) => [p[0] + dx * t, p[1] + dy * t];
        // The parts outside every hole, in order
        const outside = [];
        let t = 0;
        for (const [t0, t1] of inside) {
            if (t0 > t) outside.push([t, t0]);
            t = Math.max(t, t1);
        }
        if (t < 1) outside.push([t, 1]);
        if (!outside.length || outside[0][0] > 0) current = null;
        for (const [u, v] of outside) {
            // A part from the segment's start goes on with the previous piece
            if (u === 0 && current) current.push(at(v));
            else pieces.push((current = [at(u), at(v)]));
            if (v < 1) current = null;
        }
    }
    return pieces.filter((piece) => piece.length >= 2);
}

/**
 * Roads: one element each (skipped out of view), none inside the sign of a
 * town or a capital (its inside shows the land).
 */
function roadLayer(roads, settlements, isAbroad = () => false) {
    const layer = el('g', { class: 'roads' });
    const holes = holeIndex(settlements.filter((s) => SIGN_HOLE[s.kind]).map((s) => ({ at: s.at, r: SIGN_HOLE[s.kind] })));
    const path = (points) =>
        cutOut(points, holes)
            .map((piece) => roadPath({ points: piece }))
            .join('');
    // Small roads first (a thin line), then medium (two thin parallel lines,
    // the land showing between them), highways (red) over them; the
    // stretches abroad fainter (.abroad)
    const draw = (kind, points) => {
        for (const { points: run, abroad } of splitAbroad(points, isAbroad)) {
            const d =
                kind === 'medium'
                    ? [MEDIUM_ROAD_HALF_GAP, -MEDIUM_ROAD_HALF_GAP].map((gap) => path(offsetLine(run, gap))).join('')
                    : path(run);
            if (d) layer.append(el('path', { class: `road-${kind}${abroad ? ' abroad' : ''}`, d, 'data-kind': kind }));
        }
    };
    for (const kind of ['small', 'medium', 'highway']) for (const r of roads) if (r.kind === kind) draw(kind, r.points);
    return layer;
}

/**
 * A line in runs at home and abroad (each run sharing its end point with
 * the next, so they join).
 * @returns {{ points: [number, number][], abroad: boolean }[]}
 */
export function splitAbroad(points, isAbroad) {
    const runs = [];
    for (const pt of points) {
        const abroad = isAbroad(pt);
        const last = runs.at(-1);
        if (last && last.abroad === abroad) last.points.push(pt);
        else runs.push({ points: last ? [last.points.at(-1), pt] : [pt], abroad });
    }
    return runs.filter((r) => r.points.length >= 2);
}

/**
 * Towns (a hollow black circle) and villages (a black dot), with their
 * names: shown from a zoom level up (classes set by map-frame.js). Capitals
 * are marked and named by the map view (markerLayer).
 */
function settlementLayer(settlements, roads = [], blocked = []) {
    const layer = el('g', { class: 'settlements' });
    const names = el('g', { class: 'place-names' });
    for (const {
        at: [x, y],
        kind,
        foreign,
    } of settlements) {
        if (kind === 'capital') continue;
        // As on an atlas: a town is a hollow circle, a village a dot (fainter abroad)
        const cls = `${kind}${foreign ? ' abroad' : ''}`;
        if (kind === 'town') layer.append(el('circle', { class: cls, cx: x, cy: y, r: 3.1 }));
        else layer.append(el('circle', { class: cls, cx: x, cy: y, r: 1.5 }));
    }
    for (const { kind, name, spot, foreign } of placeLabels(settlements, roads, blocked)) {
        const label = el('text', {
            class: `place-name ${kind}-name${foreign ? ' abroad' : ''}`,
            x: spot.x.toFixed(1),
            y: spot.y.toFixed(1),
            'text-anchor': spot.anchor,
        });
        label.textContent = name;
        names.append(label);
    }
    layer.append(names);
    return layer;
}

/**
 * Size of town and village names (map units, see .town-name and
 * .village-name): font size, width per letter, and the sign's radius.
 */
const LABEL = { town: { size: 7, letter: 4.9, sign: 3.1 }, village: { size: 5.5, letter: 3.3, sign: 1.5 } };

/**
 * Where to write each town's and village's name: of eight places around
 * its sign (right first, as on an atlas), the one its text box crosses the
 * fewest roads, signs and names already placed (towns first). Capitals
 * are named elsewhere (markerLayer).
 * @returns {{ at: [number, number], kind: string, name: string, spot: { x: number, y: number, anchor: string } }[]}
 */
export function placeLabels(settlements, roads, blocked = []) {
    // (areas a name must not lie on: ranges, lakes, as polygons)
    const areas = blocked.map((poly) => {
        const xs = poly.map((q) => q[0]);
        const ys = poly.map((q) => q[1]);
        return { poly, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
    });
    const onBlocked = ([x, y]) =>
        areas.some(({ poly, box }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && inPolygon([x, y], poly));
    // Obstacles filed by square: road points (dense: every few units) and signs
    const SQUARE = 8;
    const filed = new Map();
    const file = (x, y, what) => {
        const k = `${Math.floor(x / SQUARE)},${Math.floor(y / SQUARE)}`;
        if (!filed.has(k)) filed.set(k, []);
        filed.get(k).push([x, y, what]);
    };
    for (const r of roads) for (const [x, y] of r.points) file(x, y, 'road');
    for (const st of settlements) file(st.at[0], st.at[1], 'sign');
    const placed = [];
    /** How much a box [x0, y0, x1, y1] is in the way. */
    const clash = ([x0, y0, x1, y1], self) => {
        let n = 0;
        for (let i = Math.floor(x0 / SQUARE); i <= Math.floor(x1 / SQUARE); i++)
            for (let j = Math.floor(y0 / SQUARE); j <= Math.floor(y1 / SQUARE); j++)
                for (const [x, y, what] of filed.get(`${i},${j}`) ?? [])
                    if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && !(what === 'sign' && x === self[0] && y === self[1]))
                        n += what === 'road' ? 1 : 4;
        for (const [a0, b0, a1, b1] of placed) if (a0 < x1 && a1 > x0 && b0 < y1 && b1 > y0) n += 8;
        // On a range or a lake: a sample of the box's points
        for (const u of [0, 0.25, 0.5, 0.75, 1])
            for (const v of [0, 0.5, 1]) if (onBlocked([x0 + (x1 - x0) * u, y0 + (y1 - y0) * v])) n += 20;
        return n;
    };
    const out = [];
    const order = [...settlements.filter((st) => st.kind === 'town'), ...settlements.filter((st) => st.kind === 'village')];
    for (const st of order) {
        if (!st.name) continue;
        const { size, letter, sign } = LABEL[st.kind];
        const [x, y] = st.at;
        const [w, gap] = [st.name.length * letter, sign + 2];
        // (baseline: the text's box goes from 0.75 size above it to 0.25 below)
        const spots = [
            { x: x + gap, y: y + size * 0.3, anchor: 'start' },
            { x: x - gap, y: y + size * 0.3, anchor: 'end' },
            { x: x + gap * 0.7, y: y - gap * 0.7, anchor: 'start' },
            { x: x + gap * 0.7, y: y + gap * 0.7 + size * 0.75, anchor: 'start' },
            { x: x - gap * 0.7, y: y - gap * 0.7, anchor: 'end' },
            { x: x - gap * 0.7, y: y + gap * 0.7 + size * 0.75, anchor: 'end' },
            { x, y: y - gap, anchor: 'middle' },
            { x, y: y + gap + size * 0.75, anchor: 'middle' },
        ];
        let best = null;
        spots.forEach((spot, rank) => {
            const left = spot.anchor === 'start' ? spot.x : spot.anchor === 'end' ? spot.x - w : spot.x - w / 2;
            const box = [left - 0.5, spot.y - size * 0.75 - 0.5, left + w + 0.5, spot.y + size * 0.25 + 0.5];
            const score = clash(box, st.at) * 10 + rank;
            if (!best || score < best.score) best = { score, spot, box };
        });
        placed.push(best.box);
        out.push({ at: st.at, kind: st.kind, name: st.name, foreign: Boolean(st.foreign), spot: best.spot });
    }
    return out;
}

/** Every sea, in the country and around it: one light blue. */
const SEA = '#b7d2dc';
/** Mountain ranges: a soft brown, like the relief shading of an atlas. */
const RANGE = '#d3c3a1';
/** Mountain ranges in the political view: grey, crossed out in black (see rangeCross). */
const RANGE_CROSS = { ground: '#a19e98', ink: '#000' };
/** Colour of foreign land: the plain cream of an atlas's other countries. */
const FOREIGN_LAND = '#ece2c8';
/** Id of the group holding the whole map (there is one map per page). */
const CONTENT_ID = 'map-content';

/**
 * @typedef {'political'|'terrain'|'culture'} MapMode
 */

/**
 * Create a map view inside a container element.
 * @param {HTMLElement} container
 * @param {{
 *   onSelect?: (province: import('/engine/mapgen.js').Province|null) => void,
 *   onUnitClick?: (unitId: number, event: MouseEvent) => void,
 * }} [callbacks]
 */
export function createMapView(container, { onSelect, onUnitClick } = {}) {
    /** @type {import('/engine/mapgen.js').GameMap|null} */
    let map = null;
    /** @type {MapMode} */
    let mode = 'political';
    let selectedId = null;
    /** @type {Map<number, SVGPathElement>} */
    const paths = new Map();
    /** Outline of each province as drawn (with the frontier). */
    const outlinesById = new Map();
    /** Mountain icons of each range's path. */
    const mountainsOf = new Map();
    let borderLayer = el('g', { class: 'borders' });
    let bandLayer = el('g', { class: 'bands' });
    let nameLayer = el('g', { class: 'faction-names' });
    /** Culture names, written the first time the culture view shows (null once written). */
    let cultureLayer = el('g', { class: 'culture-names' });
    let writeCultures = null;
    /** Foreign land provinces, with their country's culture (for the culture view). */
    let foreignLand = [];

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    container.replaceChildren(svg);
    // The sheet around the map: size, zoom, magnifying glass, compass and
    // ruler. The glass shows the group holding the whole map (CONTENT_ID).
    const frame = createMapFrame(container, svg, CONTENT_ID);
    let unitLayer = el('g', { class: 'units' });
    let targetLayer = el('g', { class: 'targets' });
    let effectLayer = el('g', { class: 'effects' });
    /** The arrows of the attack the pointer is over (see probe). */
    let probeLayer = el('g', { class: 'probe' });
    /** For each province the selection can move to, relocate to or attack: where from, in whose colour. */
    let attackFrom = new Map();
    /** Animations over the units (battles, floating losses, gains). */
    let fxLayer = el('g', { class: 'fx' });
    /** Where each unit's counter stands (map units), to slide it when it moves. */
    let placed = new Map();
    /** And in which province (for the arrow of a move). */
    let provinceOf = new Map();
    let focusTimer = null;
    /** The veil over the hovered province (see shade). */
    const hoverShade = el('path', { class: 'hover-shade' });
    /** Draws the terrain icons, until the terrain view first needs them (null once drawn). */
    let drawIcons = null;
    /** Each province's town, village or capital (for the tooltip). */
    let placeOf = new Map();
    /** The units on the map (for the tooltip). */
    let unitsShown = [];
    /** @type {import('/engine/recruit.js').Training[]} */
    let trainingShown = [];
    /** The units cut off from supply (encirclement.js), marked on the map and in the tooltip. */
    let encircledShown = new Set();

    // Terrain view toggle, with the zoom buttons
    const terrainToggle = document.createElement('button');
    terrainToggle.type = 'button';
    terrainToggle.className = 'map-terrain-toggle';
    terrainToggle.title = translate('Terrain view');
    terrainToggle.setAttribute('aria-label', translate('Terrain view'));
    terrainToggle.setAttribute('aria-pressed', 'false');
    terrainToggle.append(terrainIcon());
    terrainToggle.addEventListener('click', () => setMode(mode === 'terrain' ? 'political' : 'terrain'));
    // Culture view toggle (maps with cultures only)
    const cultureToggle = document.createElement('button');
    cultureToggle.type = 'button';
    cultureToggle.className = 'map-terrain-toggle map-culture-toggle';
    cultureToggle.title = translate('Culture view');
    cultureToggle.setAttribute('aria-label', translate('Culture view'));
    cultureToggle.setAttribute('aria-pressed', 'false');
    cultureToggle.hidden = true;
    cultureToggle.append(cultureIcon());
    cultureToggle.addEventListener('click', () => setMode(mode === 'culture' ? 'political' : 'culture'));
    (container.querySelector('.map-zoom') ?? container).prepend(cultureToggle, terrainToggle);

    // Tooltip on hover (mouse only: touch has the province card)
    const tooltip = document.createElement('div');
    tooltip.className = 'map-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.hidden = true;
    container.append(tooltip);
    let tooltipId = null;
    const hideTooltip = () => {
        // (only when shown: setting `hidden` again repaints the map, see map-frame.js)
        if (!tooltip.hidden) tooltip.hidden = true;
        tooltipId = null;
        shade(null);
    };
    /** Veil the hovered province (or none): the one shape's outline moves to it. */
    let shaded = null;
    function shade(id) {
        if (id === shaded) return;
        shaded = id;
        probe(id);
        if (id === null || !paths.has(id)) hoverShade.removeAttribute('d');
        else hoverShade.setAttribute('d', paths.get(id).getAttribute('d'));
    }
    svg.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse' || !map || container.classList.contains('panning') || e.buttons) return hideTooltip();
        const counter = e.target.closest?.('[data-unit-id]');
        const unit = counter && unitsShown.find((u) => u.id === Number(counter.dataset.unitId));
        const id = unit ? unit.province : provinceAt(e.target);
        if (id === null || !map.provinces[id] || map.provinces[id].terrain === 'range') return hideTooltip();
        if (id !== tooltipId) {
            tooltipId = id;
            shade(map.provinces[id].terrain === 'sea' ? null : id);
            tooltip.replaceChildren(...tooltipContent(map, map.provinces[id], placeOf.get(id), unitsShown, trainingShown, encircledShown));
            // (none over an attack being considered: its arrows show instead)
            tooltip.hidden = attackFrom.get(id)?.kind === 'attack';
        }
        // Next to the pointer, kept inside the map
        const box = container.getBoundingClientRect();
        const [w, h] = [tooltip.offsetWidth, tooltip.offsetHeight];
        let x = e.clientX - box.left + 16;
        let y = e.clientY - box.top + 18;
        if (x + w > box.width - 8) x = e.clientX - box.left - w - 12;
        if (y + h > box.height - 8) y = e.clientY - box.top - h - 12;
        tooltip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
    });
    /** The province under the pointer: a shape's, or a training counter's town. */
    function provinceAt(target) {
        const id = target.closest?.('[data-province]')?.dataset.province ?? target.dataset?.id;
        return id === undefined ? null : Number(id);
    }
    svg.addEventListener('pointerleave', hideTooltip);
    svg.addEventListener('pointerdown', hideTooltip);

    svg.addEventListener('click', (e) => {
        const counter = e.target.closest?.('[data-unit-id]');
        if (counter) {
            onUnitClick?.(Number(counter.dataset.unitId), e);
            return;
        }
        const id = provinceAt(e.target);
        // Clicking the selected province again deselects it; a mountain
        // range is not a place: clicking one deselects too
        select(id === selectedId || map?.provinces[id]?.terrain === 'range' ? null : id);
    });
    // So does clicking the table around the map
    container.parentElement.addEventListener('click', (e) => {
        if (e.target === e.currentTarget && selectedId !== null) select(null);
    });

    function fillFor(province) {
        const terrain = TERRAINS[province.terrain];
        // Impassable provinces have no owner: always show their terrain
        // All seas are the same light blue (here and around the country)
        if (province.terrain === 'sea') return SEA;
        // Culture view: the culture's colour, as muted
        if (mode === 'culture' && terrain.passable) return atlasInk(map.cultures[province.culture].color);
        // Political view: the flat, muted colours of a printed atlas
        if (mode !== 'terrain' && terrain.passable) return atlasInk(map.factions[province.owner].color);
        // Ranges: hatched in the political view, peaks in the terrain view
        if (province.terrain === 'range') return mode === 'terrain' ? RANGE : `url(#${CONTENT_ID}-range-cross)`;
        return paleInk(terrain.color);
    }

    /** Draw (or redraw) the whole map. */
    function render(newMap) {
        map = newMap;
        selectedId = null;
        paths.clear();
        // Foreign lands around the map (drawn only), so the fade at the
        // edges of the sheet falls on them rather than on the map
        const foreign = foreignRing(map);
        // The view stays on the country: its extent (the whole rectangle in
        // version 1, its irregular outline's box in version 2)
        const xs = map.provinces.flatMap((p) => p.polygon.map((pt) => pt[0]));
        const ys = map.provinces.flatMap((p) => p.polygon.map((pt) => pt[1]));
        const country = {
            x: Math.min(...xs),
            y: Math.min(...ys),
            width: Math.max(...xs) - Math.min(...xs),
            height: Math.max(...ys) - Math.min(...ys),
        };
        // (the view may go over the solid part of the foreign lands, not
        // their outer strip, which fades into the paper)
        frame.setMap(map, foreign.ring * (1 - EDGE_FADE_SHARE), country);

        const provinceLayer = el('g', { class: 'provinces' });
        const waveLayer = el('g', { class: 'waves' });
        const iconLayer = el('g', { class: 'icons' });
        // Towns, villages and roads; terrain icons keep clear of them
        const places = settlementsOf(map);
        placeOf = new Map(places.settlements.map((s) => [s.province, s]));
        hideTooltip();
        const shapes = [];
        const ranges = [];
        outlinesById.clear();
        mountainsOf.clear();
        // Overlays (mountain ranges) lie on top of the borders they follow
        const overlayLayer = el('g', { class: 'overlays' });
        const markerLayer = el('g', { class: 'markers' });

        for (const p of map.provinces) {
            const terrain = TERRAINS[p.terrain];
            // On the map's edge, the jagged frontier with the foreign lands
            // (ranges: their edge roughened, inwards only; see roughOutline)
            const shape =
                p.terrain === 'range'
                    ? roughOutline(p.polygon, `${map.seed}:rough:${p.id}`)
                    : withFrontier(p.polygon, foreign.frontier, map);
            outlinesById.set(p.id, shape);
            const path = el('path', {
                class: `province terrain-${p.terrain}${terrain.passable ? '' : ' impassable'}`,
                d: `M${shape.map((pt) => pt.join(',')).join('L')}Z`,
                'data-id': p.id,
                fill: fillFor(p),
            });
            paths.set(p.id, path);
            if (p.terrain === 'range') {
                // Mountain ranges: no outline, hand-drawn peaks (drawn with
                // the terrain icons, see drawIcons)
                const icons = el('g', { class: 'mountains' });
                ranges.push([p, icons]);
                // (and a dark outline, shown in the political view)
                overlayLayer.append(path, icons, el('path', { class: 'range-edge', d: path.getAttribute('d') }));
                // Kept over the range, even when it is brought to the front
                mountainsOf.set(path, icons);
            } else provinceLayer.append(path);
            shapes.push([p, shape]);
            // Seas: a faint texture of waves
            if (p.terrain === 'sea') waveLayer.append(waveTexture(path.getAttribute('d')));

            if (p.isCapital) {
                // A faction's capital: a hollow black star
                markerLayer.append(el('path', { class: 'capital-star', d: starPath(p.center, 8) }));
                const label = el('text', { class: 'province-label', x: p.center[0], y: p.center[1] - 16 });
                label.textContent = p.name;
                markerLayer.append(label);
            }
        }
        overlayLayer.append(...lakeShapes(riversOf(map).lakes, places.isAbroad));
        targetLayer = el('g', { class: 'targets' });
        effectLayer = el('g', { class: 'effects' });
        probeLayer = el('g', { class: 'probe' });
        attackFrom = new Map();
        unitLayer = el('g', { class: 'units' });
        fxLayer = el('g', { class: 'fx' });
        placed = new Map();
        provinceOf = new Map();
        const fade = edgeFade(map, foreign.ring);
        const content = el('g', { id: CONTENT_ID });
        borderLayer = el('g', { class: 'borders' });
        bandLayer = el('g', { class: 'bands' });
        nameLayer = el('g', { class: 'faction-names' });
        drawBorders();
        // Culture names: written when the culture view first shows
        cultureLayer = el('g', { class: 'culture-names' });
        writeCultures = map.cultures
            ? () => {
                  writeCultures = null;
                  const groups = map.cultures.map((c) => ({
                      name: c.name,
                      color: c.color,
                      provinces: map.provinces.filter((p) => p.owner >= 0 && p.culture === c.id),
                  }));
                  cultureLayer.replaceChildren(...regionNames(groups, outlinesById, 'culture-name'));
              }
            : null;
        const foreignDrawn = foreignLayer(foreign);
        foreignLand = [...foreignDrawn.querySelectorAll('.foreign-land')].map((path, i) => ({
            path,
            culture: foreign.countries[foreign.cells.filter((c) => !c.sea)[i].country]?.culture,
        }));
        content.append(
            foreignDrawn,
            provinceLayer,
            hoverShade,
            waveLayer,
            graticule(map, foreign.ring),
            waterLayer(riversOf(map), places.isAbroad),
            bandLayer,
            borderLayer,
            roadLayer(places.roads, places.settlements, places.isAbroad),
            iconLayer,
            overlayLayer,
            settlementLayer(places.settlements, places.roads, [
                ...map.provinces.filter((q) => q.terrain === 'range').map((q) => q.polygon),
                ...riversOf(map).lakes.map((l) => l.points),
            ]),
            seaNames(
                map,
                foreign.cells.filter((c) => c.sea),
            ),
            nameLayer,
            cultureLayer,
            markerLayer,
            targetLayer,
            effectLayer,
            unitLayer,
            probeLayer,
            fxLayer,
            fade.overlay,
        );
        fade.defs.append(wavePattern(), rangeCross(), ...woodDefs());
        // Terrain icons (trees, mountains, hills, grass), fading out towards
        // the edges, clear of roads and settlements: only seen in the
        // terrain view, so drawn the first time it shows (they take time)
        drawIcons = () => {
            drawIcons = null;
            const occupied = occupiedCells(places);
            const isClear = ([x, y]) => !occupied.has(`${Math.floor(x / CLEAR_CELL)},${Math.floor(y / CLEAR_CELL)}`);
            for (const [p, shape] of shapes) {
                const icons = terrainIcons(p, shape, map, isClear);
                if (icons) iconLayer.append(icons);
            }
            for (const [p, group] of ranges) group.replaceChildren(...mountainIcons(p, map.seed).childNodes);
        };
        // (a map without cultures has no culture view)
        cultureToggle.hidden = !map.cultures;
        if (mode === 'culture' && !map.cultures) mode = 'political';
        svg.replaceChildren(fade.defs, content);
        showMode();
        onSelect?.(null);
    }

    /**
     * Draw unit counters: a box in the owner's colour with the unit size and
     * a strength bar, side by side when several share a province. Battalions
     * in training show after them: a faded, dashed counter per faction with
     * how many arrive tomorrow.
     * @param {import('/engine/units.js').Unit[]} units
     * Units in `motion` slide from where they stood, through the centres of
     * the provinces on their way (its last one is where they stand now).
     * `replay`: drawn by a replay holding the map (see hold). Returns the slides.
     * `encircled`: ids of the units cut off from supply (ringed in red).
     * @param {{ selectedIds?: number[], candidates?: number[], training?: import('/engine/recruit.js').Training[], motion?: Map<number, number[]>, encircled?: Set<number>, replay?: boolean }} [state]
     * @returns {Animation[]}
     */
    function renderUnits(
        units,
        { selectedIds = [], candidates = [], training = [], motion = new Map(), encircled = new Set(), replay = false } = {},
    ) {
        // (while a replay holds the map, only its own drawing shows)
        if (!map || (held && !replay)) return [];
        unitsShown = units;
        trainingShown = training;
        encircledShown = encircled;
        tooltipId = null; // (its troops may have changed)
        const byProvince = new Map();
        for (const u of units) byProvince.set(u.province, [...(byProvince.get(u.province) ?? []), u]);
        // Battalions in training: one counter per faction and province
        const recruits = new Map();
        for (const x of training) {
            const key = `${x.province}:${x.faction}`;
            recruits.set(key, { ...x, count: (recruits.get(key)?.count ?? 0) + 1 });
        }
        for (const r of recruits.values()) byProvince.set(r.province, [...(byProvince.get(r.province) ?? []), { training: r }]);
        const counters = [];
        for (const [provinceId, here] of byProvince) {
            const p = map.provinces[provinceId];
            // Below the capital marker, centred on the province otherwise
            const [cx, cy] = [p.center[0], p.center[1] + (p.isCapital ? 18 : 0)];
            // On the rows that stick out of the province the least (one row
            // if it fits), under the capital marker, centred otherwise
            const spots = counterSpots(p, here.length, cx, cy);
            here.forEach((u, i) => {
                const [x, y] = spots[i];
                if (u.training) {
                    counters.push(trainingCounter(u.training, x, y));
                    return;
                }
                const classes = [
                    'unit',
                    selectedIds.includes(u.id) && 'selected',
                    candidates.includes(u.id) && 'candidate',
                    !movesLeft(u) && 'spent',
                    encircled.has(u.id) && 'encircled',
                ]
                    .filter(Boolean)
                    .join(' ');
                const echelon = echelonOf(u);
                const count = battalionCount(u);
                const color = map.factions[u.faction].color;
                const g = el('g', {
                    class: classes,
                    transform: `translate(${x},${y})`,
                    'data-unit-id': u.id,
                    'data-x': x,
                    'data-y': y,
                    'aria-label': `${localName(u.name)} (${translate(map.factions[u.faction].name)}): ${tn(count, '{n} battalion', '{n} battalions')}, ${translate('strength {n}%', { n: u.strength })}${movesLeft(u) ? '' : `, ${translate('already moved today')}`}${encircled.has(u.id) ? `, ${translate('encircled')}` : ''}`,
                });
                // A NATO unit symbol: the frame in the faction's colour with
                // the infantry cross, its echelon above (II to XXXX, by its
                // battalions) and its strength in a bar under it
                const mark = el('text', { class: 'unit-echelon', x: 0, y: -12.5 });
                mark.textContent = echelon.mark;
                g.append(
                    el('rect', { class: 'unit-box', x: -13, y: -9, width: 26, height: 18, fill: color }),
                    el('path', { class: 'unit-cross', d: 'M-13,-9L13,9M13,-9L-13,9' }),
                    mark,
                    el('rect', { class: 'unit-bar-bg', x: -13, y: 10.5, width: 26, height: 2.5 }),
                    el('rect', { class: 'unit-bar', x: -13, y: 10.5, width: (26 * u.strength) / 100, height: 2.5 }),
                );
                // Cut off from supply: a red ring closing round the counter
                if (encircled.has(u.id)) g.prepend(el('rect', { class: 'unit-pocket', x: -17, y: -13, width: 34, height: 30, rx: 6 }));
                counters.push(g);
            });
        }
        unitLayer.replaceChildren(...counters);
        // Slide the units that moved, from where they stood
        const before = placed;
        const movedFrom = provinceOf;
        provinceOf = new Map(units.map((u) => [u.id, u.province]));
        placed = new Map(
            counters.filter((g) => g.dataset.unitId).map((g) => [Number(g.dataset.unitId), [Number(g.dataset.x), Number(g.dataset.y)]]),
        );
        if (calm()) return [];
        const slides = [];
        for (const [id, path] of motion) {
            const [from, to] = [before.get(id), placed.get(id)];
            if (!from || !to) continue;
            const stops = [from, ...path.slice(0, -1).map((p) => map.provinces[p].center), to];
            const duration = 300 + 260 * (stops.length - 1);
            slides.push(
                counterOf(id).animate(
                    stops.map(([x, y]) => ({ transform: `translate(${x}px, ${y}px)` })),
                    { duration, easing: 'ease-in-out' },
                ),
            );
            // An arrow from where it came from, fading once it is there
            const unit = units.find((u) => u.id === id);
            const origin = movedFrom.get(id);
            if (unit && origin !== undefined && origin !== unit.province) {
                const arrow = woodArrow(
                    map.provinces[origin].center,
                    map.provinces[unit.province].center,
                    map.factions[unit.faction].color,
                    'move',
                );
                fxLayer.prepend(arrow);
                const fade = arrow.animate([{ opacity: 0.9 }, { opacity: 0.9, offset: 0.6 }, { opacity: 0 }], { duration: duration + 900 });
                fade.finished.then(
                    () => arrow.remove(),
                    () => arrow.remove(),
                );
            }
        }
        return slides;
    }

    /**
     * Hold the map for a replay (app.js): until released, the units and
     * colours change only with `replay: true`.
     */
    let held = false;
    function hold(on) {
        held = on;
    }

    /** The counter of a unit on the map, if shown. */
    const counterOf = (id) => unitLayer.querySelector(`[data-unit-id="${id}"]`);
    /** Where a unit's counter stands. */
    const spotOf = (g) => [Number(g.dataset.x), Number(g.dataset.y)];
    /** Users asking for less motion get the outcome without the animation. */
    const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    /** A text rising from (x, y) and fading, in the fx layer (kind: its class). */
    function floatText(x, y, text, kind, delay = 0) {
        const label = el('text', { class: `fx-text ${kind}`, x, y });
        label.textContent = text;
        fxLayer.append(label);
        const a = label.animate(
            [
                { transform: 'translateY(4px)', opacity: 0 },
                { transform: 'translateY(0)', opacity: 1, offset: 0.15 },
                { transform: 'translateY(-4px)', opacity: 1, offset: 0.7 },
                { transform: 'translateY(-14px)', opacity: 0 },
            ],
            { duration: 1500, delay, easing: 'ease-out', fill: 'backwards' },
        );
        a.finished.then(
            () => label.remove(),
            () => label.remove(),
        );
        return a;
    }

    /** Resupplied: the counter swells for a moment, its gain rising above it. */
    function pulse(unitId, text) {
        const g = counterOf(unitId);
        if (!g || calm()) return;
        const [x, y] = spotOf(g);
        g.animate(
            [
                { transform: `translate(${x}px, ${y}px) scale(1)` },
                { transform: `translate(${x}px, ${y}px) scale(1.3)` },
                { transform: `translate(${x}px, ${y}px) scale(1)` },
            ],
            { duration: 550, easing: 'ease-out' },
        );
        if (text) floatText(x, y - 18, text, 'gain');
    }

    /** A rising label over a province (reinforcements in the daily recap). */
    function announce(provinceId, text, kind = 'gain') {
        const [x, y] = map.provinces[provinceId].center;
        return floatText(x, y - 22, text, kind);
    }

    /**
     * Play a battle on the map, over its outcome (the units and owners are
     * already the new ones): arrows from the attackers' provinces, the
     * attackers lunging in (into the province when it fell), a clash, the
     * losses rising over each side, the result stamped on the province, which
     * takes its new colour. finish() jumps to the end.
     * @param {import('/engine/combat.js').BattleReport} r
     * @returns {{ finished: Promise<void>, finish: () => void }}
     */
    function playBattle(r) {
        if (calm()) return { finished: Promise.resolve(), finish() {} };
        const anims = [];
        const target = map.provinces[r.province];
        const [tx, ty] = target.center;
        const attacker = map.factions[r.attackerFaction];
        const path = paths.get(r.province);
        const flash = r.captured ? 'flash-captured' : 'flash-held';
        const group = el('g', { class: 'fx-battle', style: `--arrow-color:${attacker.color}` });
        fxLayer.append(group);

        // Arrows pushed out from each attacking province
        const origins = [...new Set(r.attackers.map((o) => o.before.province))].filter((id) => id !== r.province);
        for (const from of origins) {
            const arrow = woodArrow(map.provinces[from].center, target.center, attacker.color);
            group.append(arrow);
            anims.push(
                arrow.firstChild.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], {
                    duration: 450,
                    easing: 'ease-in',
                    fill: 'backwards',
                }),
                arrow.animate([{ opacity: 1 }, { opacity: 1 }], { duration: BATTLE_LENGTH }),
            );
        }

        // The attackers lunge: into the province (it fell), or there and back
        for (const o of r.attackers) {
            const g = o.after && counterOf(o.id);
            if (!g) continue;
            const [x, y] = spotOf(g);
            const [ox, oy] = map.provinces[o.before.province].center;
            const [dx, dy] = [tx - ox, ty - oy];
            const at = (k) => ({ transform: `translate(${x + dx * k}px, ${y + dy * k}px)` });
            anims.push(
                r.captured && o.after.province === r.province
                    ? g.animate([at(-1), at(-1), at(0)], { duration: 1000, delay: 150, easing: 'ease-in-out', fill: 'backwards' })
                    : g.animate([at(0), at(0.42), at(0)], { duration: 700, delay: 150, easing: 'ease-in-out' }),
            );
        }
        // Beaten defenders fall back to where they retreated
        for (const o of r.defenders) {
            const g = o.after && o.retreatedTo !== undefined && counterOf(o.id);
            if (!g) continue;
            const [x, y] = spotOf(g);
            const [rx, ry] = map.provinces[o.retreatedTo].center;
            const at = (k) => ({ transform: `translate(${x + (tx - rx) * k}px, ${y + (ty - ry) * k}px)` });
            anims.push(g.animate([at(1), at(1), at(0)], { duration: 1000, delay: 300, easing: 'ease-out', fill: 'backwards' }));
        }

        // The clash
        const burst = el('g', { class: 'fx-clash', transform: `translate(${tx},${ty})` });
        const inner = el('g');
        const swords = el('text', { class: 'fx-swords', x: 0, y: 4 });
        swords.textContent = '⚔';
        inner.append(el('path', { d: clashPath() }), swords);
        burst.append(inner);
        group.append(burst);
        anims.push(
            inner.animate(
                [
                    { transform: 'scale(0.2)', opacity: 0 },
                    { transform: 'scale(1.15)', opacity: 1, offset: 0.3 },
                    { transform: 'scale(1)', opacity: 1, offset: 0.7 },
                    { transform: 'scale(1.3)', opacity: 0 },
                ],
                { duration: 900, delay: 450, easing: 'ease-out', fill: 'both' },
            ),
        );

        // The losses over each side, and the result on the province
        const lossOf = (outcomes) => {
            const lost = outcomes.filter((o) => !o.after).length;
            const left = outcomes.filter((o) => o.after);
            const drop = left.length ? Math.round(left.reduce((n, o) => n + o.before.strength - o.after.strength, 0) / left.length) : 0;
            return [drop > 0 && `−${drop}%`, lost && `✕${lost > 1 ? lost : ''}`].filter(Boolean).join(' ');
        };
        for (const from of origins) {
            const text = lossOf(r.attackers.filter((o) => o.before.province === from));
            const [x, y] = map.provinces[from].center;
            if (text) anims.push(floatText(x, y - 20, text, 'loss', 750));
        }
        const defence = r.unopposed ? '' : lossOf(r.defenders);
        if (defence) anims.push(floatText(tx, ty + 30, defence, 'loss', 850));
        const stamp = el('text', { class: `fx-stamp ${r.captured ? 'captured' : 'held'}`, x: tx, y: ty - 26 });
        stamp.textContent = translate(r.captured ? 'Captured' : r.winner === 'attacker' ? 'Held' : 'Repelled');
        group.append(stamp);
        anims.push(
            stamp.animate(
                [
                    { transform: 'scale(1.8)', opacity: 0 },
                    { transform: 'scale(1)', opacity: 1, offset: 0.12 },
                    { transform: 'scale(1)', opacity: 1, offset: 0.85 },
                    { transform: 'scale(1)', opacity: 0 },
                ],
                { duration: 1500, delay: 900, easing: 'ease-out', fill: 'both' },
            ),
        );

        // The province: lit while it is fought over, its new colour once taken
        path?.classList.add(flash);
        if (path && r.captured && mode === 'political') {
            const was = atlasInk(map.factions[r.defenderFaction]?.color ?? attacker.color);
            anims.push(
                path.animate([{ fill: was }, { fill: path.getAttribute('fill') }], { duration: 500, delay: 1000, fill: 'backwards' }),
            );
        }

        // Over once every part has played, or at the latest after the
        // longest (a counter redrawn meanwhile takes its animation away)
        let done;
        const finished = new Promise((resolve) => (done = resolve));
        let over = false;
        const end = () => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            group.remove();
            path?.classList.remove(flash);
            done();
        };
        const timer = setTimeout(end, BATTLE_LENGTH + 200);
        Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(end);
        return {
            finished,
            finish() {
                for (const a of anims) a.finish();
                end();
            },
        };
    }

    /** Bring a province into view (when zoomed in). */
    function reveal(provinceId) {
        frame.reveal(map.provinces[provinceId].center);
    }

    /** A faded, dashed counter: `count` battalions of a faction training in a town. */
    function trainingCounter({ faction, province, count }, x, y) {
        const label = tn(count, '{n} battalion in training, arriving tomorrow', '{n} battalions in training, arriving tomorrow');
        const g = el('g', {
            class: 'unit unit-training',
            transform: `translate(${x},${y})`,
            'data-province': province,
            role: 'img',
            'aria-label': `${translate(map.factions[faction].name)}: ${label}`,
        });
        const text = el('text', { class: 'unit-training-count', x: 0, y: 3.5 });
        text.textContent = `+${count}`;
        g.append(el('rect', { class: 'unit-box', x: -13, y: -9, width: 26, height: 18, fill: map.factions[faction].color }), text);
        return g;
    }

    /**
     * Mark the provinces the selected unit can move to (dashed ink) or attack
     * (red), each with a short label (cost, win chance).
     * A target's arrows (from: the provinces the units would come from, in
     * color) show while the pointer is over it.
     * @param {{ province: number, kind: 'move'|'attack'|'relocate', label: string, affordable: boolean, from?: number[], color?: string }[]} targets
     */
    function showTargets(targets) {
        for (const path of paths.values()) path.classList.remove('move-target', 'attack-target', 'relocate-target', 'unaffordable');
        const veils = [];
        const labels = [];
        attackFrom = new Map();
        for (const t of targets) {
            const path = paths.get(t.province);
            path.classList.add(`${t.kind}-target`);
            if (!t.affordable) path.classList.add('unaffordable');
            // A veil of the order's colour over the province, its outline marching
            veils.push(el('path', { class: `target-veil ${t.kind}${t.affordable ? '' : ' unaffordable'}`, d: path.getAttribute('d') }));
            const [x, y] = map.provinces[t.province].center;
            const label = el('text', { class: `target-label ${t.kind}${t.affordable ? '' : ' unaffordable'}`, x, y: y - 16 });
            label.textContent = t.label;
            labels.push(label);
            if (t.from?.length) attackFrom.set(t.province, { from: t.from, color: t.color, kind: t.kind });
        }
        targetLayer.replaceChildren(...veils, ...labels);
        probe(shaded);
    }

    /** Over a province the selection can go to or attack: its arrows, from each province the units would come from. */
    function probe(id) {
        const attack = id === null ? null : attackFrom.get(id);
        if (!attack) {
            if (probeLayer.firstChild) probeLayer.replaceChildren();
            return;
        }
        probeLayer.replaceChildren(
            ...attack.from
                .filter((from) => from !== id)
                .map((from) => woodArrow(map.provinces[from].center, map.provinces[id].center, attack.color, `preview ${attack.kind}`)),
        );
    }

    /**
     * Show what happened until clearHighlight(): an arrow from each
     * attacker's province to the attacked one, captured provinces flashing
     * then lit, held ones outlined.
     * @param {{ province: number, from: number[], captured: boolean, color: string }[]} events
     */
    function highlight(events) {
        clearHighlight();
        const shapes = [];
        for (const e of events) {
            paths.get(e.province)?.classList.add(e.captured ? 'flash-captured' : 'flash-held');
            for (const from of e.from) {
                if (from !== e.province) shapes.push(woodArrow(map.provinces[from].center, map.provinces[e.province].center, e.color));
            }
        }
        effectLayer.replaceChildren(...shapes);
    }

    /** Remove the arrows and province highlights of highlight(). */
    function clearHighlight() {
        effectLayer.replaceChildren();
        for (const path of paths.values()) path.classList.remove('flash-captured', 'flash-held');
    }

    /** Select a province and make it pulse for a moment, to find it on the map (scrolled into view when zoomed). */
    function focus(id) {
        select(id);
        const path = paths.get(id);
        if (!path) return;
        frame.reveal(map.provinces[id].center);
        clearTimeout(focusTimer);
        path.classList.remove('focus-pulse');
        void path.getBBox(); // restart the animation
        path.classList.add('focus-pulse');
        focusTimer = setTimeout(() => path.classList.remove('focus-pulse'), 2500);
    }

    /** Recolour provinces after their owners changed (captures). */
    function recolor(newMap, { replay = false } = {}) {
        if (held && !replay) return;
        map = newMap;
        for (const p of map.provinces) paths.get(p.id).setAttribute('fill', fillFor(p));
        // A province changing hands changes which borders are internal
        drawBorders();
    }

    /**
     * Province borders, drawn once each (not as outlines of the provinces),
     * as on a printed atlas: thin dark lines between factions and on the
     * frontier, blue-grey coasts, grey dots inside a faction, none between
     * seas. Inside each faction's border, a band of its colour; inside the
     * country's frontier, a teal band (clipped to the territory, so each
     * band stays on its own side). And the factions' names.
     */
    function drawBorders() {
        const lines = borderLines(map, outlinesById);
        // One element per border (not one long path): the browser skips
        // those out of view when zoomed in, which keeps panning smooth
        borderLayer.replaceChildren(
            ...['internal', 'coast', 'solid', 'frontier', 'faction'].flatMap((kind) =>
                lines[kind].map((d) => el('path', { class: `border-${kind}`, d })),
            ),
        );
        // Bands: per faction, along its borders with other factions, on its
        // own side (the border moved inwards by half the band: no clipping,
        // which would cost on every tile the browser draws)
        const bands = [];
        for (const f of map.factions) {
            const d = lines.runs
                .filter((r) => r.kind === 'faction')
                .flatMap((r) =>
                    [r.a, r.b]
                        .filter((id) => map.provinces[id].owner === f.id)
                        .map((id) => inwardBand(r.points, outlinesById.get(id), BAND / 2)),
                )
                .join('');
            if (d) bands.push(el('path', { class: 'band', d, stroke: bandInk(f.color) }));
        }
        // The country's frontier: a teal band inside
        const frontier = lines.runs
            .filter((r) => r.kind === 'frontier')
            .map((r) => inwardBand(r.points, outlinesById.get(r.a), FRONTIER_BAND / 2))
            .join('');
        if (frontier) bands.push(el('path', { class: 'band band-frontier', d: frontier }));
        bandLayer.replaceChildren(...bands);
        nameLayer.replaceChildren(
            ...regionNames(
                map.factions.map((f) => ({ name: f.name, color: f.color, provinces: map.provinces.filter((p) => p.owner === f.id) })),
                outlinesById,
                'faction-name',
            ),
        );
    }

    /** Switch between the political (owners), terrain and culture views. */
    function setMode(newMode) {
        mode = newMode;
        showMode();
        if (!map) return;
        for (const p of map.provinces) paths.get(p.id).setAttribute('fill', fillFor(p));
    }

    /** The current view's classes, buttons, lazily drawn layers and foreign tints. */
    function showMode() {
        // Terrain view: the hand-drawn terrain icons and waves; culture
        // view: culture names instead of the factions' (CSS)
        container.classList.toggle('terrain-mode', mode === 'terrain');
        container.classList.toggle('culture-mode', mode === 'culture');
        terrainToggle.setAttribute('aria-pressed', String(mode === 'terrain'));
        cultureToggle.setAttribute('aria-pressed', String(mode === 'culture'));
        if (!map) return;
        if (mode === 'terrain') drawIcons?.();
        if (mode === 'culture') writeCultures?.();
        // Foreign land: tinted by its culture in the culture view
        for (const { path, culture } of foreignLand) {
            const fill = mode === 'culture' && culture !== undefined ? atlasInk(map.cultures[culture].color) : FOREIGN_LAND;
            path.setAttribute('fill', fill);
            path.setAttribute('stroke', fill);
        }
    }

    /** Select a province (or null to clear) and highlight its neighbours. */
    function select(id) {
        for (const path of paths.values()) path.classList.remove('selected', 'neighbour');
        selectedId = id;
        if (id === null || !map) {
            onSelect?.(null);
            return;
        }
        const province = map.provinces[id];
        const path = paths.get(id);
        path.classList.add('selected');
        path.parentNode.append(path); // bring to front so the outline is fully visible
        // A range's mountains stay on top of it
        if (mountainsOf.has(path)) path.parentNode.append(mountainsOf.get(path));
        // (mountain ranges are not places: never lit)
        for (const n of province.neighbours) if (map.provinces[n].terrain !== 'range') paths.get(n).classList.add('neighbour');
        onSelect?.(province);
    }

    return {
        render,
        renderUnits,
        showTargets,
        highlight,
        clearHighlight,
        playBattle,
        hold,
        pulse,
        announce,
        reveal,
        focus,
        recolor,
        setMode,
        select,
        get selectedId() {
            return selectedId;
        },
    };
}

/** An HTML element with a class and text (for the tooltip). */
function html(name, className, text) {
    const node = document.createElement(name);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** A small square of a faction's colour. */
function swatch(color) {
    const s = html('span', 'tip-swatch');
    s.style.background = color;
    return s;
}

/**
 * What the tooltip says about a province: its name and terrain, its owner,
 * its town, village or capital, and the troops in it.
 * @param {import('/engine/mapgen.js').GameMap} map
 * @param {import('/engine/mapgen.js').Province} p
 * @param {{ kind: string, name: string }|undefined} place
 * @param {import('/engine/units.js').Unit[]} units
 * @param {import('/engine/recruit.js').Training[]} [training]
 * @param {Set<number>} [encircled] Ids of the units cut off from supply.
 */
function tooltipContent(map, p, place, units, training = [], encircled = new Set()) {
    const head = html('div', 'tip-head');
    head.append(html('strong', 'tip-name', p.name), html('span', 'tip-terrain', translate(TERRAINS[p.terrain].label)));
    const out = [head];
    const owner = map.factions[p.owner];
    if (owner) {
        const line = html('div', 'tip-owner');
        line.append(swatch(owner.color), translate(owner.name));
        out.push(line);
    }
    const culture = map.cultures?.[p.culture];
    if (culture) out.push(html('div', 'tip-culture', translate('{culture} culture', { culture: culture.name })));
    if (place) {
        // The settlement's map sign, its name (styled as on the map), what it is
        const sign = { capital: '☆', town: '○', village: '•' }[place.kind];
        const line = html('div', 'tip-place');
        line.append(
            html('span', 'tip-sign', sign),
            html('span', `tip-place-name ${place.kind}`, place.name),
            html('span', 'tip-what', translate(place.kind)),
        );
        out.push(line);
    }
    if (!TERRAINS[p.terrain].passable) return out;
    const here = units.filter((u) => u.province === p.id);
    // Battalions in training here, by faction
    const recruits = new Map();
    for (const x of training) if (x.province === p.id) recruits.set(x.faction, (recruits.get(x.faction) ?? 0) + 1);
    const troops = html('div', 'tip-troops');
    if (!here.length && !recruits.size) troops.append(html('span', 'tip-none', translate('No troops')));
    else {
        const total = here.reduce((n, u) => n + battalionCount(u), 0);
        troops.append(
            html('div', 'tip-total', `${tn(here.length, '{n} unit', '{n} units')}, ${tn(total, '{n} battalion', '{n} battalions')}`),
        );
        for (const u of here) {
            const row = html('div', 'tip-unit');
            row.append(
                swatch(map.factions[u.faction].color),
                html('span', 'tip-unit-name', localName(u.name)),
                html('span', 'tip-unit-stats', `${echelonOf(u).mark} · ${u.strength}%${movesLeft(u) ? '' : ` · ${translate('moved')}`}`),
            );
            if (encircled.has(u.id)) row.append(html('span', 'tip-encircled', translate('encircled')));
            troops.append(row);
        }
    }
    for (const [faction, count] of recruits) {
        const row = html('div', 'tip-unit tip-training');
        row.append(
            swatch(map.factions[faction].color),
            html(
                'span',
                'tip-unit-name',
                tn(count, '{n} battalion in training, arriving tomorrow', '{n} battalions in training, arriving tomorrow'),
            ),
        );
        troops.append(row);
    }
    out.push(troops);
    return out;
}

/**
 * An attack arrow as a painted wooden piece from a war game: a block in
 * the attacker's colour with the wood's grain along it, bevelled (lighter
 * on one side, darker on the other), dark-edged, with a shadow. From one
 * province's centre to another's, short of both. Its piece is the
 * group's first child, drawn along +x (to reveal it from the tail).
 * @param {[number, number]} from
 * @param {[number, number]} to
 * @param {string} color
 * @param {string} [extra] More classes (preview).
 */
function woodArrow([fx, fy], [tx, ty], color, extra = '') {
    const distance = Math.hypot(tx - fx, ty - fy) || 1;
    const length = Math.max(12, distance - 24);
    const [ux, uy] = [(tx - fx) / distance, (ty - fy) / distance];
    const angle = (Math.atan2(uy, ux) * 180) / Math.PI;
    const g = el('g', { class: `attack-arrow ${extra}`.trim(), transform: `translate(${fx + ux * 10},${fy + uy * 10}) rotate(${angle})` });
    // (the tail a little narrower than the shaft, the head 22 units wide)
    const head = Math.min(16, length * 0.6);
    const shape = [
        [0, -3.6],
        [length - head, -4.6],
        [length - head - 2, -11],
        [length, 0],
        [length - head - 2, 11],
        [length - head, 4.6],
        [0, 3.6],
    ]
        .map(([x, y]) => `${x.toFixed(1)},${y}`)
        .join(' ');
    const piece = el('g', { class: 'arrow-piece' });
    piece.append(
        el('polygon', { class: 'arrow-paint', points: shape, fill: color }),
        el('polygon', { class: 'arrow-grain', points: shape, fill: `url(#${CONTENT_ID}-wood-grain)` }),
        el('polygon', { class: 'arrow-bevel', points: shape, fill: `url(#${CONTENT_ID}-wood-bevel)` }),
    );
    g.append(piece);
    return g;
}

/** The wood of the arrows: grain lines along x, and a bevel across. */
function woodDefs() {
    const grain = el('pattern', { id: `${CONTENT_ID}-wood-grain`, width: 34, height: 7, patternUnits: 'userSpaceOnUse' });
    grain.append(
        el('path', { d: 'M0,1.6q8.5,-1 17,0t17,0', class: 'grain-line' }),
        el('path', { d: 'M0,4.4q8.5,0.9 17,0t17,0', class: 'grain-line faint' }),
        el('path', { d: 'M5,6.2q6,-0.8 12,-0.2', class: 'grain-line faint' }),
    );
    const bevel = el('linearGradient', { id: `${CONTENT_ID}-wood-bevel`, x1: 0, y1: 0, x2: 0, y2: 1 });
    bevel.append(
        el('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0.6' }),
        el('stop', { offset: '0.35', 'stop-color': '#fff', 'stop-opacity': '0.05' }),
        el('stop', { offset: '0.7', 'stop-color': '#000', 'stop-opacity': '0.05' }),
        el('stop', { offset: '1', 'stop-color': '#000', 'stop-opacity': '0.45' }),
    );
    return [grain, bevel];
}

/** How long a battle plays on the map (ms): its stamp is the last to go. */
const BATTLE_LENGTH = 2400;

/** The clash mark of a battle: a jagged burst around (0, 0). */
function clashPath() {
    const points = [];
    for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const r = i % 2 ? 9 : 19;
        points.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
    }
    return `M${points.join('L')}Z`;
}

/** The distance between two unit counters, side by side or one above the other. */
const COUNTER_STEP = 30;
const ROW_STEP = 31;

/**
 * Where `n` unit counters go in province p, around (cx, cy): in the rows
 * whose counters stick out of the province the least (points of each
 * counter outside it), the widest of those; rows evened out, the last one
 * centred. Under the capital marker the rows go down, elsewhere they are
 * centred on cy.
 * @returns {[number, number][]}
 */
function counterSpots(p, n, cx, cy) {
    const layout = (perRow) => {
        const rows = Math.ceil(n / perRow);
        const top = p.isCapital ? cy : cy - ((rows - 1) * ROW_STEP) / 2;
        return Array.from({ length: n }, (_, i) => {
            const [row, col] = [Math.floor(i / perRow), i % perRow];
            const inRow = Math.min(perRow, n - row * perRow);
            return [cx + (col - (inRow - 1) / 2) * COUNTER_STEP, top + row * ROW_STEP];
        });
    };
    // (each counter: its corners and the middle of its sides, echelon to bar)
    const probes = [-13, 0, 13].flatMap((dx) => [-13, 0, 13].map((dy) => [dx, dy]));
    const outside = (spots) =>
        spots.reduce((sum, [x, y]) => sum + probes.filter(([dx, dy]) => !insidePolygon(p.polygon, x + dx, y + dy)).length, 0);
    let best = null;
    for (let rows = 1; rows <= n; rows++) {
        const perRow = Math.ceil(n / rows);
        if (rows > 1 && perRow === Math.ceil(n / (rows - 1))) continue;
        const spots = layout(perRow);
        const score = outside(spots);
        if (!best || score < best.score) best = { spots, score };
        if (score === 0) break;
    }
    return best.spots;
}

/** Whether (x, y) is inside the polygon (even-odd rule). */
function insidePolygon(polygon, x, y) {
    let inside = false;
    polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length];
        if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inside = !inside;
    });
    return inside;
}

/** Terrain toggle icon: a mountain, a hill and a wave, in ink. */
function terrainIcon() {
    const icon = document.createElementNS(SVG_NS, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
        '<path d="M1 11.5L5.5 3.5L8.4 8.6L10 6.2L15 11.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>' +
        '<path d="M4.3 5.6L5.5 6.6L6.7 5.6" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>' +
        '<path d="M1.5 14.2q1.6-1.4 3.2 0t3.2 0t3.2 0t3.2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>';
    return icon;
}

/** The culture view's button: an open book. */
function cultureIcon() {
    const icon = document.createElementNS(SVG_NS, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
        '<path d="M8 4.2C6 3 3.4 2.9 1.4 3.5V13.2C3.4 12.6 6 12.8 8 14C10 12.8 12.6 12.6 14.6 13.2V3.5C12.6 2.9 10 3 8 4.2Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
        '<path d="M8 4.2V14M3.4 6h2.8M3.4 8.4h2.8M9.8 6h2.8M9.8 8.4h2.8" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round"/>';
    return icon;
}

/** Rivers (wider downstream, in three stretches) and lakes, in the sea's blue. */
function waterLayer({ rivers }, isAbroad = () => false) {
    const layer = el('g', { class: 'water' });
    const f = (n) => n.toFixed(1);
    for (const { points } of rivers) {
        const third = Math.ceil(points.length / 3);
        for (let part = 0; part < 3; part++) {
            const piece = points.slice(part * third, (part + 1) * third + 1);
            // (fainter abroad)
            for (const { points: run, abroad } of splitAbroad(piece, isAbroad))
                layer.append(
                    el('path', {
                        class: `river river-${part}${abroad ? ' abroad' : ''}`,
                        d: `M${run.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}`,
                    }),
                );
        }
    }
    return layer;
}

/**
 * Lakes: small impassable areas of their own, like the ranges (drawn over
 * the borders, with a shore). They take the pointer (nothing under them
 * is hovered) but are no place: no tooltip, no selection.
 */
function lakeShapes(lakes, isAbroad = () => false) {
    const f = (n) => n.toFixed(1);
    return lakes.map(({ points }) =>
        el('path', {
            class: `lake${isAbroad(points[0]) ? ' abroad' : ''}`,
            d: `M${points.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}Z`,
            fill: SEA,
        }),
    );
}

/** Atlas colours: the faded ink, muted further and lightened with the paper. */
const ATLAS = { paper: [0xe6, 0xdc, 0xc4], mix: 0.42 };
const mixed = (hex, [r2, g2, b2], t) =>
    `#${[1, 3, 5]
        .map((i, c) =>
            Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + [r2, g2, b2][c] * t)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('')}`;

/** A faction's colour on the atlas (political view). */
export function atlasInk(hex) {
    return mixed(fadedInk(hex), ATLAS.paper, ATLAS.mix);
}

/** The band along a faction's borders: its colour, deeper. */
function bandInk(hex) {
    return mixed(fadedInk(hex), [0x3a, 0x30, 0x26], 0.12);
}

/**
 * Faint graticule (lines of latitude and longitude), slightly curved like
 * a map projection's, over the whole map and the foreign lands.
 */
function graticule(map, ring) {
    const [x0, y0, x1, y1] = [-ring, -ring, map.width + ring, map.height + ring];
    const f = (n) => n.toFixed(1);
    let d = '';
    // Parallels: bowed downwards
    for (let y = y0 + 40; y < y1; y += 125) d += `M${f(x0)},${f(y)}Q${f((x0 + x1) / 2)},${f(y + 45)} ${f(x1)},${f(y)}`;
    // Meridians: closing in towards the north
    const cx = map.width / 2;
    for (let x = x0 + 30; x < x1; x += 160) d += `M${f(cx + (x - cx) * 0.86)},${f(y0)}L${f(x)},${f(y1)}`;
    return el('path', { class: 'graticule', d });
}

/**
 * Names of regions (the factions', the cultures'), in spaced capitals, as
 * on an atlas: each the largest that lies entirely on its own region's
 * land (trying the provinces' centres and a few angles), so none spills
 * over another.
 * @param {{ name: string, color: string, provinces: object[] }[]} groups
 * @param {Map<number, [number, number][]>} outlines
 * @param {string} className
 */
function regionNames(groups, outlines, className) {
    const out = [];
    for (const f of groups) {
        const own = f.provinces;
        if (!own.length) continue;
        const polys = own.map((p) => {
            const poly = outlines.get(p.id) ?? p.polygon;
            const xs = poly.map((q) => q[0]);
            const ys = poly.map((q) => q[1]);
            return { poly, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
        });
        const ownsPoint = ([x, y]) =>
            polys.some(({ poly, box }) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && inPolygon([x, y], poly));
        const name = f.name.toUpperCase();
        // Size of the text: width per letter (with its spacing) and height
        const widthOf = (size) => name.length * size * 1.12;
        /** Does a label at (x, y), angle a, size s lie entirely on the faction's land? */
        const fits = (x, y, a, size) => {
            const [c, s2] = [Math.cos(a), Math.sin(a)];
            const half = widthOf(size) / 2;
            for (let t = -1; t <= 1; t += 0.125)
                for (const v of [-0.45, 0, 0.45]) {
                    const [u, w] = [t * half, v * size];
                    if (!ownsPoint([x + u * c - w * s2, y + u * s2 + w * c])) return false;
                }
            return true;
        };
        // Candidates: the centres of its provinces (the most central first),
        // a few angles; keep the largest label that fits
        const [mx, my] = [own.reduce((s3, p) => s3 + p.center[0], 0) / own.length, own.reduce((s3, p) => s3 + p.center[1], 0) / own.length];
        const spots = [
            [mx, my],
            ...own.map((p) => p.center).sort((p, q) => Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my)),
        ].slice(0, 14);
        let best = null;
        for (let size = 34; size >= 9 && !best; size -= 2.5)
            for (const [x, y] of spots) {
                for (const a of [0, -0.25, 0.25, -0.5, 0.5])
                    if (fits(x, y, a, size)) {
                        best = { x, y, a, size };
                        break;
                    }
                if (best) break;
            }
        if (!best) continue;
        const label = el('text', {
            class: className,
            x: best.x.toFixed(1),
            y: best.y.toFixed(1),
            'font-size': best.size.toFixed(1),
            fill: bandInk(f.color),
            transform: `rotate(${((best.a * 180) / Math.PI).toFixed(1)} ${best.x.toFixed(1)} ${best.y.toFixed(1)})`,
        });
        label.textContent = name;
        out.push(label);
    }
    return out;
}

/** A five-pointed star centred on a point. */
function starPath([cx, cy], r) {
    const pts = Array.from({ length: 10 }, (_, i) => {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? r * 0.42 : r;
        return `${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`;
    });
    return `M${pts.join('L')}Z`;
}

/** Ray casting. */
function inPolygon([x, y], poly) {
    let isIn = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isIn = !isIn;
    }
    return isIn;
}

/**
 * Names of the larger seas, in spaced italic capitals, level, written on
 * water only (never over land), at the largest size that fits, on one
 * line or a line per word, as near the middle of the whole sea (as far as
 * the map shows it) as it fits.
 */
function seaNames(map, foreignSeas = []) {
    const layer = el('g', { class: 'sea-names' });
    const seas = map.provinces.filter((p) => p.terrain === 'sea');
    const areaOf = (poly) => {
        let a = 0;
        for (let i = 0; i < poly.length; i++) {
            const [x0, y0] = poly[i];
            const [x1, y1] = poly[(i + 1) % poly.length];
            a += x0 * y1 - x1 * y0;
        }
        return Math.abs(a) / 2;
    };
    // Seas connected by water (side by side, or through the foreign seas
    // around the country: outlines sharing points) are one body of water:
    // one name for it, the largest sea's
    const water = [
        ...seas.map((p) => ({ key: `s${p.id}`, polygon: p.polygon })),
        ...foreignSeas.map((c, i) => ({ key: `f${i}`, polygon: c.polygon })),
    ];
    const parent = new Map(water.map((w) => [w.key, w.key]));
    const root = (k) => (parent.get(k) === k ? k : root(parent.get(k)));
    const at = new Map();
    for (const w of water)
        for (const pt of w.polygon) {
            const k = String(pt);
            if (!at.has(k)) at.set(k, w.key);
            else if (root(at.get(k)) !== root(w.key)) parent.set(root(at.get(k)), root(w.key));
        }
    const bodies = new Map();
    for (const w of water) bodies.set(root(w.key), [...(bodies.get(root(w.key)) ?? []), w]);

    // All water on a fine grid over the map, with each cell's distance to
    // land (a label must lie on water only; the clearest spots come first)
    const CELL = 4;
    const [nx, ny] = [Math.ceil(map.width / CELL), Math.ceil(map.height / CELL)];
    const wet = new Uint8Array(nx * ny);
    for (const w of water)
        fillCells(w.polygon, CELL, nx, ny, (k) => {
            wet[k] = 1;
        });
    const clear = new Float32Array(nx * ny).fill(Infinity);
    const queue = [];
    for (let k = 0; k < nx * ny; k++)
        if (!wet[k]) {
            clear[k] = 0;
            queue.push(k);
        }
    for (let q = 0; q < queue.length; q++) {
        const k = queue[q];
        const [x, y] = [k % nx, Math.floor(k / nx)];
        for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
        ]) {
            const [x2, y2] = [x + dx, y + dy];
            if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
            const n = y2 * nx + x2;
            if (clear[n] > clear[k] + 1) {
                clear[n] = clear[k] + 1;
                queue.push(n);
            }
        }
    }
    // (the map's edge counts as a shore: the middle of the water in view)
    for (let k = 0; k < nx * ny; k++) {
        const [x, y] = [k % nx, Math.floor(k / nx)];
        clear[k] = Math.min(clear[k], x + 1, y + 1, nx - x, ny - y);
    }
    const isWet = (x, y) => {
        const [i, j] = [Math.floor(x / CELL), Math.floor(y / CELL)];
        return i >= 0 && j >= 0 && i < nx && j < ny && wet[j * nx + i] === 1;
    };
    /** Whether a box (centred on x, y) lies on water only: sampled every 3 units. */
    const onWater = (x, y, w, h) => {
        for (let u = -w / 2; u <= w / 2 + 0.01; u += Math.min(3, w / 2))
            for (let v = -h / 2; v <= h / 2 + 0.01; v += Math.min(3, h / 2)) if (!isWet(x + u, y + v)) return false;
        return true;
    };

    for (const body of bodies.values()) {
        const own = body.filter((w) => w.key.startsWith('s')).map((w) => seas.find((p) => `s${p.id}` === w.key));
        if (!own.length) continue;
        const areas = own.map((p) => areaOf(p.polygon));
        if (areas.reduce((a, b) => a + b, 0) < 9000) continue;
        const name = own[areas.indexOf(Math.max(...areas))].name.toUpperCase();
        // This body of water within the map (every third cell each way):
        // its middle, and the spots a name may be centred on, away from the
        // map's edges, where the sheet fades
        const spots = [];
        let [sx, sy, count] = [0, 0, 0];
        for (let k = 0; k < nx * ny; k += 1) {
            if (!wet[k] || (Math.floor(k / nx) % 3) + (k % 3) !== 0) continue;
            const [x, y] = [((k % nx) + 0.5) * CELL, (Math.floor(k / nx) + 0.5) * CELL];
            if (!body.some((w) => inPolygon([x, y], w.polygon))) continue;
            [sx, sy, count] = [sx + x, sy + y, count + 1];
            if (clear[k] < 3) continue;
            if (x < SEA_NAME.margin || y < SEA_NAME.margin || x > map.width - SEA_NAME.margin || y > map.height - SEA_NAME.margin) continue;
            spots.push({ x, y, clear: clear[k] });
        }
        if (!count) continue;
        // The nearest to the middle of the whole sea first
        const [mx, my] = [sx / count, sy / count];
        spots.sort((a, b) => Math.hypot(a.x - mx, a.y - my) - Math.hypot(b.x - mx, b.y - my));
        // The largest that fits on water, on one line or a line per word,
        // as near the middle as it fits
        const words = name.split(' ');
        const layouts = words.length > 1 ? [[name], words] : [[name]];
        let found = null;
        for (let size = SEA_NAME.max; size >= SEA_NAME.min && !found; size -= 1)
            for (const lines of layouts) {
                // (width: the letters with their spacing, but none after the last)
                const w = (Math.max(...lines.map((l) => l.length)) * SEA_NAME.letter - SEA_NAME.spacing) * size;
                const h = lines.length * size * SEA_NAME.line;
                const spot = spots.find((sp) => sp.clear * CELL * 2 >= Math.min(w, h) && onWater(sp.x, sp.y, w + 4, h + 4));
                if (spot) {
                    found = { spot, size, lines };
                    break;
                }
            }
        if (!found) continue;
        const { spot, size, lines } = found;
        // Centred on the spot: the letter spacing also follows the last
        // letter, so the text is moved right by half of it; the lines are
        // centred around the spot (0.35 size: from the middle of capitals
        // to the baseline)
        const [x, y] = [spot.x.toFixed(1), spot.y.toFixed(1)];
        const shift = ((SEA_NAME.spacing / 2) * size).toFixed(1);
        const label = el('text', { class: 'sea-name', x, y, 'font-size': size });
        lines.forEach((line, i) => {
            const t = el('tspan', {
                x: (spot.x + Number(shift)).toFixed(1),
                dy: i ? (size * SEA_NAME.line).toFixed(1) : (((1 - lines.length) / 2) * size * SEA_NAME.line + size * 0.35).toFixed(1),
            });
            t.textContent = line;
            label.append(t);
        });
        layer.append(label);
    }
    return layer;
}

/**
 * Sea names: font sizes tried (map units), and how far from the map's
 * edges they stay; per unit of size, the width of
 * a letter with its spacing, the spacing alone (.sea-name letter-spacing)
 * and the height of a line.
 */
const SEA_NAME = {
    max: 16,
    min: 7,
    margin: 60,
    letter: 1.15,
    spacing: 0.5,
    line: 1.35,
};

/**
 * Call `visit` with every cell (of a `cell`-unit grid from 0, 0, nx × ny)
 * whose centre is inside a polygon (row by row).
 */
function fillCells(poly, cell, nx, ny, visit) {
    let [top, bottom] = [Infinity, -Infinity];
    for (const q of poly) [top, bottom] = [Math.min(top, q[1]), Math.max(bottom, q[1])];
    for (let gy = Math.max(0, Math.floor(top / cell)); gy <= Math.min(ny - 1, Math.floor(bottom / cell)); gy++) {
        const y = (gy + 0.5) * cell;
        const crossings = [];
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i];
            const [xj, yj] = poly[j];
            if (yi > y !== yj > y) crossings.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
        }
        crossings.sort((m, n) => m - n);
        for (let k = 0; k + 1 < crossings.length; k += 2) {
            const from = Math.max(0, Math.ceil(crossings[k] / cell - 0.5));
            const to = Math.min(nx - 1, Math.ceil(crossings[k + 1] / cell - 0.5) - 1);
            for (let gx = from; gx <= to; gx++) visit(gy * nx + gx);
        }
    }
}

/** Share of paper blended into the provinces' colours, so borders read on them. */
const PALE = 0.3;
const PAPER = [0xe9, 0xdc, 0xbc];

/**
 * A province colour: a faded wash of ink (fadedInk), paler still, as if
 * the ink had soaked into the paper.
 * @param {string} hex
 */
export function paleInk(hex) {
    const ink = fadedInk(hex);
    return `#${[1, 3, 5]
        .map((i, c) =>
            Math.round(parseInt(ink.slice(i, i + 2), 16) * (1 - PALE) + PAPER[c] * PALE)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('')}`;
}

/** Faded colours already worked out (a few per map). */
const faded = new Map();

/**
 * A colour as a faded wash of ink: the CSS filter
 * sepia(0.45) saturate(0.6) brightness(0.98), worked out once per colour
 * (a filter on the whole map would be redrawn at every frame of a pan).
 * @param {string} hex Like '#8fb3d3'.
 * @returns {string}
 */
export function fadedInk(hex) {
    if (faded.has(hex)) return faded.get(hex);
    let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    // Matrices of the Filter Effects spec, in sRGB like the browsers
    const s = 1 - 0.45;
    [r, g, b] = [
        (0.393 + 0.607 * s) * r + (0.769 - 0.769 * s) * g + (0.189 - 0.189 * s) * b,
        (0.349 - 0.349 * s) * r + (0.686 + 0.314 * s) * g + (0.168 - 0.168 * s) * b,
        (0.272 - 0.272 * s) * r + (0.534 - 0.534 * s) * g + (0.131 + 0.869 * s) * b,
    ];
    const t = 0.6;
    [r, g, b] = [
        (0.213 + 0.787 * t) * r + (0.715 - 0.715 * t) * g + (0.072 - 0.072 * t) * b,
        (0.213 - 0.213 * t) * r + (0.715 + 0.285 * t) * g + (0.072 - 0.072 * t) * b,
        (0.213 - 0.213 * t) * r + (0.715 - 0.715 * t) * g + (0.072 + 0.928 * t) * b,
    ];
    const out = `#${[r, g, b]
        .map((v) =>
            Math.round(Math.min(1, Math.max(0, v * 0.98)) * 255)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('')}`;
    faded.set(hex, out);
    return out;
}

/**
 * Foreign lands: plain land, with only the neighbouring countries'
 * national borders (none between their own provinces), drawn like the
 * factions': a thin dark line with a band of each country's colour on its
 * own side (also along the frontier, from abroad); coasts and names; or
 * sea where the map's edge is sea. Not clickable (clicks on them reach the
 * map as clicks on nothing).
 * @param {import('/engine/foreign.js').ForeignLands} foreign
 */
function foreignLayer({ cells, countries, borders }) {
    const layer = el('g', { class: 'foreign' });
    for (const c of cells) {
        const d = `M${c.polygon.map((pt) => pt.map((n) => n.toFixed(1)).join(',')).join('L')}Z`;
        const fill = c.sea ? SEA : FOREIGN_LAND;
        // (each land province drawn a little larger in its own colour: no seam between them)
        layer.append(el('path', { class: c.sea ? 'foreign-sea' : 'foreign-land', d, fill, stroke: c.sea ? 'none' : fill }));
        if (c.sea) layer.append(waveTexture(d));
    }
    const line = (points) => `M${points.map((pt) => pt.map((n) => n.toFixed(1)).join(',')).join('L')}`;
    for (const points of borders.coast) layer.append(el('path', { class: 'foreign-coast', d: line(points) }));
    // Bands: per country, along its borders, on its own side (see drawBorders)
    countries.forEach((country, i) => {
        const d = [
            ...borders.national.flatMap((b) =>
                b.cells.filter((id) => cells[id].country === i).map((id) => inwardBand(b.line, cells[id].polygon, BAND / 2)),
            ),
            ...borders.frontier.filter((b) => b.country === i).map((b) => inwardBand(b.line, cells[b.cell].polygon, BAND / 2)),
        ].join('');
        if (d) layer.append(el('path', { class: 'band', d, stroke: bandInk(country.color) }));
    });
    for (const b of borders.national) layer.append(el('path', { class: 'border-faction foreign-border', d: line(b.line) }));
    for (const country of countries) {
        if (!country.label || !country.name) continue;
        const label = el('text', { class: 'foreign-name', x: country.label[0].toFixed(1), y: country.label[1].toFixed(1) });
        label.textContent = country.name.toUpperCase();
        layer.append(label);
    }
    return layer;
}

/** A sea's wave texture: its outline filled with the wave pattern. */
function waveTexture(d) {
    return el('path', { class: 'wave-texture', d, fill: `url(#${CONTENT_ID}-waves)` });
}

/**
 * Mountain ranges in the political view: grey, crossed out by black lines
 * both ways (in map units, so it runs on evenly).
 */
function rangeCross() {
    const pattern = el('pattern', { id: `${CONTENT_ID}-range-cross`, width: 5, height: 5, patternUnits: 'userSpaceOnUse' });
    pattern.append(
        el('rect', { width: 5, height: 5, fill: RANGE_CROSS.ground }),
        el('path', { class: 'range-cross', d: 'M0,0L5,5M5,0L0,5', stroke: RANGE_CROSS.ink }),
    );
    return pattern;
}

/** A range's rough edge: a point every ROUGH_STEP units, pushed inwards by up to ROUGH_DEPTH. */
const ROUGH_STEP = 2;
const ROUGH_DEPTH = 2.6;

/**
 * A polygon's outline made rough and jittery: resampled every ROUGH_STEP
 * units, each point pushed inwards (never outwards: the shape does not
 * spread onto what is around it) by a random amount, at most ROUGH_DEPTH
 * and at most a third of the shape's width there. Seeded.
 * @param {[number, number][]} polygon
 * @param {string} seed
 * @returns {[number, number][]}
 */
export function roughOutline(polygon, seed) {
    const rng = createRng(seed);
    const pts = [];
    for (let i = 0; i < polygon.length; i++) {
        const [a, b] = [polygon[i], polygon[(i + 1) % polygon.length]];
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / ROUGH_STEP));
        for (let k = 0; k < n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    const n = pts.length;
    if (n < 6) return polygon;
    // Normals (to the left of the way round), and which side is inside
    const normal = (i) => {
        const [a, b] = [pts[(i - 1 + n) % n], pts[(i + 1) % n]];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
    };
    const probes = [0, 0.25, 0.5, 0.75].map((t) => Math.floor(t * n));
    const leftInside =
        probes.filter((i) => inPolygon([pts[i][0] + normal(i)[0] * 0.6, pts[i][1] + normal(i)[1] * 0.6], polygon)).length >= 2;
    const inward = leftInside ? 1 : -1;
    // The shape's width at a point: to the nearest point of the outline
    // that is not close along it (the other side)
    const apart = Math.ceil(12 / ROUGH_STEP);
    const width = (i) => {
        let best = Infinity;
        for (let j = 0; j < n; j++) {
            const along = Math.min(Math.abs(i - j), n - Math.abs(i - j));
            if (along > apart) best = Math.min(best, Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]));
        }
        return best;
    };
    return pts.map(([x, y], i) => {
        const depth = Math.min(ROUGH_DEPTH, width(i) / 3) * rng.next();
        const [nx, ny] = normal(i);
        return [Math.round((x + nx * inward * depth) * 10) / 10, Math.round((y + ny * inward * depth) * 10) / 10];
    });
}

/**
 * Evenly spaced little waves, in staggered rows, for the seas. In map units
 * (userSpaceOnUse), so the texture runs on from one sea to the next.
 */
function wavePattern() {
    const pattern = el('pattern', { id: `${CONTENT_ID}-waves`, width: 40, height: 24, patternUnits: 'userSpaceOnUse' });
    const wave = (x, y) => `M${x},${y}q3,-3 6,0t6,0t6,0`;
    pattern.append(el('path', { class: 'wave', d: `${wave(2, 8)}${wave(22, 20)}` }));
    return pattern;
}

/**
 * The borders between provinces, each once, as lists of path data (one per
 * border), by kind: `internal` (two provinces of the same faction),
 * `faction` (between factions: the front lines), `coast` (land and sea),
 * `frontier` (the country's edge, with the foreign lands) and `solid`
 * (anything else). Where water meets water (two seas, or a sea at the
 * edge) there is no line. Mountain
 * ranges are not cells: they lie over borders and are left out.
 * @param {import('/engine/mapgen.js').GameMap} map
 * @param {Map<number, [number, number][]>} outlines Outlines as drawn.
 */
export function borderLines(map, outlines) {
    const key = (a, b) => {
        const [ka, kb] = [`${a[0]},${a[1]}`, `${b[0]},${b[1]}`];
        return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    };
    const cells = map.provinces.filter((p) => p.terrain !== 'range' && outlines.has(p.id));
    const sides = new Map();
    for (const p of cells) {
        const s = outlines.get(p.id);
        for (let i = 0; i < s.length; i++) {
            const k = key(s[i], s[(i + 1) % s.length]);
            if (!sides.has(k)) sides.set(k, []);
            sides.get(k).push(p.id);
        }
    }
    const kindOf = (a, b) => {
        const pa = map.provinces[a];
        const isSea = (p) => p.terrain === 'sea';
        // Water meets water (here or beyond the edge): no line
        if (b === -1) return isSea(pa) ? null : 'frontier';
        const pb = map.provinces[b];
        if (isSea(pa) && isSea(pb)) return null;
        if (isSea(pa) !== isSea(pb)) return 'coast';
        if (pa.owner >= 0 && pa.owner === pb.owner) return 'internal';
        if (pa.owner >= 0 && pb.owner >= 0) return 'faction';
        return 'solid';
    };
    // (and every run with its kind and the provinces on either side)
    const out = { internal: [], coast: [], faction: [], frontier: [], solid: [], runs: [] };
    for (const p of cells) {
        const s = outlines.get(p.id);
        const n = s.length;
        const other = (i) => sides.get(key(s[i], s[(i + 1) % n])).find((id) => id !== p.id) ?? -1;
        // Runs of segments along the same neighbour, drawn by the province
        // with the lower id (or alone, on the outer edge)
        const start = [...Array(n).keys()].find((i) => other(i) !== other((i - 1 + n) % n)) ?? 0;
        let run = null;
        const flush = () => {
            const kind = run && (run.with === -1 || run.with > p.id) ? kindOf(p.id, run.with) : null;
            if (kind) {
                const d = `M${run.pts.join('L')}`;
                out[kind].push(d);
                out.runs.push({ d, kind, a: p.id, b: run.with, points: run.pts.map((pt) => pt.split(',').map(Number)) });
            }
            run = null;
        };
        for (let j = 0; j < n; j++) {
            const i = (start + j) % n;
            const w = other(i);
            if (!run || run.with !== w) {
                flush();
                run = { with: w, pts: [s[i].join(',')] };
            }
            run.pts.push(s[(i + 1) % n].join(','));
        }
        flush();
    }
    return out;
}

/**
 * Spots for icons inside a polygon: a jittered grid, the biggest (deepest
 * inside) first, each kept only if it has room; sorted top to bottom so
 * they can be drawn back to front.
 * @param {[number, number][]} poly
 * @param {import('/engine/rng.js').Rng} rng
 * @param {{ step: number, minDepth: number, size: (depth: number) => number, room: number }} o
 * @returns {{ p: [number, number], size: number, depth: number }[]}
 */
function scatter(poly, rng, { step, minDepth, size, room, allow = () => true }) {
    const xs = poly.map((q) => q[0]);
    const ys = poly.map((q) => q[1]);
    const inside = ([x, y]) => {
        let isIn = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i];
            const [xj, yj] = poly[j];
            if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isIn = !isIn;
        }
        return isIn;
    };
    const depthOf = ([x, y]) => Math.min(...poly.map(([px, py]) => Math.hypot(px - x, py - y)));
    const candidates = [];
    const jitter = step * 0.4;
    for (let y = Math.min(...ys); y < Math.max(...ys); y += step)
        for (let x = Math.min(...xs); x < Math.max(...xs); x += step) {
            const p = [x + rng.range(-jitter, jitter), y + rng.range(-jitter, jitter)];
            if (!inside(p) || !allow(p)) continue;
            const depth = depthOf(p);
            if (depth > minDepth) candidates.push({ p, depth, size: size(depth) });
        }
    candidates.sort((a, b) => b.size - a.size);
    const kept = [];
    for (const c of candidates)
        if (kept.every((k) => Math.hypot(k.p[0] - c.p[0], k.p[1] - c.p[1]) > (k.size + c.size) * room)) kept.push(c);
    return kept.sort((a, b) => a.p[1] - b.p[1]);
}

/* Hand-drawn icons, as path data (strokes only: they are colourless).
   x, y: where the icon stands (its base); s: its size. */
const fx = (n) => n.toFixed(1);
const ICONS = {
    /** A round, wobbly crown on a short trunk. */
    tree(x, y, s, rng) {
        const r = s * 0.42;
        const cy = y - s * 0.45;
        const n = 7;
        const pts = Array.from({ length: n }, (_, i) => {
            const a = (i / n) * Math.PI * 2 + rng.range(-0.2, 0.2);
            const rr = r * rng.range(0.85, 1.1);
            return [x + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.92];
        });
        let d = `M${fx(x)},${fx(y + s * 0.15)}L${fx(x)},${fx(cy + r * 0.6)}M${fx(pts[0][0])},${fx(pts[0][1])}`;
        for (let i = 1; i <= n; i++) {
            const [ax, ay] = pts[i - 1];
            const [bx, by] = pts[i % n];
            d += `Q${fx((ax + bx) / 2 + ((ax + bx) / 2 - x) * 0.25)},${fx((ay + by) / 2 + ((ay + by) / 2 - cy) * 0.25)} ${fx(bx)},${fx(by)}`;
        }
        return `${d}Z`;
    },
    /** An oak: a wide crown of three lobes on a short trunk. */
    oak(x, y, s, rng) {
        const r = s * 0.26;
        const cy = y - s * 0.5;
        const lobes = [
            [x - r * 1.05, cy + r * 0.25],
            [x, cy - r * 0.45],
            [x + r * 1.05, cy + r * 0.25],
        ].map(([lx, ly]) => [lx + rng.range(-0.1, 0.1) * r, ly + rng.range(-0.1, 0.1) * r]);
        let d = `M${fx(x)},${fx(y + s * 0.15)}L${fx(x)},${fx(cy + r * 0.8)}`;
        // Each lobe as a bump of the crown's outline, left to right, then a flat-ish base
        d += `M${fx(lobes[0][0] - r)},${fx(lobes[0][1] + r * 0.3)}`;
        for (const [lx, ly] of lobes) d += `Q${fx(lx)},${fx(ly - r * 1.6)} ${fx(lx + r)},${fx(ly)}`;
        d += `Q${fx(x)},${fx(cy + r * 1.4)} ${fx(lobes[0][0] - r)},${fx(lobes[0][1] + r * 0.3)}Z`;
        return d;
    },
    /** A poplar: a tall, narrow crown. */
    poplar(x, y, s, rng) {
        const w = s * rng.range(0.18, 0.22);
        const top = y - s * 1.1;
        const bottom = y - s * 0.15;
        return (
            `M${fx(x)},${fx(y + s * 0.12)}L${fx(x)},${fx(bottom)}` +
            `M${fx(x)},${fx(bottom)}Q${fx(x - w * 2)},${fx((top + bottom) / 2)} ${fx(x)},${fx(top)}` +
            `Q${fx(x + w * 2)},${fx((top + bottom) / 2)} ${fx(x)},${fx(bottom)}Z`
        );
    },
    /** A pine: an umbrella crown on a tall, slightly bent trunk. */
    pine(x, y, s, rng) {
        const w = s * rng.range(0.38, 0.45);
        const cy = y - s * 0.75;
        const bend = rng.range(-0.08, 0.08) * s;
        return (
            `M${fx(x)},${fx(y + s * 0.12)}Q${fx(x + bend)},${fx(y - s * 0.35)} ${fx(x + bend * 0.5)},${fx(cy)}` +
            `M${fx(x + bend * 0.5 - w)},${fx(cy)}Q${fx(x + bend * 0.5)},${fx(cy - s * 0.45)} ${fx(x + bend * 0.5 + w)},${fx(cy)}Z`
        );
    },
    /** A spruce: two tiers of a pointed crown on a trunk. */
    spruce(x, y, s, rng) {
        const w = s * rng.range(0.28, 0.36);
        const top = y - s;
        return (
            `M${fx(x)},${fx(y + s * 0.12)}L${fx(x)},${fx(y - s * 0.15)}` +
            `M${fx(x - w)},${fx(y - s * 0.15)}L${fx(x)},${fx(top + s * 0.35)}L${fx(x + w)},${fx(y - s * 0.15)}Z` +
            `M${fx(x - w * 0.75)},${fx(top + s * 0.5)}L${fx(x)},${fx(top)}L${fx(x + w * 0.75)},${fx(top + s * 0.5)}`
        );
    },
    /** A mountain: an irregular peak with shading strokes down its right side. */
    mountain(x, y, s, rng) {
        const w = s * rng.range(0.75, 0.95);
        const wob = () => rng.range(-0.08, 0.08) * s;
        const peak = [x + rng.range(-0.15, 0.15) * w, y - s];
        const shoulder = rng.next() < 0.5 ? [[x - w * 0.45 + wob(), y - s * 0.55 + wob()]] : [];
        const outline = [[x - w + wob(), y], ...shoulder, peak, [x + w + wob(), y]];
        let d = `M${outline.map((q) => `${fx(q[0])},${fx(q[1])}`).join('L')}`;
        const strokes = s > 9 ? 3 : 2;
        for (let k = 1; k <= strokes; k++) {
            const t = k / (strokes + 1);
            const top = [peak[0] + (x + w - peak[0]) * t, peak[1] + (y - peak[1]) * t];
            d += `M${fx(top[0])},${fx(top[1])}L${fx(top[0] - w * 0.25)},${fx(Math.min(y, top[1] + s * 0.35))}`;
        }
        return d;
    },
    /** A hill: a rounded hump with a few short shading strokes. */
    hill(x, y, s, rng) {
        const w = s * rng.range(0.8, 1.1);
        const h = s * rng.range(0.45, 0.6);
        let d = `M${fx(x - w)},${fx(y)}Q${fx(x - w * 0.1)},${fx(y - h * 2)} ${fx(x + w)},${fx(y)}`;
        for (let k = 0; k < 3; k++) {
            const sx = x + w * (0.15 + k * 0.22);
            d += `M${fx(sx)},${fx(y - h * (0.75 - k * 0.2))}l${fx(-w * 0.12)},${fx(h * 0.35)}`;
        }
        return d;
    },
    /** Grass: three short blades, fanned. */
    grass(x, y, s) {
        return `M${fx(x)},${fx(y)}l${fx(-s * 0.3)},${fx(-s * 0.8)}M${fx(x)},${fx(y)}l0,${fx(-s)}M${fx(x)},${fx(y)}l${fx(s * 0.3)},${fx(-s * 0.8)}`;
    },
};

/** Which icons a terrain gets, how dense and how big. */
const TERRAIN_ICONS = {
    // Species in small packs: each tree takes the species of the nearest pack
    forest: { step: 5, minDepth: 5, size: [6, 8.5], room: 0.62, pick: (rng, at, packs) => packs(at) },
    mountains: { step: 8, minDepth: 6, size: [6, 9], room: 0.8, pick: (rng) => (rng.next() < 0.6 ? 'mountain' : 'spruce') },
    // A few simple trees among the hills
    hills: { step: 9, minDepth: 6, size: [6, 9.5], room: 0.95, pick: (rng) => (rng.next() < 0.17 ? 'tree' : 'hill') },
};
/**
 * A few small decorations on the other land provinces, here and there
 * (`keep`: share of the spots used; more grass on plains), drawn faint.
 * Grass blades are all one size, smaller than the smallest tree.
 */
const DECORATION = {
    default: { step: 13, minDepth: 6, size: [5.5, 7], room: 1.8, keep: 0.35, grass: 0.6 },
    plains: { step: 10, minDepth: 5, size: [5.5, 7], room: 1.5, keep: 0.6, grass: 0.8 },
    faint: 0.6,
    grassSize: 3.6,
};

/**
 * Tree species by latitude: conifers in the cold north (top of the map),
 * broadleaf in the south, mixed in between. Weights per species, north
 * then south; the mix shifts gradually down the map.
 */
const SPECIES_BY_LATITUDE = {
    spruce: [0.45, 0.03],
    pine: [0.35, 0.07],
    tree: [0.1, 0.35],
    poplar: [0.05, 0.2],
    oak: [0.05, 0.35],
};

/** A tree species for a point at height `y` on a map `height` high. */
function speciesAt(y, height, rng) {
    const t = Math.min(1, Math.max(0, y / height));
    const weights = Object.entries(SPECIES_BY_LATITUDE).map(([s, [north, south]]) => [s, north + (south - north) * t]);
    let r = rng.next() * weights.reduce((sum, [, w]) => sum + w, 0);
    for (const [s, w] of weights) if ((r -= w) <= 0) return s;
    return weights.at(-1)[0];
}

/** Size of a pack of trees of one species (map units across). */
const PACK = 30;

/**
 * Packs of tree species for a province: a few centres, about one per
 * PACK × PACK, each with a species of its latitude (speciesAt); a tree
 * takes the species of the nearest centre, so species grow in small groups.
 * @returns {(at: [number, number]) => string} The species at a point.
 */
function treePacks(poly, rng, height) {
    const xs = poly.map((q) => q[0]);
    const ys = poly.map((q) => q[1]);
    const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const count = Math.max(2, Math.round(((x1 - x0) * (y1 - y0)) / PACK ** 2));
    const centres = Array.from({ length: count }, () => {
        const at = [rng.range(x0, x1), rng.range(y0, y1)];
        return { at, species: speciesAt(at[1], height, rng) };
    });
    return ([x, y]) => {
        let best = centres[0];
        let bestD = Infinity;
        for (const c of centres) {
            const d = Math.hypot(c.at[0] - x, c.at[1] - y);
            if (d < bestD) [best, bestD] = [c, d];
        }
        return best.species;
    };
}

/**
 * Hand-drawn icons over a land province, by terrain: trees on forests,
 * small mountains and spruces on mountains, hills on hills; elsewhere a
 * few faint decorations (grass, a tree, a hill), more grass on plains.
 * Sizes are random within a range. Colourless (ink strokes only), two paths
 * per province: few elements, cheap to pan. Seeded: a province always looks
 * the same.
 * @param {import('/engine/mapgen.js').Province} p
 * @param {[number, number][]} poly Outline as drawn.
 * @param {import('/engine/mapgen.js').GameMap} map
 * @returns {SVGGElement|null}
 */
function terrainIcons(p, poly, map, isClear = () => true) {
    if (p.terrain === 'sea' || p.terrain === 'range') return null;
    const rng = createRng(`${map.seed}:icons:${p.id}`);
    // A lone tree (on hills, among decorations): a species of its latitude
    const latitude = (kind, y) => (kind === 'tree' ? speciesAt(y, map.height, rng) : kind);
    // Two paths: the terrain's own icons, and the faint decorations
    let main = '';
    let deco = '';
    // Random sizes within the range, wherever the icon is
    const place = ({ step, minDepth, size: [min, max], room }) =>
        scatter(poly, rng, { step, minDepth, room, allow: isClear, size: () => rng.range(min, max) });

    const own = TERRAIN_ICONS[p.terrain];
    if (own) {
        const packs = treePacks(poly, rng, map.height);
        for (const {
            p: [x, y],
            size,
        } of place(own))
            main += ICONS[latitude(own.pick(rng, [x, y], packs), y)](x, y, size, rng);
    } else {
        const o = DECORATION[p.terrain] ?? DECORATION.default;
        for (const {
            p: [x, y],
            size,
        } of place(o)) {
            if (rng.next() > o.keep) continue;
            const r = rng.next();
            if (r < o.grass) deco += ICONS.grass(x, y, DECORATION.grassSize, rng);
            else deco += ICONS[latitude(r < o.grass + (1 - o.grass) * 0.65 ? 'tree' : 'hill', y)](x, y, size, rng);
        }
    }
    if (!main && !deco) return null;
    const group = el('g', { class: 'terrain-icons' });
    if (main) group.append(el('path', { class: 'icon', d: main }));
    if (deco) group.append(el('path', { class: 'icon', d: deco, opacity: DECORATION.faint }));
    return group;
}

/**
 * Hand-drawn mountains scattered over a range: bigger in its middle,
 * smaller near its edges, each a slightly irregular peak with a few shading
 * strokes on its right side, drawn back to front. Seeded: a range always
 * looks the same.
 * @param {import('/engine/mapgen.js').Province} range
 * @param {string} seed Map seed.
 */
function mountainIcons(range, seed) {
    const rng = createRng(`${seed}:mountains:${range.id}`);
    const kept = scatter(range.polygon, rng, {
        step: 5,
        minDepth: 2.5,
        size: (d) => Math.min(15, Math.max(5, d * 1.4)) * rng.range(0.8, 1.2),
        room: 0.42,
    });

    const group = el('g', { class: 'mountains' });
    const f = (n) => n.toFixed(1);
    for (const { p, size } of kept) {
        const [x, y] = p;
        const h = size;
        const w = h * rng.range(0.75, 0.95);
        const base = y + h * 0.4;
        const wob = () => rng.range(-0.08, 0.08) * h;
        const peak = [x + rng.range(-0.15, 0.15) * w, base - h];
        // A shoulder on one side, for a less regular peak
        const shoulder = rng.next() < 0.5 ? [x - w * 0.45 + wob(), base - h * 0.55 + wob()] : null;
        const outline = [[x - w + wob(), base], ...(shoulder ? [shoulder] : []), peak, [x + w + wob(), base]];
        let d = `M${outline.map((q) => `${f(q[0])},${f(q[1])}`).join('L')}`;
        // Shading strokes down the right slope
        const strokes = h > 9 ? 3 : 2;
        for (let s = 1; s <= strokes; s++) {
            const t = s / (strokes + 1);
            const top = [peak[0] + (x + w - peak[0]) * t, peak[1] + (base - peak[1]) * t];
            d += `M${f(top[0])},${f(top[1])}L${f(top[0] - w * 0.25)},${f(Math.min(base, top[1] + h * 0.35))}`;
        }
        group.append(el('path', { class: 'mountain', d }));
    }
    return group;
}

/**
 * The outer edge of the foreign lands fades into the paper: strips of
 * paper colour along each edge, opaque at the edge and clear `fade` map
 * units in (gradients, cheap to redraw while panning; clicks go through).
 * @param {{ width: number, height: number }} map
 * @param {number} ring Width of the foreign lands around the map.
 * @returns {{ defs: SVGDefsElement, overlay: SVGGElement }}
 */
function edgeFade({ width, height }, ring) {
    const fade = Math.round(ring * EDGE_FADE_SHARE);
    const [left, top, right, bottom] = [-ring, -ring, width + ring, height + ring];
    const [w, h] = [right - left, bottom - top];
    const defs = el('defs');
    const overlay = el('g', { class: 'edge-fade' });
    const sides = [
        // id, gradient direction (x1 y1 x2 y2), strip
        ['top', [0, 0, 0, 1], { x: left, y: top, width: w, height: fade }],
        ['bottom', [0, 1, 0, 0], { x: left, y: bottom - fade, width: w, height: fade }],
        ['left', [0, 0, 1, 0], { x: left, y: top, width: fade, height: h }],
        ['right', [1, 0, 0, 0], { x: right - fade, y: top, width: fade, height: h }],
    ];
    for (const [side, [x1, y1, x2, y2], rect] of sides) {
        const id = `${CONTENT_ID}-fade-${side}`;
        const gradient = el('linearGradient', { id, x1, y1, x2, y2 });
        // The colour of the blank paper (--sheet of .map); eased, most of
        // the fade happens near the edge
        const stop = (offset, opacity) => el('stop', { offset, 'stop-opacity': opacity, style: 'stop-color: var(--sheet)' });
        gradient.append(stop(0, 1), stop(0.45, 0.55), stop(1, 0));
        defs.append(gradient);
        overlay.append(el('rect', { ...rect, fill: `url(#${id})` }));
    }
    return { defs, overlay };
}

/** Create an SVG element with attributes. */
function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
}
