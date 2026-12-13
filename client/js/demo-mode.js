/**
 * @file Demo mode: a sandbox for showing the game (in a presentation),
 * on when its flag is in this browser's storage (demoKey(); no longer in
 * the settings: its badge still resets or leaves it). It is a test session of its own (see
 * session.js), so its tasks, points and campaign stay in this browser's
 * localStorage, apart from the player's real game, which is never loaded,
 * changed or saved while it is on. Unlike the other test sessions it works
 * on every server (production included), and its clock can be moved
 * forward a day at a time (Skip day).
 *
 * Pure functions: the storage is a parameter.
 */

/** Name of the demo mode's test session (its localStorage keys are under it). */
export const DEMO_SESSION = 'demo-mode';

/** The localStorage key that says demo mode is on, per user. */
export const demoKey = (userId) => `warmind.u${userId}.demo-mode`;

/** Prefix of every localStorage key of a user's demo data. */
export const demoPrefix = (userId) => `warmind.u${userId}.session.${DEMO_SESSION}.`;

/**
 * Which test session to use: the one named in the URL (`?session=`) when
 * the server allows test sessions, else the demo when it is on, else none
 * (the real data).
 * @param {{ param?: string|null, allowed: boolean, demoOn: boolean }} options
 * @returns {string|null}
 */
export function resolveSession({ param, allowed, demoOn }) {
    const named = allowed ? (param ?? '').replace(/[^\w-]/g, '') : '';
    if (named) return named;
    return demoOn ? DEMO_SESSION : null;
}

/**
 * Whether demo mode is on for a user.
 * @param {Pick<Storage, 'getItem'>} storage
 * @param {number} userId
 */
export function isDemoOn(storage, userId) {
    try {
        return storage.getItem(demoKey(userId)) === '1';
    } catch {
        return false;
    }
}

/**
 * Turn demo mode on or off for a user. Its data is kept either way: turned
 * on again, the demo goes on where it was (resetDemo() starts it over).
 * @param {Pick<Storage, 'setItem'|'removeItem'>} storage
 * @param {number} userId
 * @param {boolean} on
 */
export function setDemo(storage, userId, on) {
    try {
        if (on) storage.setItem(demoKey(userId), '1');
        else storage.removeItem(demoKey(userId));
    } catch {
        // Storage unavailable: demo mode cannot be kept
    }
}

/**
 * Forget a user's demo data (tasks, points, campaign, clock): the next time
 * it is on, the demo starts over. Nothing else is touched.
 * @param {Storage} storage
 * @param {number} userId
 * @returns {number} Keys removed.
 */
export function resetDemo(storage, userId) {
    const prefix = demoPrefix(userId);
    let removed = 0;
    try {
        const keys = [];
        for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
        for (const key of keys) {
            if (key?.startsWith(prefix)) {
                storage.removeItem(key);
                removed++;
            }
        }
    } catch {
        // Nothing stored anyway
    }
    return removed;
}
