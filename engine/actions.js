/**
 * @file Validate and apply player/AI actions.
 *
 * An action is a plain object, e.g. { type: 'move', unitId, to }. Every
 * action goes through validateAction() (is it allowed, what does it cost)
 * before applyAction() changes the campaign. Both are pure.
 *
 * Supported: move, attack, strengthen, stack, split, relocate ({ type:
 * 'relocate', unitId, to }: along roads, see roads.js), recruit ({ type:
 * 'recruit', province }: see recruit.js).
 *
 * Rivers: moving or attacking across a river (rivers.js) where no road
 * bridges it (settlements.js) costs ACTION_COSTS.riverCrossing times as
 * much.
 */

import { TERRAINS, UNITS, ACTION_COSTS } from './config.js';
import { stackUnits, splitUnit, strengthenUnit, battalionCount, ownerOf, movesLeft } from './units.js';
import { resolveBattle } from './combat.js';
import { createRng } from './rng.js';
import { riverBetween } from './rivers.js';
import { bridgeBetween } from './settlements.js';
import { recruit, recruitCost, recruitError } from './recruit.js';
import { relocateTargets } from './roads.js';

/**
 * Whether units may enter or be stationed in a province. Impassable
 * provinces (mountain ranges, seas) can never hold a unit.
 * @param {import('./mapgen.js').Province} province
 * @returns {boolean}
 */
export function isPassable(province) {
    return TERRAINS[province.terrain].passable;
}

/**
 * Whether a unit can move from one province to another in a single step:
 * the provinces must be adjacent (not separated by a mountain range) and
 * the destination must be passable.
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} fromId
 * @param {number} toId
 * @returns {boolean}
 */
export function canMove(map, fromId, toId) {
    const from = map.provinces[fromId];
    const to = map.provinces[toId];
    if (!from || !to) return false;
    return isPassable(from) && isPassable(to) && from.neighbours.includes(toId);
}

/**
 * @typedef {{ type: 'move', unitId: number, to: number }
 *   | { type: 'strengthen', unitId: number }
 *   | { type: 'stack', unitId: number, otherIds: number[] }  (or one `otherId`)
 *   | { type: 'split', unitId: number }
 *   | { type: 'relocate', unitId: number, to: number }
 *   | { type: 'attack', unitIds: number[], to: number }} Action
 *
 * An attack can also be written { type: 'attack', unitId, to } for a single
 * unit.
 *
 * @typedef {{ ok: true, cost: number } | { ok: false, reason: string, cost?: number }} Validation
 */

/** Whether going between two provinces crosses a river that no road bridges. */
export function unbridgedRiver(map, from, to) {
    return riverBetween(map, from, to) && !bridgeBetween(map, from, to);
}

/**
 * Cost of moving from a province into a neighbour: base move cost × the
 * terrain's moveCost, × riverCrossing across an unbridged river.
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} from Province id.
 * @param {import('./mapgen.js').Province} to
 */
export function moveCost(map, from, to) {
    const river = unbridgedRiver(map, from, to.id) ? ACTION_COSTS.riverCrossing : 1;
    return ACTION_COSTS.move * (TERRAINS[to.terrain].moveCost ?? 1) * river;
}

/** Units taking part in an attack action. */
export function attackersOf(action) {
    return action.unitIds ?? [action.unitId];
}

/** Cost of an attack with `count` units (× riverCrossing if `acrossRiver`). */
export function attackCost(count, acrossRiver = false) {
    return (ACTION_COSTS.attack + ACTION_COSTS.attackExtraUnit * Math.max(0, count - 1)) * (acrossRiver ? ACTION_COSTS.riverCrossing : 1);
}

/**
 * Cost of an attack by these units on a province: dearer if any of them
 * crosses an unbridged river.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number[]} unitIds
 * @param {number} to Province id.
 */
export function attackCostFor(campaign, map, unitIds, to) {
    const across = unitIds.some((id) => {
        const unit = campaign.units.find((u) => u.id === id);
        return unit && unbridgedRiver(map, unit.province, to);
    });
    return attackCost(Math.max(1, unitIds.length), across);
}

/**
 * Check an attack: every unit must be the faction's own and stand next to
 * the target, an enemy (passable) province.
 */
function validateAttack(campaign, map, { faction, balance }, action) {
    const ids = attackersOf(action);
    if (!ids.length) return { ok: false, reason: 'Pick at least one unit to attack with.' };
    if (new Set(ids).size !== ids.length) return { ok: false, reason: 'A unit can only join an attack once.' };
    const to = map.provinces[action.to];
    if (!to) return { ok: false, reason: 'Pick a province to attack.' };
    if (!isPassable(to)) return { ok: false, reason: `${to.name} is impassable.` };
    if (ownerOf(campaign, map, to.id) === faction) return { ok: false, reason: `${to.name} is already yours.` };
    for (const id of ids) {
        const unit = campaign.units.find((u) => u.id === id);
        if (!unit) return { ok: false, reason: 'This unit no longer exists.' };
        if (unit.faction !== faction) return { ok: false, reason: 'This unit belongs to another faction.' };
        if (!canMove(map, unit.province, to.id)) return { ok: false, reason: `${unit.name} is not next to ${to.name}.` };
        if (!movesLeft(unit)) return { ok: false, reason: `${unit.name} has already moved today.` };
    }
    const cost = attackCostFor(campaign, map, ids, to.id);
    if (cost > balance) return { ok: false, cost, reason: `Needs ${cost} AP, you have ${balance}.` };
    return { ok: true, cost };
}

/**
 * Check an action for a faction with `balance` action points.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {{ faction: number, balance: number, ceasefire?: boolean }} actor ceasefire: today is a
 *   ceasefire day (no attacks).
 * @param {Action} action
 * @returns {Validation}
 */
export function validateAction(campaign, map, { faction, balance, ceasefire }, action) {
    if (action.type === 'attack') {
        if (ceasefire) return { ok: false, reason: 'No attacks during the ceasefire.' };
        return validateAttack(campaign, map, { faction, balance }, action);
    }
    if (action.type === 'recruit') {
        const problem = recruitError(campaign, map, faction, action.province);
        if (problem) return { ok: false, reason: problem };
        const cost = recruitCost(campaign, faction);
        if (cost > balance) return { ok: false, cost, reason: `Needs ${cost} AP, you have ${balance}.` };
        return { ok: true, cost };
    }
    const unit = campaign.units.find((u) => u.id === action.unitId);
    if (!unit) return { ok: false, reason: 'This unit no longer exists.' };
    if (unit.faction !== faction) return { ok: false, reason: 'This unit belongs to another faction.' };

    let cost;
    switch (action.type) {
        case 'move': {
            const to = map.provinces[action.to];
            if (!to || to.id === unit.province) return { ok: false, reason: 'Pick a province to move to.' };
            if (!canMove(map, unit.province, to.id)) {
                return { ok: false, reason: isPassable(to) ? `${to.name} is not next to the unit.` : `${to.name} is impassable.` };
            }
            if (ownerOf(campaign, map, to.id) !== faction)
                return { ok: false, reason: `${to.name} is held by another faction: it has to be attacked.` };
            if (!movesLeft(unit)) return { ok: false, reason: `${unit.name} has already moved today.` };
            cost = moveCost(map, unit.province, to);
            break;
        }
        case 'relocate': {
            const to = map.provinces[action.to];
            if (!to || to.id === unit.province) return { ok: false, reason: 'Pick a province to relocate to.' };
            if (!movesLeft(unit)) return { ok: false, reason: `${unit.name} has already moved today.` };
            if (!relocateTargets(campaign, map, unit.id).some((x) => x.province === to.id))
                return { ok: false, reason: `No road of yours leads to ${to.name} from here.` };
            cost = ACTION_COSTS.relocate;
            break;
        }
        case 'strengthen':
            if (unit.strength >= UNITS.maxStrength) return { ok: false, reason: 'The unit is already fully equipped.' };
            cost = ACTION_COSTS.strengthen;
            break;
        case 'stack': {
            const ids = stackedOf(action);
            const others = ids.map((id) => campaign.units.find((u) => u.id === id));
            if (!ids.length || new Set(ids).size !== ids.length || others.some((o) => !o || o.id === unit.id))
                return { ok: false, reason: 'Pick other units to stack with.' };
            if (others.some((o) => o.faction !== faction)) return { ok: false, reason: 'Only your own units can be stacked.' };
            if (others.some((o) => o.province !== unit.province))
                return { ok: false, reason: 'The units must stand in the same province.' };
            if (others.reduce((n, o) => n + battalionCount(o), battalionCount(unit)) > UNITS.maxBattalions)
                return { ok: false, reason: `A group cannot hold more than ${UNITS.maxBattalions} battalions.` };
            cost = ACTION_COSTS.stack * others.length;
            break;
        }
        case 'split':
            if (!unit.members) return { ok: false, reason: 'Only a group can be split: this is a single battalion.' };
            cost = ACTION_COSTS.split;
            break;
        default:
            return { ok: false, reason: `Unknown action "${action.type}".` };
    }
    if (cost > balance) return { ok: false, cost, reason: `Needs ${cost} AP, you have ${balance}.` };
    return { ok: true, cost };
}

/** The units a stack action stacks with its unit. */
const stackedOf = (action) => [].concat(action.otherIds ?? action.otherId ?? []);

/**
 * Apply a validated action. Does not touch action points: the caller
 * deducts the cost returned by validateAction(). Attacks need the map and
 * add their report to campaign.log.
 * @param {import('./units.js').Campaign} campaign
 * @param {Action} action
 * @param {import('./mapgen.js').GameMap} [map]
 * @returns {import('./units.js').Campaign}
 */
export function applyAction(campaign, action, map) {
    const unit = campaign.units.find((u) => u.id === action.unitId);
    const replace = (updated) => campaign.units.map((u) => (u.id === updated.id ? updated : u));
    switch (action.type) {
        case 'move':
            return { ...campaign, units: replace({ ...unit, province: action.to, movesUsed: (unit.movesUsed ?? 0) + 1 }) };
        case 'relocate':
            return { ...campaign, units: replace({ ...unit, province: action.to, movesUsed: (unit.movesUsed ?? 0) + 1 }) };
        case 'strengthen':
            return { ...campaign, units: replace(strengthenUnit(unit)) };
        case 'stack':
            return stackUnits(campaign, unit.id, stackedOf(action));
        case 'attack': {
            // Rolls seeded by the map and the battle number: replayable
            const rng = createRng(`${campaign.seed}:battle:${campaign.battles ?? 0}`);
            const ids = new Set(attackersOf(action));
            // Attacking uses the day's move of every attacker (before the
            // battle: a group that loses all but one member becomes it)
            const tired = {
                ...campaign,
                units: campaign.units.map((u) => (ids.has(u.id) ? { ...u, movesUsed: (u.movesUsed ?? 0) + 1 } : u)),
            };
            return resolveBattle(tired, map, [...ids], action.to, rng).campaign;
        }
        case 'split':
            return splitUnit(campaign, unit.id);
        case 'recruit':
            return recruit(campaign, ownerOf(campaign, map, action.province), action.province);
        default:
            throw new Error(`Cannot apply action "${action.type}".`);
    }
}

/**
 * Provinces a unit could move to right now, with their cost (affordable or
 * not).
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} unitId
 * @returns {{ province: number, cost: number }[]}
 */
export function moveTargets(campaign, map, unitId) {
    const unit = campaign.units.find((u) => u.id === unitId);
    if (!unit || !movesLeft(unit)) return [];
    return map.provinces[unit.province].neighbours
        .map((id) => map.provinces[id])
        .filter((p) => isPassable(p) && ownerOf(campaign, map, p.id) === unit.faction)
        .map((p) => ({ province: p.id, cost: moveCost(map, unit.province, p) }));
}

/**
 * Enemy provinces a unit could attack right now.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} unitId
 * @returns {number[]} Province ids.
 */
export function attackTargets(campaign, map, unitId) {
    const unit = campaign.units.find((u) => u.id === unitId);
    if (!unit || !movesLeft(unit)) return [];
    return map.provinces[unit.province].neighbours.filter(
        (id) => isPassable(map.provinces[id]) && ownerOf(campaign, map, id) !== unit.faction,
    );
}

/**
 * The faction's units that could join an attack on a province: those
 * standing next to it with a move left today.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} faction
 * @param {number} provinceId
 * @returns {import('./units.js').Unit[]}
 */
export function possibleAttackers(campaign, map, faction, provinceId) {
    return campaign.units.filter((u) => u.faction === faction && movesLeft(u) > 0 && canMove(map, u.province, provinceId));
}
