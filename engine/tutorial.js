/**
 * @file The onboarding tour: a briefing from headquarters, one step at a
 * time, over the real interface (client/js/ui/tutorial.js shows it). Some
 * steps wait for the player to do what they explain (add a task, select a
 * unit, give an order); the others go on with Next.
 *
 * Its progress is saved with the game (`state.tutorial`), so it follows
 * the player across devices:
 *  - 'new': a new account, the tour starts once its first campaign is on
 *    the map;
 *  - 'offer': a player from before the tour, offered it once;
 *  - 'active': under way, at `step` (a reload resumes there), with
 *    `spent` the points of the tour's orders;
 *  - 'done': finished, skipped or declined (it can be replayed from the
 *    settings).
 *
 * The move and the attack the tour asks for cost their usual points, and
 * the player sees them go; but they are only counted in `spent`, never
 * taken from the ledger, so they come back when the tour ends (finished or
 * skipped). The server only lets the balance grow with settled days, so a
 * refund could not be saved: the points are never really taken instead.
 * A player short of points still gives the order: headquarters lends them
 * (the balance shown stays at 0).
 *
 * Pure functions: the state is a parameter.
 */

/**
 * What a step waits for before going on: null (the Next button), a new
 * task, daily task or project in the player's lists, or something done on
 * the map.
 * @typedef {null | 'task' | 'daily' | 'project' | 'select' | 'move' | 'attack'} Wait
 */

/**
 * The steps, in order.
 * @type {{ id: string, waits: Wait }[]}
 */
export const TUTORIAL_STEPS = [
    { id: 'welcome', waits: null },
    { id: 'points', waits: null },
    { id: 'task', waits: 'task' },
    { id: 'task-list', waits: null },
    { id: 'daily', waits: 'daily' },
    { id: 'project', waits: 'project' },
    { id: 'map', waits: null },
    { id: 'select', waits: 'select' },
    { id: 'move', waits: 'move' },
    { id: 'attack', waits: 'attack' },
    { id: 'orders', waits: null },
    { id: 'day', waits: null },
    { id: 'supply', waits: null },
    { id: 'ceasefire', waits: null },
    { id: 'finish', waits: null },
];

const STATUSES = ['new', 'offer', 'active', 'done'];

/**
 * @typedef {object} Tutorial
 * @property {'new'|'offer'|'active'|'done'} status
 * @property {string|null} step The current step's id, while 'active'.
 * @property {number} [spent] Points of the tour's orders, while 'active'.
 */

/**
 * A well-formed tour state from a save. Saves from before the tour have
 * none: a player who already had a save is offered it, a new one gets it.
 * @param {unknown} raw `state.tutorial` as saved.
 * @param {{ existing: boolean }} options existing: the save is not new.
 * @returns {Tutorial}
 */
export function normalizeTutorial(raw, { existing }) {
    const status = /** @type {any} */ (raw)?.status;
    if (!STATUSES.includes(status)) return { status: existing ? 'offer' : 'new', step: null };
    if (status !== 'active') return { status, step: null };
    const step = /** @type {any} */ (raw).step;
    const spent = /** @type {any} */ (raw).spent;
    return {
        status,
        step: stepIndex(step) === -1 ? TUTORIAL_STEPS[0].id : step,
        spent: Number.isFinite(spent) && spent > 0 ? spent : 0,
    };
}

/** Position of a step in the tour, or -1. */
export function stepIndex(id) {
    return TUTORIAL_STEPS.findIndex((s) => s.id === id);
}

/** The current step, or null when the tour is not under way. */
export function currentStep(tutorial) {
    if (tutorial?.status !== 'active') return null;
    return TUTORIAL_STEPS[stepIndex(tutorial.step)] ?? null;
}

/** The tour to start once the campaign is on the map (asked for on the new game menu). @returns {Tutorial} */
export function newTutorial() {
    return { status: 'new', step: null };
}

/** The tour from its first step (a new player, or replayed from the settings). @returns {Tutorial} */
export function startTutorial() {
    return { status: 'active', step: TUTORIAL_STEPS[0].id, spent: 0 };
}

/** Finished, skipped or declined. @returns {Tutorial} */
export function endTutorial() {
    return { status: 'done', step: null };
}

/**
 * The next step (after the last one, the tour is done).
 * @param {Tutorial} tutorial
 * @returns {Tutorial}
 */
export function nextStep(tutorial) {
    const i = stepIndex(tutorial.step);
    if (tutorial.status !== 'active' || i === -1) return tutorial;
    return i + 1 < TUTORIAL_STEPS.length ? { ...tutorial, step: TUTORIAL_STEPS[i + 1].id } : endTutorial();
}

/**
 * The step before (the first step stays).
 * @param {Tutorial} tutorial
 * @returns {Tutorial}
 */
export function previousStep(tutorial) {
    const i = stepIndex(tutorial.step);
    if (tutorial.status !== 'active' || i <= 0) return tutorial;
    return { ...tutorial, step: TUTORIAL_STEPS[i - 1].id };
}

/**
 * The order the tour asks for right now, whose points come back at its end:
 * the move or the attack of the current step, or null.
 * @param {Tutorial} tutorial
 * @returns {'move'|'attack'|null}
 */
export function tourOrder(tutorial) {
    const waits = currentStep(tutorial)?.waits;
    return waits === 'move' || waits === 'attack' ? waits : null;
}

/** Points the tour's orders cost so far (they come back when it ends). */
export function tourSpent(tutorial) {
    return tutorial?.status === 'active' ? (tutorial.spent ?? 0) : 0;
}

/**
 * The tour with an order's points counted (not taken from the ledger).
 * @param {Tutorial} tutorial
 * @param {number} cost
 * @returns {Tutorial}
 */
export function spendOnTour(tutorial, cost) {
    return tutorial?.status === 'active' ? { ...tutorial, spent: tourSpent(tutorial) + cost } : tutorial;
}

/**
 * The points the player has to spend: the balance, less what the tour's
 * orders cost (never below 0: a player short of points was lent them).
 * @param {number} balance
 * @param {Tutorial} tutorial
 */
export function spendable(balance, tutorial) {
    return Math.max(0, balance - tourSpent(tutorial));
}

/**
 * Whether the player's lists gained what a step waits for: a one-off task
 * (not in a project), a daily task or a project, new since `before`.
 * @param {Wait} waits
 * @param {{ tasks: { id: string, recurring?: boolean, projectId?: string|null }[], projects: { id: string }[] }} before
 * @param {typeof before} after
 */
export function listsGained(waits, before, after) {
    const known = (list) => new Set(list.map((x) => x.id));
    const newIn = (list, old) => list.filter((x) => !known(old).has(x.id));
    if (waits === 'task') return newIn(after.tasks, before.tasks).some((x) => !x.recurring && !x.projectId);
    if (waits === 'daily') return newIn(after.tasks, before.tasks).some((x) => x.recurring);
    if (waits === 'project') return newIn(after.projects, before.projects).length > 0;
    return false;
}
