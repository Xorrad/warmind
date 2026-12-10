/**
 * @file The whole daily turn, run in the browser: for every day that ended
 * since the last settlement, credit the player's points, let the enemy
 * factions play, then end the day for the units (recruits drill, trained
 * battalions arrive, every unit gets its move back: recruit.js endOfDay).
 *
 * Day boundaries follow the local time of the JavaScript runtime: in the
 * browser, the player's own time zone.
 */

import { campaignMap } from './setup.js';
import { ownedMap } from './units.js';
import { playDay } from './ai.js';
import { endOfDay } from './recruit.js';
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
 * @property {(import('./units.js').Unit & { day: string })[]} [recruits] The player's battalions
 *   that arrived from training, with the day they arrived at the end of.
 * @property {(import('./encirclement.js').Starved & { day: string })[]} [starved] The player's
 *   units that lost strength encircled, each day.
 * @property {import('./replay.js').Replay} [replay] How to replay the days on the map.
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

    let played = campaign;
    const reports = [];
    const recruits = [];
    const starved = [];
    // What happened, to replay it on the map (replay.js): the campaign as
    // it was, and each day's enemy turns (its log left out: not replayed)
    const replay = { start: { ...campaign, log: [] }, days: [] };
    for (const { day, ceasefire } of result.granted) {
        // (the enemy rests on ceasefire days)
        if (!ceasefire) {
            const enemy = playDay(played, baseMap, day);
            played = enemy.campaign;
            reports.push(...enemy.reports);
            replay.days.push({ day, turns: enemy.turns });
        } else replay.days.push({ day, turns: [] });
        const ended = endOfDay(played, baseMap);
        played = ended.campaign;
        recruits.push(...ended.arrived.filter((u) => u.faction === player.id).map((u) => ({ ...u, day })));
        starved.push(...ended.starved.filter((u) => u.faction === player.id).map((u) => ({ ...u, day })));
    }
    return {
        state: { ...withMedals, ledger: credited(result.ledger), campaign: played },
        settlement: { granted: result.granted, reports, medals: projects.awarded, recruits, starved, replay },
        medals: projects.awarded,
    };
}
