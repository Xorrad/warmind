/**
 * @file Recruitment: raising new battalions, and the end of a day for the
 * units (recruits drilling, battalions arriving from training, moves back).
 *
 * A faction raises a battalion in one of its capitals or towns (any
 * capital it holds, its own or captured) with a 'recruit' action. It pays
 * at once; the battalion trains for RECRUIT.trainingDays and arrives at the
 * end of a day, at RECRUIT.strength, in that province if the faction still
 * holds it (otherwise it is lost). A recruit then drills: each day it
 * neither moves nor attacks it gains RECRUIT.drillGain strength, until it
 * reaches full strength and becomes a battalion like any other.
 *
 * Training battalions live in campaign.training:
 *   { faction, province, days } (days of training left).
 */

import { RECRUIT, UNITS } from './config.js';
import { addUnit, battalionCount, battalionsOf, eachBattalion, ownerOf, refreshMoves } from './units.js';
import { settlementsOf } from './settlements.js';
import { encircledUnits, starve } from './encirclement.js';

/**
 * @typedef {{ faction: number, province: number, days: number }} Training
 */

/**
 * Provinces where battalions can be raised: those with a capital or a town.
 * @param {import('./mapgen.js').GameMap} map
 * @returns {Set<number>}
 */
export function recruitProvinces(map) {
    const ids = settlementsOf(map)
        .settlements.filter((s) => !s.foreign && (s.kind === 'capital' || s.kind === 'town'))
        .map((s) => s.province);
    return new Set([...ids, ...map.factions.map((f) => f.capital)]);
}

/** Battalions a faction is training. */
export function trainingOf(campaign, faction, province) {
    return (campaign.training ?? []).filter((x) => x.faction === faction && (province === undefined || x.province === province));
}

/** Battalions a faction has, those in training included. */
export function armySize(campaign, faction) {
    const fielded = campaign.units.filter((u) => u.faction === faction).reduce((n, u) => n + battalionCount(u), 0);
    return fielded + trainingOf(campaign, faction).length;
}

/**
 * What raising one more battalion costs the faction now.
 * @param {import('./units.js').Campaign} campaign
 * @param {number} faction
 */
export function recruitCost(campaign, faction) {
    const size = armySize(campaign, faction);
    const tier = RECRUIT.cheap.find((x) => size < x.below);
    return tier ? tier.cost : RECRUIT.baseCost + Math.floor(size / RECRUIT.perBattalions);
}

/**
 * Why the faction cannot raise a battalion in a province, or null.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} faction
 * @param {number} province
 * @returns {string|null}
 */
export function recruitError(campaign, map, faction, province) {
    if (!map.provinces[province]) return 'Pick a province to recruit in.';
    if (ownerOf(campaign, map, province) !== faction) return 'Battalions are raised in your own provinces.';
    if (!recruitProvinces(map).has(province)) return 'Battalions are raised in a capital or a town.';
    return null;
}

/**
 * Start training a battalion (checked with recruitError first).
 * @param {import('./units.js').Campaign} campaign
 * @param {number} faction
 * @param {number} province
 * @returns {import('./units.js').Campaign}
 */
export function recruit(campaign, faction, province) {
    return { ...campaign, training: [...(campaign.training ?? []), { faction, province, days: RECRUIT.trainingDays }] };
}

/** Whether a unit holds a recruit still drilling. */
export const isDrilling = (unit) => battalionsOf(unit).some((b) => b.recruit);

/**
 * The end of a day for the units: the encircled ones lose strength
 * (encirclement.js), the recruits that did not move (and are not) drill,
 * the battalions whose training is over arrive, and every unit gets its
 * moves back for the next day.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @returns {{ campaign: import('./units.js').Campaign, arrived: import('./units.js').Unit[], starved: import('./encirclement.js').Starved[] }}
 *   starved: the units that lost strength to encirclement (encirclement.js).
 */
export function endOfDay(campaign, map) {
    // Cut off from supply: strength lost (and no drill)
    const cutOff = encircledUnits(campaign, map);
    const starved = starve(campaign, map, cutOff);
    campaign = starved.campaign;
    // Drill: a day without moving brings recruits closer to full strength
    const drill = (b) => {
        if (!b.recruit) return b;
        const strength = Math.min(UNITS.maxStrength, b.strength + RECRUIT.drillGain);
        const { recruit: _done, ...trained } = b;
        return strength >= UNITS.maxStrength ? { ...trained, strength } : { ...b, strength };
    };
    let c = {
        ...campaign,
        units: campaign.units.map((u) => (u.movesUsed || cutOff.has(u.id) || !isDrilling(u) ? u : eachBattalion(u, drill))),
    };

    // Training over: the battalion arrives where it was raised, if still held
    const arrived = [];
    const training = [];
    for (const t of campaign.training ?? []) {
        if (t.days > 1) {
            training.push({ ...t, days: t.days - 1 });
            continue;
        }
        if (ownerOf(c, map, t.province) !== t.faction) continue;
        const added = addUnit(c, {
            faction: t.faction,
            province: t.province,
            strength: RECRUIT.strength,
            motivation: RECRUIT.motivation,
            recruit: true,
        });
        c = added.campaign;
        arrived.push(added.unit);
    }
    if (campaign.training) c = { ...c, training };
    return { campaign: refreshMoves(c), arrived, starved: starved.starved };
}
