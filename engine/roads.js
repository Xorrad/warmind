/**
 * @file Relocating along roads: a unit travels several provinces in one
 * order, through its own faction's land. Up to RELOCATE.roadSteps
 * provinces along medium roads or highways, or up to
 * RELOCATE.highwaySteps along highways alone. Small roads do not count.
 *
 * Which provinces a road joins comes from the drawn roads (settlements.js):
 * two neighbouring provinces are joined by a road when one of its stretches
 * runs from one into the other. A medium road that follows a highway is
 * drawn as the highway there, so it uses the highway's links.
 */

import { RELOCATE } from './config.js';
import { settlementsOf } from './settlements.js';
import { pointInPolygon } from './foreign.js';
import { mapKey } from './mapgen.js';
import { ownerOf, movesLeft } from './units.js';

/** Road classes, best first: a link keeps the best road between two provinces. */
const RANK = { highway: 2, medium: 1, small: 0 };

const cache = new Map();

/**
 * The roads between neighbouring provinces: for each province, its
 * road-linked neighbours with the best road between them.
 * @param {import('./mapgen.js').GameMap} map
 * @returns {Map<number, Map<number, 'highway'|'medium'|'small'>>}
 */
export function roadLinks(map) {
    const key = mapKey(map);
    if (!cache.has(key)) {
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        cache.set(key, linksOf(map));
    }
    return cache.get(key);
}

function linksOf(map) {
    const lookup = map.provinces
        .filter((p) => p.owner >= 0)
        .map((p) => {
            const xs = p.polygon.map((q) => q[0]);
            const ys = p.polygon.map((q) => q[1]);
            return { p, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
        });
    const provinceAt = ([x, y]) =>
        lookup.find(({ p, bbox }) => x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3] && pointInPolygon([x, y], p.polygon))?.p
            .id;
    const links = new Map();
    const link = (a, b, kind) => {
        if (!links.has(a)) links.set(a, new Map());
        const old = links.get(a).get(b);
        if (old === undefined || RANK[kind] > RANK[old]) links.get(a).set(b, kind);
    };
    for (const road of settlementsOf(map).roads) {
        let last;
        for (const pt of road.points) {
            const here = provinceAt(pt);
            if (here === undefined) {
                last = undefined;
                continue;
            }
            if (last !== undefined && here !== last && map.provinces[last].neighbours.includes(here)) {
                link(last, here, road.kind);
                link(here, last, road.kind);
            }
            last = here;
        }
    }
    return links;
}

/**
 * Where a unit can relocate to today, with the way there (its provinces,
 * from the next one to the destination): the shortest way along medium
 * roads or highways (up to roadSteps provinces), or along highways alone
 * (up to highwaySteps), through its faction's provinces.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} unitId
 * @returns {{ province: number, path: number[] }[]}
 */
export function relocateTargets(campaign, map, unitId) {
    const unit = campaign.units.find((u) => u.id === unitId);
    if (!unit || !movesLeft(unit)) return [];
    const links = roadLinks(map);
    const own = (id) => ownerOf(campaign, map, id) === unit.faction;
    const found = new Map();
    const search = (kinds, steps) => {
        const paths = new Map([[unit.province, []]]);
        let frontier = [unit.province];
        for (let step = 0; step < steps && frontier.length; step++) {
            const next = [];
            for (const id of frontier) {
                for (const [to, kind] of links.get(id) ?? []) {
                    if (paths.has(to) || !kinds.includes(kind) || !own(to)) continue;
                    paths.set(to, [...paths.get(id), to]);
                    next.push(to);
                }
            }
            frontier = next;
        }
        for (const [id, path] of paths) {
            if (id === unit.province) continue;
            if (!found.has(id) || path.length < found.get(id).length) found.set(id, path);
        }
    };
    search(['medium', 'highway'], RELOCATE.roadSteps);
    search(['highway'], RELOCATE.highwaySteps);
    return [...found].map(([province, path]) => ({ province, path }));
}
