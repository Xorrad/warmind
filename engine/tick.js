/**
 * @file Daily turn: points, AI, motivation.
 *
 * Days are settled lazily: whenever the campaign is opened, every day that
 * ended since the last settlement is processed once, in order. For now a
 * day only grants its action points; AI turns and unit motivation will
 * hook in here.
 */

import { computeDailyPoints } from './points.js';
import { dayKey, shiftDay, isDoneToday, isCompleted, existsAt, toggleDone } from './tasks.js';
import { isCeasefireDay } from './ceasefire.js';

/**
 * @typedef {object} Ledger
 * @property {number} balance Action points available.
 * @property {string|null} settledThrough Last day (YYYY-MM-DD) already granted;
 *   null for a new campaign.
 */

/** Last instant of a local day. */
export function endOfDay(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d, 23, 59, 59, 999);
}

/**
 * Grant the points of every day that ended since the last settlement.
 * Each day is judged on the task list as it stood at the end of that day;
 * a ceasefire day grants nothing (and costs nothing).
 * A new campaign starts settling from today (no back-pay).
 * @param {Ledger} ledger
 * @param {import('./tasks.js').Task[]} tasks
 * @param {{ provincesOwned: number, now: Date, ceasefires?: import('./ceasefire.js').Ceasefire[] }} context
 * @returns {{ ledger: Ledger, granted: { day: string, points: number, ceasefire?: boolean }[] }}
 */
export function settleDays(ledger, tasks, { provincesOwned, now, ceasefires = [] }) {
    const yesterday = shiftDay(dayKey(now), -1);
    if (ledger.settledThrough === null) return { ledger: { ...ledger, settledThrough: yesterday }, granted: [] };

    const granted = [];
    let balance = ledger.balance;
    for (let day = shiftDay(ledger.settledThrough, 1); day <= yesterday; day = shiftDay(day, 1)) {
        if (isCeasefireDay(ceasefires, day)) {
            granted.push({ day, points: 0, ceasefire: true });
            continue;
        }
        const points = computeDailyPoints(tasks, { provincesOwned, now: endOfDay(day) }).total;
        balance += points;
        granted.push({ day, points });
    }
    const settledThrough = granted.length ? yesterday : ledger.settledThrough;
    return { ledger: { balance, settledThrough }, granted };
}

/**
 * Points the current day will grant if nothing changes before it ends
 * (none on a ceasefire day: then `ceasefire` is true).
 * @param {import('./tasks.js').Task[]} tasks
 * @param {{ provincesOwned: number, now: Date, ceasefires?: import('./ceasefire.js').Ceasefire[] }} context
 * @returns {import('./points.js').PointsBreakdown & { ceasefire?: boolean }}
 */
export function estimateToday(tasks, { provincesOwned, now, ceasefires = [] }) {
    // Judged at the end of the day: a task due later today and still
    // unfinished then counts as overdue, exactly as the settlement will see it
    const breakdown = computeDailyPoints(tasks, { provincesOwned, now: endOfDay(dayKey(now)) });
    if (!isCeasefireDay(ceasefires, dayKey(now))) return breakdown;
    return { ...breakdown, penalties: [], penalty: 0, rawPenalty: 0, capped: false, bonus: 0, overdue: [], total: 0, ceasefire: true };
}

/**
 * What completing each open task right now would add to today's estimate,
 * all effects included: its penalty disappears, the completion bonus grows
 * (until its cap) and, for an overdue task, the day may stop being zeroed.
 * Open tasks are unfinished one-off tasks and daily tasks not done today.
 * @param {import('./tasks.js').Task[]} tasks
 * @param {{ provincesOwned: number, now: Date, ceasefires?: import('./ceasefire.js').Ceasefire[] }} context
 * @returns {Map<string, number>} Task id → points gained (may be 0).
 */
export function completionGains(tasks, context) {
    const current = estimateToday(tasks, context).total;
    const gains = new Map();
    // (a ceasefire day pays nothing, whatever is done)
    if (isCeasefireDay(context.ceasefires, dayKey(context.now))) return gains;
    for (const task of tasks) {
        const open = task.recurring ? !isDoneToday(task, context.now) : !isCompleted(task, context.now);
        // (a project's task adds nothing to the day: the project pays when completed)
        if (!open || !existsAt(task, context.now) || task.projectId) continue;
        const after = tasks.map((t) => (t === task ? toggleDone(t, context.now) : t));
        gains.set(task.id, estimateToday(after, context).total - current);
    }
    return gains;
}
