/**
 * @file Enemy faction turns.
 *
 * A simple greedy AI (see AI in config.js). Each settled day, every faction
 * but the player's earns action points and spends them on actions that go
 * through the same validateAction() / applyAction() as the player's, in
 * this order of preference:
 *  1. breaking out of a pocket (encirclement.js): an attack on a province
 *     joining the pocket to its supplied land, if at least AI.breakoutOdds;
 *  2. holding a neck: a unit moves into an own province the enemy
 *     outnumbers there, whose loss would cut units off;
 *  3. the attack with the best score: its odds, less a penalty for a
 *     province sticking into enemy land, if at least AI.minOdds. Only the
 *     units needed for AI.enoughOdds join, strongest first, and a province
 *     facing other enemy units keeps one of its units;
 *  4. resupplying its weakest front unit;
 *  5. raising a battalion while its army is small for its land
 *     (AI.armyPerProvince), in its town nearest the front;
 *  6. merging two small units standing together;
 *  7. spreading units along the front: from the interior (or a front
 *     province with more than it needs) one step towards the front
 *     province that most needs them (the enemy power facing it, against
 *     its own), nearer ones first.
 * Everything is deterministic for a given campaign and day.
 */

import { AI, POINTS, TERRAINS } from './config.js';
import { validateAction, applyAction, attackTargets, possibleAttackers, moveCost } from './actions.js';
import { battleForces, winChance, unitPower } from './combat.js';
import { ownerOf, refreshMoves, battalionCount, movesLeft } from './units.js';
import { encircledUnits, suppliedProvinces } from './encirclement.js';
import { armySize, recruitProvinces } from './recruit.js';

/** Provinces a faction owns. */
function ownedProvinces(campaign, map, faction) {
    return map.provinces.filter((p) => ownerOf(campaign, map, p.id) === faction);
}

/** Daily action points of an AI faction. */
export function aiIncome(campaign, map, faction) {
    const owned = ownedProvinces(campaign, map, faction).length;
    return Math.round((POINTS.base + POINTS.perProvince * owned) * AI.incomeFactor);
}

/** Whether a province of the faction touches another faction's land. */
function isFront(campaign, map, faction, provinceId) {
    return map.provinces[provinceId].neighbours.some(
        (n) => TERRAINS[map.provinces[n].terrain].passable && ownerOf(campaign, map, n) !== faction,
    );
}

/** Passable provinces of the faction. */
const ownLand = (campaign, map, faction) => (id) => TERRAINS[map.provinces[id].terrain].passable && ownerOf(campaign, map, id) === faction;

/**
 * Cheapest ways (in action points: rivers without a bridge cost more) from
 * a province through the faction's own land: for each province reached,
 * its cost and the first step towards it.
 * @returns {Map<number, { cost: number, first: number|null }>}
 */
function waysFrom(campaign, map, faction, from) {
    const own = ownLand(campaign, map, faction);
    const ways = new Map([[from, { cost: 0, first: null }]]);
    const done = new Set();
    for (;;) {
        // (few provinces: the cheapest open one, by a plain scan)
        let id = null;
        for (const [k, w] of ways) if (!done.has(k) && (id === null || w.cost < ways.get(id).cost)) id = k;
        if (id === null) return ways;
        done.add(id);
        for (const n of map.provinces[id].neighbours) {
            if (done.has(n) || !own(n)) continue;
            const cost = ways.get(id).cost + moveCost(map, id, map.provinces[n]);
            if (cost < (ways.get(n)?.cost ?? Infinity)) ways.set(n, { cost, first: ways.get(id).first ?? n });
        }
    }
}

/** Power of the units of a faction in a province (or of its enemies, `enemies`). */
function powerIn(campaign, faction, provinceId, enemies = false) {
    return campaign.units
        .filter((u) => u.province === provinceId && (u.faction === faction) !== enemies)
        .reduce((sum, u) => sum + unitPower(u), 0);
}

/** The enemy power next to a province (but in `except`). */
function threatTo(campaign, map, faction, provinceId, except = null) {
    return map.provinces[provinceId].neighbours
        .filter((n) => n !== except && ownerOf(campaign, map, n) !== faction)
        .reduce((sum, n) => sum + powerIn(campaign, faction, n, true), 0);
}

/**
 * Units of the faction that may join an attack on a province: next to it,
 * with a move left; a province facing other enemy units keeps one (its
 * strongest) to hold it.
 */
function freeAttackers(campaign, map, faction, to) {
    const byProvince = new Map();
    for (const u of possibleAttackers(campaign, map, faction, to)) byProvince.set(u.province, [...(byProvince.get(u.province) ?? []), u]);
    const free = [];
    for (const [province, units] of byProvince) {
        const here = campaign.units.filter((u) => u.faction === faction && u.province === province);
        const keep = threatTo(campaign, map, faction, province, to) > 0;
        // (units that cannot move stay anyway; otherwise the strongest one stays)
        const staying = here.length - units.length;
        const sorted = [...units].sort((a, b) => unitPower(b) - unitPower(a));
        free.push(...(keep && !staying ? sorted.slice(1) : sorted));
    }
    return free.sort((a, b) => unitPower(b) - unitPower(a) || a.id - b.id);
}

/**
 * The attackers to send against a province, the strongest first, until the
 * odds reach AI.enoughOdds (or all of them).
 */
function attackPlan(campaign, map, faction, to, candidates) {
    const chosen = [];
    let plan = null;
    for (const u of candidates) {
        chosen.push(u.id);
        const f = battleForces(campaign, map, chosen, to);
        plan = {
            action: { type: 'attack', unitIds: [...chosen], to },
            chance: winChance(f.attackPower, f.defensePower),
            defense: f.defensePower,
        };
        if (plan.chance >= AI.enoughOdds) break;
    }
    return plan;
}

/** How far a province would stick into enemy land once taken: its enemy neighbours beyond its own. */
function salient(campaign, map, faction, to) {
    const land = map.provinces[to].neighbours.filter((n) => TERRAINS[map.provinces[n].terrain].passable);
    const own = land.filter((n) => ownerOf(campaign, map, n) === faction).length;
    return Math.max(0, land.length - own - own);
}

/** The attack with the best score the faction could make now. */
function bestAttack(campaign, map, faction) {
    const targets = new Set(campaign.units.filter((u) => u.faction === faction).flatMap((u) => attackTargets(campaign, map, u.id)));
    let best = null;
    for (const to of targets) {
        const plan = attackPlan(campaign, map, faction, to, freeAttackers(campaign, map, faction, to));
        if (!plan) continue;
        const score = plan.chance - AI.salientPenalty * salient(campaign, map, faction, to);
        // Prefer a better score, then weaker defences
        if (!best || score > best.score || (score === best.score && plan.defense < best.defense)) best = { ...plan, score };
    }
    return best;
}

/**
 * A breakout: an attack on an enemy province next to one of the faction's
 * pockets, on the shortest way to its supplied land (or to a capital: it
 * would supply the pocket), with every unit that can join (from the pocket
 * and from outside). The nearest way first, then the best odds.
 */
function breakout(campaign, map, faction) {
    const pocketed = encircledUnits(campaign, map);
    const pockets = new Set(campaign.units.filter((u) => u.faction === faction && pocketed.has(u.id)).map((u) => u.province));
    if (!pockets.size) return null;
    const supplied = suppliedProvinces(campaign, map, faction);
    // Steps from each passable province to the supplied land (or a capital), over any land
    const steps = new Map();
    const queue = map.provinces.filter((p) => supplied.has(p.id) || p.isCapital).map((p) => p.id);
    for (const id of queue) steps.set(id, 0);
    for (let i = 0; i < queue.length; i++) {
        for (const n of map.provinces[queue[i]].neighbours) {
            if (steps.has(n) || !TERRAINS[map.provinces[n].terrain].passable) continue;
            steps.set(n, steps.get(queue[i]) + 1);
            queue.push(n);
        }
    }
    let best = null;
    for (const p of pockets) {
        for (const to of map.provinces[p].neighbours) {
            if (!TERRAINS[map.provinces[to].terrain].passable || ownerOf(campaign, map, to) === faction || !steps.has(to)) continue;
            const units = possibleAttackers(campaign, map, faction, to).map((u) => u.id);
            if (!units.length) continue;
            const f = battleForces(campaign, map, units, to);
            const chance = winChance(f.attackPower, f.defensePower);
            const far = steps.get(to);
            if (!best || far < best.far || (far === best.far && chance > best.chance))
                best = { action: { type: 'attack', unitIds: units, to }, chance, far };
        }
    }
    return best;
}

/**
 * A neck to hold: an own province the enemy facing it outnumbers, whose
 * loss would cut units of the faction off from supply; and a unit next to
 * it (not in a province as threatened) to move in.
 */
function neckToHold(campaign, map, faction) {
    const own = ownLand(campaign, map, faction);
    const supplied = suppliedProvinces(campaign, map, faction);
    const held = new Set(campaign.units.filter((u) => u.faction === faction).map((u) => u.province));
    const necks = [];
    for (const p of map.provinces) {
        if (!own(p.id) || !supplied.has(p.id)) continue;
        const threat = threatTo(campaign, map, faction, p.id);
        if (threat <= powerIn(campaign, faction, p.id) * AI.holdRatio) continue;
        // Would losing it cut off provinces holding units?
        const without = { ...campaign, owners: { ...campaign.owners, [p.id]: -1 } };
        const after = suppliedProvinces(without, map, faction);
        const cut = [...held].filter((id) => id !== p.id && supplied.has(id) && !after.has(id)).length;
        if (cut) necks.push({ province: p.id, need: threat - powerIn(campaign, faction, p.id), cut });
    }
    necks.sort((a, b) => b.cut - a.cut || b.need - a.need);
    for (const neck of necks) {
        const helper = campaign.units
            .filter(
                (u) =>
                    u.faction === faction &&
                    movesLeft(u) > 0 &&
                    u.province !== neck.province &&
                    map.provinces[u.province].neighbours.includes(neck.province) &&
                    // (not from a province as much in danger)
                    threatTo(campaign, map, faction, u.province) < powerIn(campaign, faction, u.province) - unitPower(u) + 1e-9,
            )
            .sort((a, b) => unitPower(b) - unitPower(a))[0];
        if (helper) return { type: 'move', unitId: helper.id, to: neck.province };
    }
    return null;
}

/**
 * What a province wants (the enemy power facing it × AI.coverRatio, less
 * its own, and less any battalions in training there), -Infinity off the
 * front.
 */
function frontNeed(campaign, map, faction, provinceId) {
    if (!isFront(campaign, map, faction, provinceId)) return -Infinity;
    const training = (campaign.training ?? []).filter((t) => t.faction === faction && t.province === provinceId).length;
    return threatTo(campaign, map, faction, provinceId) * AI.coverRatio - powerIn(campaign, faction, provinceId) - training * 0.5;
}

/**
 * A move spreading the faction's units along its front: for each front
 * province, its need (the enemy power facing it × AI.coverRatio, less its
 * own); a unit of the interior goes one step towards the front province
 * with the best need for its distance, one on a front province with more
 * than it needs to a neighbouring one in need.
 */
function spreadMove(campaign, map, faction, affordable) {
    const units = campaign.units.filter((u) => u.faction === faction && movesLeft(u) > 0);
    const fronts = map.provinces.filter((p) => ownLand(campaign, map, faction)(p.id) && isFront(campaign, map, faction, p.id));
    if (!fronts.length) return null;
    const need = new Map(fronts.map((p) => [p.id, frontNeed(campaign, map, faction, p.id)]));
    const moves = [];
    for (const u of units) {
        const ways = waysFrom(campaign, map, faction, u.province);
        if (!need.has(u.province)) {
            // Interior: towards the front most in need, for its distance
            let best = null;
            for (const [id, n] of need) {
                const way = ways.get(id);
                if (!way || way.first === null) continue;
                const score = n - AI.distanceWeight * way.cost;
                if (!best || score > best.score) best = { score, to: way.first };
            }
            if (best) moves.push({ unit: u, to: best.to, score: best.score + AI.interiorBonus });
        } else {
            // On the front: only with more than it needs (or too many
            // battalions in one place), to a neighbour needing more
            const here = campaign.units.filter((o) => o.faction === faction && o.province === u.province);
            if (here.length < 2) continue;
            const crowded = here.reduce((n, o) => n + battalionCount(o), 0) > AI.maxPerProvince;
            if (!crowded && -need.get(u.province) < unitPower(u)) continue;
            for (const n of map.provinces[u.province].neighbours) {
                if (!need.has(n) || ways.get(n)?.first !== n) continue;
                if (!crowded && need.get(n) <= 0) continue;
                if (need.get(n) <= need.get(u.province) + unitPower(u)) continue;
                moves.push({ unit: u, to: n, score: need.get(n) - AI.distanceWeight * ways.get(n).cost });
            }
        }
    }
    moves.sort((a, b) => b.score - a.score || a.unit.id - b.unit.id);
    for (const m of moves) {
        const action = { type: 'move', unitId: m.unit.id, to: m.to };
        if (affordable(action)) return action;
    }
    return null;
}

/** The next action the faction wants to take, or null. */
function chooseAction(campaign, map, faction, balance) {
    const affordable = (action) => validateAction(campaign, map, { faction, balance }, action).ok;
    const units = campaign.units.filter((u) => u.faction === faction);

    const out = breakout(campaign, map, faction);
    if (out && out.chance >= AI.breakoutOdds && affordable(out.action)) return out.action;

    const neck = neckToHold(campaign, map, faction);
    if (neck && affordable(neck)) return neck;

    const attack = bestAttack(campaign, map, faction);
    if (attack && attack.chance >= AI.minOdds && affordable(attack.action)) return attack.action;

    const weak = units
        .filter((u) => u.strength < AI.strengthenBelow && isFront(campaign, map, faction, u.province))
        .sort((a, b) => a.strength - b.strength)[0];
    if (weak && affordable({ type: 'strengthen', unitId: weak.id })) return { type: 'strengthen', unitId: weak.id };

    const owned = ownedProvinces(campaign, map, faction);
    if (armySize(campaign, faction) < AI.armyPerProvince * owned.length) {
        const towns = recruitProvinces(map);
        // (the town whose front most needs troops: the recruit is where it is needed)
        const where = owned
            .filter((p) => towns.has(p.id))
            .map((p) => ({ p, need: frontNeed(campaign, map, faction, p.id) }))
            .sort((a, b) => b.need - a.need || a.p.id - b.p.id)[0]?.p;
        if (where && affordable({ type: 'recruit', province: where.id })) return { type: 'recruit', province: where.id };
    }

    for (const a of units) {
        const b = units.find((o) => o.id !== a.id && o.province === a.province && battalionCount(a) + battalionCount(o) <= AI.stackUpTo);
        if (b && affordable({ type: 'stack', unitId: a.id, otherId: b.id })) return { type: 'stack', unitId: a.id, otherId: b.id };
    }

    return spreadMove(campaign, map, faction, affordable);
}

/**
 * One faction's turn: spend its action points.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {number} faction
 * @returns {{ campaign: import('./units.js').Campaign, actions: object[] }}
 */
export function playFaction(campaign, map, faction) {
    const actions = [];
    let balance = campaign.ai?.[faction] ?? 0;
    for (let i = 0; i < AI.maxActions; i++) {
        const action = chooseAction(campaign, map, faction, balance);
        if (!action) break;
        const v = validateAction(campaign, map, { faction, balance }, action);
        if (!v.ok) break;
        campaign = applyAction(campaign, action, map);
        balance -= v.cost;
        actions.push(action);
    }
    return { campaign: { ...campaign, ai: { ...campaign.ai, [faction]: balance } }, actions };
}

/**
 * A day of enemy turns: every AI faction still holding land earns its
 * income, then plays, in faction order.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {string} day YYYY-MM-DD, recorded on the reports.
 * @returns {{ campaign: import('./units.js').Campaign, reports: object[], turns: { faction: number, actions: object[] }[] }}
 *   turns: what each faction did, in order (to replay the day: replay.js).
 */
export function playDay(campaign, map, day) {
    const battlesStart = campaign.battles ?? 0;
    const turns = [];
    for (const faction of map.factions) {
        if (faction.isPlayer || ownedProvinces(campaign, map, faction.id).length === 0) continue;
        const income = aiIncome(campaign, map, faction.id);
        // Savings stop at maxSavingsDays of income (a larger bank, like the
        // starting points of a hard game, is kept but does not grow)
        const bank = campaign.ai?.[faction.id] ?? 0;
        const saved = Math.max(bank, Math.min(bank + income, income * AI.maxSavingsDays));
        const rested = refreshMoves(campaign, (u) => u.faction === faction.id);
        const turn = playFaction({ ...rested, ai: { ...rested.ai, [faction.id]: saved } }, map, faction.id);
        campaign = turn.campaign;
        if (turn.actions.length) turns.push({ faction: faction.id, actions: turn.actions });
    }
    // The battles of the day are the last ones of the log
    const fought = (campaign.battles ?? 0) - battlesStart;
    const reports = fought ? campaign.log.slice(-fought).map((r) => ({ ...r, day })) : [];
    return { campaign, reports, turns };
}

/**
 * Enemy turns for several settled days, in order.
 * @param {import('./units.js').Campaign} campaign
 * @param {import('./mapgen.js').GameMap} map
 * @param {string[]} days
 */
export function playDays(campaign, map, days) {
    const reports = [];
    for (const day of days) {
        const result = playDay(campaign, map, day);
        campaign = result.campaign;
        reports.push(...result.reports);
    }
    return { campaign, reports };
}
