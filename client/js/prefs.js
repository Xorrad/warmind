/**
 * @file Settings kept on this device (in localStorage, per user): sound
 * volumes. Read anywhere with prefs.get(); every change is saved at once.
 */

import { currentUser } from './user.js';

/**
 * @typedef {object} Prefs
 * @property {number} music Music volume, 0 to 1 (no music yet).
 * @property {number} effects Sound effects volume, 0 to 1.
 */

/** @type {Prefs} */
const DEFAULTS = { music: 0.5, effects: 0.8 };

const key = () => `warmind.u${currentUser()?.id ?? 0}.prefs`;
const volume = (v, fallback) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : fallback);

function read() {
    try {
        const saved = JSON.parse(localStorage.getItem(key())) ?? {};
        return { music: volume(saved.music, DEFAULTS.music), effects: volume(saved.effects, DEFAULTS.effects) };
    } catch {
        return { ...DEFAULTS };
    }
}

let current = null;

export const prefs = {
    /** @returns {Prefs} */
    get: () => (current ??= read()),
    /** @param {Partial<Prefs>} patch */
    set(patch) {
        current = { ...prefs.get(), ...patch };
        try {
            localStorage.setItem(key(), JSON.stringify(current));
        } catch {
            // Private mode or storage full: kept for this visit
        }
    },
};
