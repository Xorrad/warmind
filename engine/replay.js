/**
 * @file Replaying settled days on the map, one action after the other: the
 * settlement keeps the campaign as it was and what each enemy faction did
 * (turn.js), and the actions are applied again in the same order. The
 * engine is deterministic (battles are seeded by the campaign and their
 * number), so each step is the state the game went through, and the last
 * one the settled campaign.
 */

import { applyAction } from './actions.js';
import { refreshMoves } from './units.js';
import { endOfDay } from './recruit.js';

/**
 * @typedef {object} Replay
 * @property {import('./units.js').Campaign} start The campaign before the first day.
 * @property {{ day: string, turns: { faction: number, actions: import('./actions.js').Action[] }[] }[]} days
 *
 * @typedef {object} ReplayStep
 * @property {'battle'|'orders'|'day-end'} kind A battle; other orders of
 *   one faction in a row (moves, resupplies...); the end of a day
 *   (encirclement losses, drills, arrivals).
 * @property {number} [faction]
 * @property {import('./actions.js').Action[]} [actions] (orders)
 * @property {import('./combat.js').BattleReport} [report] (battle)
 * @property {import('./units.js').Unit[]} [arrived] (day-end) Battalions out of training.
 * @property {import('./encirclement.js').Starved[]} [starved] (day-end) Units that lost strength encircled.
 * @property {string} day
 * @property {import('./units.js').Campaign} campaign The campaign after the step.
 */

/**
 * The steps of a replay, in order: each battle on its own, the other
 * orders a faction gave between two battles together, then each day's end.
 * @param {import('./mapgen.js').GameMap} map The generated map.
 * @param {Replay} replay
 * @returns {ReplayStep[]}
 */
export function replaySteps(map, { start, days }) {
    const steps = [];
    let campaign = start;
    for (const { day, turns } of days) {
        for (const { faction, actions } of turns) {
            campaign = refreshMoves(campaign, (u) => u.faction === faction);
            let orders = [];
            const flush = () => {
                if (orders.length) steps.push({ kind: 'orders', faction, actions: orders, day, campaign });
                orders = [];
            };
            for (const action of actions) {
                // (the orders before a battle are a step of their own)
                if (action.type === 'attack') flush();
                campaign = applyAction(campaign, action, map);
                if (action.type === 'attack')
                    steps.push({ kind: 'battle', faction, actions: [action], report: { ...campaign.log.at(-1), day }, day, campaign });
                else orders.push(action);
            }
            flush();
        }
        const ended = endOfDay(campaign, map);
        campaign = ended.campaign;
        steps.push({ kind: 'day-end', arrived: ended.arrived, starved: ended.starved, day, campaign });
    }
    return steps;
}
