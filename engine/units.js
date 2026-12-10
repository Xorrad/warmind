/**
 * @file Units: starting deployment and unit operations (stack, split,
 * strengthen).
 *
 * Every unit is a battalion ("1st Battalion", "2nd Battalion"…). Units in a
 * province can be stacked into a group, which keeps its members as they
 * were (names, strength, motivation), so it can be split back into them;
 * a group is named after its echelon (UNITS.echelons), which depends on
 * the battalions it holds: "1st Regiment", then "1st Brigade" as it grows.
 * A group takes the id and the number of its first member.
 *
 * The state of a campaign lives in a plain object owned by the engine:
 *   { seed, units, nextId, numbers, owners, battles, log }
 * where `numbers` holds the next battalion number of each faction and
 * `owners` the owner of each province, which changes when provinces are
 * captured. Every function here is pure and returns new objects.
 */

import { UNITS } from './config.js';
import { createRng } from './rng.js';

/**
 * @typedef {object} Unit
 * @property {number} id
 * @property {number} number Its number in the faction ("1st"…).
 * @property {string} name "1st Battalion", "4th Brigade"…
 * @property {number} faction Faction id.
 * @property {number} province Province id where the unit stands (for the
 *   members of a group: where they stood when stacked).
 * @property {number} strength Equipment, 0 to UNITS.maxStrength (a group's:
 *   its battalions' average).
 * @property {number} motivation 0 to 1 (a group's: its battalions' average).
 * @property {Unit[]} [members] A group's members, as they were stacked.
 * @property {number} [movesUsed] Moves and attacks made today (missing = 0).
 * @property {boolean} [recruit] A battalion raised by recruitment (recruit.js), drilling
 *   until full strength.
 *
 * @typedef {object} Campaign
 * @property {string} seed Map seed the units belong to.
 * @property {Unit[]} units
 * @property {number} nextId Id of the next unit created.
 * @property {Record<number, number>} numbers Next battalion number per faction.
 * @property {number[]} [owners] Owner of each province (faction id, -1 for
 *   impassable ones); missing in campaigns saved before combat existed.
 * @property {number} [battles] Battles fought, seeds the next battle's rolls.
 * @property {object[]} [log] Latest events (battle reports), oldest first.
 * @property {import('./recruit.js').Training[]} [training] Battalions being trained.
 */

/**
 * Current owner of a province: from the campaign, or from the generated map
 * for campaigns saved before ownership could change.
 * @param {Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} provinceId
 */
export function ownerOf(campaign, map, provinceId) {
    return campaign.owners?.[provinceId] ?? map.provinces[provinceId].owner;
}

/**
 * The map with the campaign's current owners, for display. Provinces whose
 * owner did not change are reused as they are.
 * @param {import('./mapgen.js').GameMap} map
 * @param {Campaign} campaign
 * @returns {import('./mapgen.js').GameMap}
 */
export function ownedMap(map, campaign) {
    if (!campaign?.owners) return map;
    return {
        ...map,
        provinces: map.provinces.map((p) =>
            campaign.owners[p.id] === p.owner || campaign.owners[p.id] === undefined ? p : { ...p, owner: campaign.owners[p.id] },
        ),
    };
}

/** "1st", "2nd", "3rd", "4th", "11th", "21st"… */
export function ordinal(n) {
    const tens = n % 100;
    const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
    return `${n}${suffix}`;
}

/** The battalions of a unit (itself, or every one in a group). */
export function battalionsOf(unit) {
    return unit.members ? unit.members.flatMap(battalionsOf) : [unit];
}

/** How many battalions a unit holds. */
export function battalionCount(unit) {
    return unit.members ? unit.members.reduce((n, m) => n + battalionCount(m), 0) : 1;
}

/**
 * A unit's echelon, by the battalions it holds, with its NATO mark (drawn
 * above the unit's symbol on the map): see UNITS.echelons.
 * @param {Unit|number} unit A unit, or a number of battalions.
 * @returns {{ mark: string, name: string }}
 */
export function echelonOf(unit) {
    const count = typeof unit === 'number' ? unit : battalionCount(unit);
    return UNITS.echelons.find((e) => count <= e.upTo) ?? UNITS.echelons.at(-1);
}

/**
 * A group with its name, strength and motivation worked out from its
 * battalions (the name follows its echelon). A unit as it is otherwise.
 * @param {Unit} unit
 * @returns {Unit}
 */
export function regroup(unit) {
    if (!unit.members) return unit;
    const all = battalionsOf(unit);
    const mean = (key) => all.reduce((sum, b) => sum + b[key], 0) / all.length;
    return {
        ...unit,
        name: `${ordinal(unit.number)} ${echelonOf(all.length).name}`,
        strength: Math.round(mean('strength')),
        motivation: Math.round(mean('motivation') * 100) / 100,
    };
}

/**
 * The same unit with every battalion changed by `change` (null: lost). A
 * group left with one member becomes that member, where the group stood,
 * with its moves; one left with none is lost.
 * @param {Unit} unit
 * @param {(battalion: Unit) => Unit|null} change
 * @returns {Unit|null}
 */
export function eachBattalion(unit, change) {
    if (!unit.members) return change(unit);
    const members = unit.members.map((m) => eachBattalion(m, change)).filter(Boolean);
    if (!members.length) return null;
    if (members.length === 1) return withMoves({ ...members[0], province: unit.province }, unit.movesUsed);
    return regroup({ ...unit, members });
}

const withMoves = (unit, movesUsed) => {
    const { movesUsed: _old, ...rest } = unit;
    return movesUsed ? { ...rest, movesUsed } : rest;
};

/**
 * Add a new battalion for a faction, named after its next number.
 * @param {Campaign} campaign
 * @param {Omit<Unit, 'id'|'name'|'number'>} fields
 * @returns {{ campaign: Campaign, unit: Unit }}
 */
export function addUnit(campaign, fields) {
    const number = campaign.numbers[fields.faction] ?? 1;
    const unit = { id: campaign.nextId, number, name: `${ordinal(number)} ${echelonOf(1).name}`, ...fields };
    return {
        unit,
        campaign: {
            ...campaign,
            units: [...campaign.units, unit],
            nextId: campaign.nextId + 1,
            numbers: { ...campaign.numbers, [fields.faction]: number + 1 },
        },
    };
}

/**
 * Starting units of every faction: a group of UNITS.start.capitalBattalions
 * on its capital, then groups of UNITS.start.battalions (regiments) placed
 * by `placement`:
 *  - 'cities': UNITS.start.cityRegiments.cities on each of its `cities`
 *    (province ids of the towns) and on its capital;
 *  - 'frontline': one on every province touching another faction's land,
 *    and UNITS.start.cityRegiments.frontline on each town and the capital;
 *  - default (campaigns from before the new game menu): one per
 *    UNITS.provincesPerUnit provinces, on border provinces first.
 * Deterministic for a given map.
 * @param {import('./mapgen.js').GameMap} map
 * @param {{ placement?: 'cities'|'frontline', cities?: number[] }} [options]
 * @returns {Campaign}
 */
export function deployUnits(map, { placement, cities = [] } = {}) {
    const rng = createRng(`${map.seed}:units`);
    const { start } = UNITS;
    let campaign = { seed: map.seed, units: [], nextId: 1, numbers: {}, owners: map.provinces.map((p) => p.owner), battles: 0, log: [] };
    const towns = new Set(cities);

    for (const faction of map.factions) {
        const owned = map.provinces.filter((p) => p.owner === faction.id);
        // A group of `count` battalions
        const deploy = (province, count) => {
            const fields = { faction: faction.id, province, strength: start.strength, motivation: start.motivation };
            const ids = [];
            for (let i = 0; i < count; i++) {
                const added = addUnit(campaign, fields);
                [campaign, ids[i]] = [added.campaign, added.unit.id];
            }
            if (count > 1) campaign = stackUnits(campaign, ids[0], ids.slice(1));
        };
        deploy(faction.capital, start.capitalBattalions);

        const isFront = (p) => p.neighbours.some((n) => map.provinces[n].owner !== faction.id);
        const others = owned.filter((p) => p.id !== faction.capital);
        if (placement === 'cities' || placement === 'frontline') {
            if (placement === 'frontline') for (const p of others.filter(isFront)) deploy(p.id, start.battalions);
            const cityProvinces = [faction.capital, ...others.filter((p) => towns.has(p.id)).map((p) => p.id)];
            for (const id of cityProvinces) for (let i = 0; i < start.cityRegiments[placement]; i++) deploy(id, start.battalions);
        } else {
            const candidates = [...rng.shuffle(others.filter(isFront)), ...rng.shuffle(others.filter((p) => !isFront(p)))];
            const chosen = candidates.slice(0, Math.min(Math.floor(owned.length / UNITS.provincesPerUnit), candidates.length));
            for (const p of chosen) deploy(p.id, start.battalions);
        }
    }
    return campaign;
}

/** Moves (or attacks) a unit has left today. */
export function movesLeft(unit) {
    return Math.max(0, UNITS.movesPerDay - (unit.movesUsed ?? 0));
}

/**
 * A new day: every unit gets its moves back.
 * @param {Campaign} campaign
 * @param {(unit: Unit) => boolean} [which] Only these units (all by default).
 * @returns {Campaign}
 */
export function refreshMoves(campaign, which = () => true) {
    return { ...campaign, units: campaign.units.map((u) => (which(u) && u.movesUsed ? { ...u, movesUsed: 0 } : u)) };
}

/**
 * Stack units `otherIds` with unit `unitId`: together they make a new
 * group, with the first one's id and number, which keeps each of them as it
 * was (a group stays that group), so a split gives them back: a brigade
 * stacked with a battalion splits into that brigade and that battalion.
 * The group keeps the moves already used by any (stacking cannot give
 * moves back).
 * @param {Campaign} campaign
 * @param {number} unitId
 * @param {number|number[]} otherIds
 * @returns {Campaign}
 */
export function stackUnits(campaign, unitId, otherIds) {
    const ids = [].concat(otherIds);
    const a = campaign.units.find((u) => u.id === unitId);
    const others = ids.map((id) => campaign.units.find((u) => u.id === id));
    const members = [a, ...others];
    const movesUsed = Math.max(...members.map((u) => u.movesUsed ?? 0));
    const group = regroup(withMoves({ id: a.id, number: a.number, faction: a.faction, province: a.province, members }, movesUsed));
    return { ...campaign, units: campaign.units.filter((u) => !ids.includes(u.id)).map((u) => (u.id === a.id ? group : u)) };
}

/**
 * Split a group back into the units stacked into it, where it stands, each
 * with the group's moves of the day.
 * @param {Campaign} campaign
 * @param {number} unitId
 * @returns {Campaign}
 */
export function splitUnit(campaign, unitId) {
    const group = campaign.units.find((u) => u.id === unitId);
    const members = group.members.map((m) => withMoves({ ...m, province: group.province }, group.movesUsed));
    return { ...campaign, units: campaign.units.flatMap((u) => (u.id === unitId ? members : [u])) };
}

/**
 * Resupply a unit: the strength of each of its battalions goes up by
 * UNITS.strengthenAmount, up to the max.
 * @param {Unit} unit
 * @returns {Unit}
 */
export function strengthenUnit(unit) {
    return eachBattalion(unit, (b) => {
        const strength = Math.min(UNITS.maxStrength, b.strength + UNITS.strengthenAmount);
        // (a recruit brought to full strength has nothing left to drill for)
        if (strength < UNITS.maxStrength || !b.recruit) return { ...b, strength };
        const { recruit: _done, ...rest } = b;
        return { ...rest, strength };
    });
}

/**
 * A campaign saved before groups: each unit of n battalions (`size`)
 * becomes a battalion, or a group of n battalions as strong, the first
 * one keeping the unit's id and number. Others are returned as they are.
 * @param {Campaign} campaign
 * @returns {Campaign}
 */
export function upgradeCampaign(campaign) {
    if (!campaign.units.some((u) => 'size' in u)) return campaign;
    let c = { ...campaign, units: [], numbers: { ...campaign.numbers } };
    for (const { size, ...unit } of campaign.units) {
        const number = Number.parseInt(unit.name, 10) || unit.id;
        const first = { ...unit, number, name: `${ordinal(number)} ${echelonOf(1).name}` };
        c = { ...c, units: [...c.units, first] };
        const { faction, province, strength, motivation } = unit;
        const ids = [];
        for (let i = 1; i < size; i++) {
            const added = addUnit(c, { faction, province, strength, motivation });
            [c, ids[i - 1]] = [added.campaign, added.unit.id];
        }
        if (ids.length) c = stackUnits(c, first.id, ids);
    }
    return c;
}

/** Units standing in a province. */
export function unitsIn(campaign, provinceId) {
    return campaign.units.filter((u) => u.province === provinceId);
}
