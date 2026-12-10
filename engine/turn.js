/**
 * @file The whole daily turn, run in the browser: for every day that ended
 * since the last settlement, credit the player's points, let the enemy
 * factions play, then start the new day (every unit gets its move back).
 *
 * Day boundaries follow the local time of the JavaScript runtime: in the
 * browser, the player's own time zone.
 */

import { campaignMap } from './setup.js';
import { ownedMap, refreshMoves } from './units.js';
import { playDays } from './ai.js';
import { settleDays } from './tick.js';
import { settleProjects } from './projects.js';

/**
 * @typedef {object} GameState
 * @property {import('./tasks.js').Task[]} tasks
 * @property {import('./tick.js').Ledger} ledger
 * @property {import('./units.js').Campaign|null} campaign
 * @property {import('./projects.js').Project[]} projects
 * @property {import('./projects.js').Medal[]} medals
 * @property {import('./ceasefire.js').Ceasefire[]} [ceasefires]
 *
 * @typedef {object} Settlement What a settlement brought, for the report.
 * @property {{ day: string, points: number, ceasefire?: boolean }[]} granted
 * @property {object[]} reports Battle reports of the enemy turns (with `day`).
 * @property {import('./projects.js').Medal[]} medals Medals of the projects completed
 *   (and the points each brought, already in the balance).
 */

/**
 * Settle every day that ended before `now`.
 * @param {GameState} state
 * @param {{ now: Date, map?: import('./mapgen.js').GameMap }} context `map` is the
 *   generated map of the campaign's seed, when the caller already has it.
 * @returns {{ state: GameState, settlement: Settlement|null, medals: import('./projects.js').Medal[] }}
 *   settlement is null when no day ended (the state may still change: a new
 *   game starts its count). medals: those awarded now, also in settlement.
 */
export function settleGame(state, { now, map }) {
    const { tasks, ledger, campaign } = state;
    if (!campaign) return { state, settlement: null, medals: [] };
    const baseMap = map ?? campaignMap(campaign);
    const shown = ownedMap(baseMap, campaign);
    const player = shown.factions.find((f) => f.isPlayer);
    const provincesOwned = shown.provinces.filter((p) => p.owner === player.id).length;

    // Projects whose last task was done on a day now ended
    const projects = settleProjects({ projects: state.projects ?? [], tasks, medals: state.medals ?? [] }, now);
    const withMedals = projects.awarded.length ? { ...state, projects: projects.projects, medals: projects.medals } : state;
    // ...and the points they bring
    const bonus = projects.awarded.reduce((sum, m) => sum + m.points, 0);
    const credited = (l) => (bonus ? { ...l, balance: l.balance + bonus } : l);

    const result = settleDays(ledger, tasks, { provincesOwned, now, ceasefires: state.ceasefires });
    if (!result.granted.length) {
        // Unchanged state when nothing moved, so callers can skip saving
        const unchanged = result.ledger.settledThrough === ledger.settledThrough && !bonus;
        return {
            state: unchanged ? withMedals : { ...withMedals, ledger: credited(result.ledger) },
            settlement: null,
            medals: projects.awarded,
        };
    }

    // (the enemy rests on ceasefire days)
    const enemy = playDays(
        campaign,
        baseMap,
        result.granted.filter((g) => !g.ceasefire).map((g) => g.day),
    );
    return {
        state: { ...withMedals, ledger: credited(result.ledger), campaign: refreshMoves(enemy.campaign) },
        settlement: { granted: result.granted, reports: enemy.reports, medals: projects.awarded },
        medals: projects.awarded,
    };
}
