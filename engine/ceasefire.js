/**
 * @file Ceasefires: days off the war, for vacations.
 *
 * A ceasefire runs over whole local days, from its first to its last (both
 * included). On those days:
 *  - the day grants no points and costs none (tick.js);
 *  - the enemy factions do not play (turn.js) and the player cannot attack
 *    (actions.js);
 *  - daily tasks not done keep their streak (tasks.js streakOf).
 * When one is declared, the deadlines of the unfinished one-off tasks due on
 * or after its first day are pushed back by its length; ending it early
 * brings them forward again by the days it did not last.
 *
 * Pure functions: the current time is a parameter.
 */

import { CEASEFIRE } from './config.js';
import { dayKey, shiftDay, isCompleted } from './tasks.js';

/**
 * @typedef {object} Ceasefire
 * @property {string} from First day (YYYY-MM-DD).
 * @property {string} to Last day (YYYY-MM-DD), included.
 * @property {string[]} shifted Ids of the tasks whose deadline it pushed back.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whole days from one day to another (YYYY-MM-DD). */
function daysBetween(a, b) {
    const noon = (key) => Date.UTC(...key.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)), 12);
    return Math.round((noon(b) - noon(a)) / DAY_MS);
}

/** Days a ceasefire lasts. */
export const lengthOf = ({ from, to }) => daysBetween(from, to) + 1;

/**
 * Every ceasefire day.
 * @param {Ceasefire[]} [ceasefires]
 * @returns {Set<string>}
 */
export function ceasefireDays(ceasefires = []) {
    const days = new Set();
    for (const c of ceasefires) for (let day = c.from; day <= c.to; day = shiftDay(day, 1)) days.add(day);
    return days;
}

/** Whether a day (YYYY-MM-DD) is a ceasefire day. */
export const isCeasefireDay = (ceasefires = [], day) => ceasefires.some((c) => c.from <= day && day <= c.to);

/**
 * The ceasefire of today, or the next one planned: the one the player can
 * end or cancel (there is at most one).
 * @param {Ceasefire[]} [ceasefires]
 * @param {Date} now
 * @returns {{ ceasefire: Ceasefire, active: boolean }|null}
 */
export function pendingCeasefire(ceasefires = [], now) {
    const today = dayKey(now);
    const c = ceasefires.find((x) => x.to >= today);
    return c ? { ceasefire: c, active: c.from <= today } : null;
}

/**
 * Ceasefire days spent (or planned) in a calendar year.
 * @param {Ceasefire[]} ceasefires
 * @param {number} year
 */
export function daysUsedIn(ceasefires = [], year) {
    let n = 0;
    for (const day of ceasefireDays(ceasefires)) if (Number(day.slice(0, 4)) === year) n++;
    return n;
}

/** Ceasefire days still available in a calendar year. */
export const daysLeftIn = (ceasefires, year) => Math.max(0, CEASEFIRE.daysPerYear - daysUsedIn(ceasefires, year));

/**
 * Why a ceasefire cannot be declared, or null.
 * @param {Ceasefire[]} ceasefires
 * @param {{ from: string, to: string }} dates
 * @param {Date} now
 * @returns {string|null}
 */
export function ceasefireError(ceasefires = [], { from, to }, now) {
    const today = dayKey(now);
    if (!DATE.test(from ?? '') || !DATE.test(to ?? '')) return 'Pick the first and last day of the ceasefire.';
    if (from < today) return 'A ceasefire cannot start in the past.';
    if (to < from) return 'The last day comes before the first.';
    if (daysBetween(today, from) > CEASEFIRE.noticeDays) return `A ceasefire starts within ${CEASEFIRE.noticeDays} days.`;
    if (lengthOf({ from, to }) > CEASEFIRE.maxDays) return `A ceasefire lasts at most ${CEASEFIRE.maxDays} days.`;
    if (pendingCeasefire(ceasefires, now)) return 'A ceasefire is already planned: end it first.';
    const all = [...ceasefires, { from, to, shifted: [] }];
    for (const year of new Set([from, to].map((d) => Number(d.slice(0, 4))))) {
        if (daysUsedIn(all, year) > CEASEFIRE.daysPerYear) {
            const left = daysLeftIn(ceasefires, year);
            return `Only ${left} ceasefire days are left in ${year}.`;
        }
    }
    return null;
}

/** A deadline moved by whole local days (same time of day). */
function shiftDue(iso, days) {
    const d = new Date(iso);
    d.setDate(d.getDate() + days);
    return d.toISOString();
}

/** Ceasefires still worth keeping (those of the streak history). */
const recent = (ceasefires, now) => {
    const oldest = shiftDay(dayKey(now), -400);
    return ceasefires.filter((c) => c.to >= oldest);
};

/**
 * Declare a ceasefire (checked with ceasefireError first) and push back the
 * deadlines that fall in or after it.
 * @param {{ tasks: import('./tasks.js').Task[], ceasefires?: Ceasefire[] }} state
 * @param {{ from: string, to: string }} dates
 * @param {Date} now
 * @returns {{ tasks: import('./tasks.js').Task[], ceasefires: Ceasefire[] }}
 */
export function declareCeasefire({ tasks, ceasefires = [] }, { from, to }, now) {
    const days = lengthOf({ from, to });
    const shifted = [];
    const moved = tasks.map((task) => {
        if (task.recurring || isCompleted(task, now) || !task.dueAt || dayKey(new Date(task.dueAt)) < from) return task;
        shifted.push(task.id);
        return { ...task, dueAt: shiftDue(task.dueAt, days) };
    });
    return { tasks: moved, ceasefires: [...recent(ceasefires, now), { from, to, shifted }] };
}

/**
 * End the ceasefire of today (today is a day of war again) or cancel the
 * one planned, and bring the deadlines it pushed back forward by the days
 * it no longer lasts (those of tasks still unfinished).
 * @param {{ tasks: import('./tasks.js').Task[], ceasefires?: Ceasefire[] }} state
 * @param {Date} now
 * @returns {{ tasks: import('./tasks.js').Task[], ceasefires: Ceasefire[] }}
 */
export function endCeasefire({ tasks, ceasefires = [] }, now) {
    const pending = pendingCeasefire(ceasefires, now);
    if (!pending) return { tasks, ceasefires };
    const c = pending.ceasefire;
    const today = dayKey(now);
    const to = shiftDay(today, -1);
    // Started before today: it ends yesterday; otherwise it is gone
    const kept = c.from <= to ? { ...c, to } : null;
    const unused = lengthOf(c) - (kept ? lengthOf(kept) : 0);
    const ids = new Set(c.shifted);
    return {
        tasks: tasks.map((task) =>
            ids.has(task.id) && !isCompleted(task, now) && task.dueAt ? { ...task, dueAt: shiftDue(task.dueAt, -unused) } : task,
        ),
        ceasefires: ceasefires.flatMap((x) => (x === c ? (kept ? [kept] : []) : [x])),
    };
}
