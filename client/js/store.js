/**
 * @file Current game state with subscribe/notify, and where it is saved.
 *
 * The state is { tasks, ledger, campaign, projects, medals, ceasefires }. With the real data it is saved
 * on the server (one document per user, see php/lib/save.php):
 * loaded when the app starts, saved shortly after every change, retried
 * when the network fails. Test sessions (see session.js) stay in this
 * browser's localStorage, and are never sent to the server; the "demo" one,
 * and the demo mode's (demo-mode.js), are filled with generated data the
 * first time (or again after a reset). Either way, the days are settled
 * here, in the browser (app.js), with the game engine.
 */

import { generateDemoData } from '/engine/demo.js';
import { upgradeCampaign } from '/engine/units.js';
import { designMedal } from '/engine/medals.js';
import { normalizeTutorial, endTutorial } from '/engine/tutorial.js';
import { session, demoMode, prefix } from './session.js';
import { now } from './clock.js';
import { loadSave, putSave } from './api.js';

export { session, demoMode };

/**
 * @template T
 * @param {T} initial
 */
export function createStore(initial) {
    let state = initial;
    const listeners = new Set();
    return {
        /** @returns {T} */
        get: () => state,
        /** Replace the state with fn(state) and notify subscribers. */
        update(fn) {
            state = fn(state);
            for (const l of listeners) l(state);
        },
        /** Call fn on every change; returns an unsubscribe function. */
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    };
}

/* ---------- Shape of the saved state ---------- */

/** A medal design without the class its name once had ("… (Second Class)"). */
const classless = (d) => ({ ...d, name: d.name.replace(/ \((First|Second|Third) Class\)$/, '') });

/**
 * A complete, well-formed state from whatever was saved (old versions
 * included). No data at all: a new player (the tour starts with their first
 * campaign); a save from before the tour: it is offered.
 */
function normalize(data) {
    // Projects and medals from before medals had designs get one (of their id)
    const projects = Array.isArray(data?.projects)
        ? data.projects.filter((p) => p && typeof p.id === 'string').map((p) => ({ ...p, medal: classless(p.medal ?? designMedal(p.id)) }))
        : [];
    const medals = Array.isArray(data?.medals)
        ? data.medals
              .filter((m) => m && typeof m.projectId === 'string')
              .map(({ tier: _tier, ...m }) => ({
                  taskTitles: [],
                  points: 0,
                  ...m,
                  design: classless(m.design ?? designMedal(m.projectId)),
              }))
        : [];
    // A task of a project that is gone (or a daily task) belongs to none
    const projectIds = new Set(projects.map((p) => p.id));
    const tasks = Array.isArray(data?.tasks)
        ? data.tasks.map(({ priority: _priority, ...task }) => ({
              ...task,
              projectId: !task.recurring && projectIds.has(task.projectId) ? task.projectId : null,
          }))
        : [];
    const ledger = data?.ledger && typeof data.ledger.balance === 'number' ? data.ledger : { balance: 0, settledThrough: null };
    // Units of the current map, or null: app.js deploys new ones when needed
    // (units saved with a size become groups of as many battalions)
    const campaign =
        data?.campaign && Array.isArray(data.campaign.units) && typeof data.campaign.seed === 'string'
            ? upgradeCampaign(data.campaign)
            : null;
    const ceasefires = Array.isArray(data?.ceasefires)
        ? data.ceasefires
              .filter((c) => typeof c?.from === 'string' && typeof c?.to === 'string')
              .map((c) => ({ from: c.from, to: c.to, shifted: Array.isArray(c.shifted) ? c.shifted : [] }))
        : [];
    const tutorial = normalizeTutorial(data?.tutorial, { existing: data !== null && data !== undefined });
    return { tasks, ledger, campaign, projects, medals, ceasefires, tutorial };
}

/* ---------- localStorage (test sessions, and data from before the server) ---------- */

const KEYS = {
    tasks: `${prefix}tasks.v1`,
    ledger: `${prefix}ledger.v1`,
    campaign: `${prefix}campaign.v1`,
    projects: `${prefix}projects.v1`,
    medals: `${prefix}medals.v1`,
    ceasefires: `${prefix}ceasefires.v1`,
    tutorial: `${prefix}tutorial.v1`,
};

function readLocal() {
    const read = (key) => {
        try {
            return JSON.parse(localStorage.getItem(key));
        } catch {
            return null;
        }
    };
    const raw = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, read(key)]));
    return raw.tasks === null && raw.ledger === null && raw.campaign === null ? null : raw;
}

function writeLocal(state) {
    try {
        for (const [name, key] of Object.entries(KEYS)) localStorage.setItem(key, JSON.stringify(state[name]));
    } catch {
        // Private mode or storage full: keep working in memory
    }
}

function clearLocal() {
    try {
        for (const key of Object.values(KEYS)) localStorage.removeItem(key);
    } catch {
        // Nothing to clear
    }
}

/* ---------- Server ---------- */

/**
 * Save status, for the indicator in the top bar:
 * 'saved' | 'saving' | 'offline' (will retry) | 'conflict' (saved elsewhere: reloading) | 'local' (test session)
 * | 'demo' (demo mode).
 */
const statusListeners = new Set();
let status = demoMode ? 'demo' : session ? 'local' : 'saved';
function setStatus(s) {
    status = s;
    for (const l of statusListeners) l(s);
}
export const saveStatus = {
    get: () => status,
    subscribe(fn) {
        statusListeners.add(fn);
        fn(status);
        return () => statusListeners.delete(fn);
    },
};

/**
 * Saves to the server: debounced, one request at a time, retried with backoff.
 * @param {number} startVersion
 * @param {() => void} [onFirstSave] Called after the first successful save.
 */
function createRemoteSaver(startVersion, onFirstSave) {
    let version = startVersion;
    let pending = null; // latest state not yet sent
    let inFlight = false;
    let timer = null;
    let retryDelay = 2000;

    const schedule = (delay) => {
        clearTimeout(timer);
        timer = setTimeout(flush, delay);
    };

    async function flush() {
        clearTimeout(timer);
        if (inFlight || pending === null) return;
        const data = pending;
        pending = null;
        inFlight = true;
        setStatus('saving');
        try {
            ({ version } = await putSave(data, version));
            retryDelay = 2000;
            onFirstSave?.();
            onFirstSave = null;
            setStatus(pending === null ? 'saved' : 'saving');
        } catch (err) {
            if (err.status === 409) {
                // Saved from another device in between: load that version
                setStatus('conflict');
                setTimeout(() => location.reload(), 1500);
                return;
            }
            if (err.status === 401) {
                location.replace(`/login/?next=${encodeURIComponent(location.pathname + location.search)}`);
                return;
            }
            // Network or server error: keep the data and try again later
            pending ??= data;
            setStatus('offline');
            schedule(retryDelay);
            retryDelay = Math.min(retryDelay * 2, 60_000);
        } finally {
            inFlight = false;
        }
        if (pending !== null && status !== 'offline') schedule(0);
    }

    // Leaving the page: send what is left (keepalive requests are capped at 64 KB)
    const sendNow = () => {
        if (pending === null) return;
        const body = JSON.stringify({ data: pending, version });
        if (body.length < 60_000) {
            fetch('/api/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                keepalive: true,
                credentials: 'same-origin',
            }).catch(() => {});
        }
    };
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
    });
    addEventListener('pagehide', sendNow);
    // Warn before closing with unsaved changes
    addEventListener('beforeunload', (e) => {
        if (pending !== null || inFlight) e.preventDefault();
    });

    return {
        /** Drop what is not sent yet (the save was reset or the account deleted). */
        discard() {
            clearTimeout(timer);
            pending = null;
        },
        save(state) {
            // The server checks the settled days against the player's date
            pending = { ...state, timeZone };
            if (status !== 'offline') setStatus('saving');
            schedule(800);
        },
    };
}

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/* ---------- Start ---------- */

let initial;
let persist;
let discard = () => {};
if (session) {
    const local = readLocal();
    // (no campaign: app.js starts one, the demo mode's without asking). The
    // demo mode opens on a new day, its first report comes with Skip day, and
    // nothing overdue yet: the days it skips grant points
    const generated = (session === 'demo' || demoMode) && local === null;
    const options = demoMode ? { unsettledDays: 0, overdue: false } : {};
    // (generated data: a sandbox to show the game, without the tour; it can
    // still be started from the settings)
    initial = generated ? { ...generateDemoData({ now: now(), ...options }), campaign: null, tutorial: endTutorial() } : normalize(local);
    persist = writeLocal;
    writeLocal(initial);
} else {
    const remote = await loadSave();
    if (remote.data) {
        initial = normalize(remote.data);
        clearLocal(); // the server's copy wins
        ({ save: persist, discard } = createRemoteSaver(remote.version));
    } else {
        // Nothing on the server yet: upload what this browser kept before,
        // and forget the local copy only once the server has it
        const local = readLocal();
        initial = normalize(local);
        ({ save: persist, discard } = createRemoteSaver(0, clearLocal));
        if (local) persist(initial);
    }
}

export const store = createStore(initial);
let saving = true;
store.subscribe((state) => saving && persist(state));

/**
 * Stop saving, and drop the changes not saved yet: the page is about to
 * reload after a reset (or leave after the account is deleted), and must
 * not save the old game again. Test sessions forget their data too.
 */
export function stopSaving() {
    saving = false;
    discard();
    if (session) clearLocal();
}
