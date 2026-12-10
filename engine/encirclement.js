/**
 * @file Encirclement: a unit standing in a pocket of its faction's land, cut
 * off from its main territory, is cut off from supply. The faction's land
 * splits into connected regions (through its own provinces); the largest
 * one, and any holding one of its capitals (its own or a captured one), are
 * supplied; the others are pockets. Each battalion of a unit in a pocket
 * loses ENCIRCLEMENT.strengthLoss strength at the end of every day it stays
 * there (recruit.js endOfDay), and is lost under COMBAT.minStrength.
 */

import { COMBAT, ENCIRCLEMENT } from './config.js';
import { eachBattalion, ownerOf } from './units.js';

/**
 * The provinces of a faction that are supplied: its largest region and
 * those holding a capital.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map The generated map.
 * @param {number} faction
 * @returns {Set<number>}
 */
export function suppliedProvinces(campaign, map, faction) {
    const own = (id) => ownerOf(campaign, map, id) === faction;
    const seen = new Set();
    const regions = [];
    for (const p of map.provinces) {
        if (seen.has(p.id) || !own(p.id)) continue;
        // (one region: the own provinces reached from this one)
        const region = [p.id];
        seen.add(p.id);
        for (let i = 0; i < region.length; i++) {
            for (const n of map.provinces[region[i]].neighbours) {
                if (seen.has(n) || !own(n)) continue;
                seen.add(n);
                region.push(n);
            }
        }
        regions.push(region);
    }
    const largest = regions.reduce((best, r) => (r.length > best.length ? r : best), []);
    const supplied = new Set(largest);
    for (const r of regions) if (r !== largest && r.some((id) => map.provinces[id].isCapital)) r.forEach((id) => supplied.add(id));
    return supplied;
}

/**
 * Ids of the units cut off from supply.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @returns {Set<number>}
 */
export function encircledUnits(campaign, map) {
    const supplied = new Map();
    const encircled = new Set();
    for (const u of campaign.units) {
        if (!supplied.has(u.faction)) supplied.set(u.faction, suppliedProvinces(campaign, map, u.faction));
        if (!supplied.get(u.faction).has(u.province)) encircled.add(u.id);
    }
    return encircled;
}

/**
 * @typedef {{ id: number, faction: number, province: number, name: string, destroyed: boolean }} Starved
 */

/**
 * A day of encirclement: every encircled unit loses strength.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {Set<number>} [encircled] The encircled units, when known.
 * @returns {{ campaign: import('./units.js').Campaign, starved: Starved[] }}
 */
export function starve(campaign, map, encircled = encircledUnits(campaign, map)) {
    if (!encircled.size) return { campaign, starved: [] };
    const starved = [];
    const units = [];
    for (const u of campaign.units) {
        if (!encircled.has(u.id)) {
            units.push(u);
            continue;
        }
        const after = eachBattalion(u, (b) => {
            const strength = Math.max(0, b.strength - ENCIRCLEMENT.strengthLoss);
            return strength < COMBAT.minStrength ? null : { ...b, strength };
        });
        starved.push({ id: u.id, faction: u.faction, province: u.province, name: u.name, destroyed: !after });
        if (after) units.push(after);
    }
    return { campaign: { ...campaign, units }, starved };
}
