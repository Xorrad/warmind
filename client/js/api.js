/**
 * @file Fetch wrappers for auth, campaign and tasks endpoints.
 *
 * Every call sends JSON and returns the parsed body; failures throw an
 * Error carrying the server's message (in the player's language) and the
 * HTTP status.
 */

import { translateMessage } from './i18n.js';

async function call(method, path, body) {
    const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
        const err = new Error(data?.error ? translateMessage(data.error) : `${method} ${path} failed (${res.status})`);
        err.status = res.status;
        err.body = data;
        throw err;
    }
    return data;
}

/**
 * @returns {Promise<{version: string, commit: string|null, env: string, builtAt: string}>}
 */
export function getBuild() {
    return call('GET', '/api/build');
}

/** The logged-in user, or null. */
export async function getMe() {
    try {
        return (await call('GET', '/api/auth/me')).user;
    } catch (err) {
        if (err.status === 401) return null;
        throw err;
    }
}

export const getChallenge = () => call('GET', '/api/auth/challenge');
export const login = (fields) => call('POST', '/api/auth/login', fields).then((d) => d.user);
export const register = (fields) => call('POST', '/api/auth/register', fields).then((d) => d.user);
export const logout = () => call('POST', '/api/auth/logout', {});
/** Delete the account for good (the password is asked again). */
export const deleteAccount = (password) => call('POST', '/api/auth/delete', { password });

/** The saved game: { data, version, updatedAt } (data null when nothing is saved yet). */
export const loadSave = () => call('GET', '/api/save');

/**
 * Save the game. `version` is the version the data is based on; a 409
 * error (another device saved in between) carries the server's save in
 * `err.body`.
 * @returns {Promise<{ version: number, updatedAt: string }>}
 */
// POST, not PUT: some hosting firewalls block PUT before it reaches the app
export const putSave = (data, version) => call('POST', '/api/save', { data, version });

/** Forget the saved game (tasks, points, campaign): the next load starts a new game. */
export const resetSave = () => call('POST', '/api/save/reset', {});
