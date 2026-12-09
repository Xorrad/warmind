/**
 * @file Background music: the tracks of assets/music/playlist.json, played
 * one after another in a shuffled order, at the music volume of the
 * settings (followed as the slider moves).
 *
 * The playlist is a list of tracks:
 *   [{ "file": "march.ogg", "title": "The march", "credit": "Composer, licence" }]
 * with the files beside it. No playlist (or an empty one): no music.
 *
 * Browsers only allow sound after a user gesture: the music starts with
 * the first click or key. It pauses while the page is hidden (another
 * tab, the window minimised) unless the settings keep it playing in the
 * background, and fades in and out rather than cutting in.
 */

import { prefs } from '../prefs.js';

const FOLDER = '/assets/music/';
/** Seconds of fade, and of silence between two tracks. */
const FADE = 2.5;
const GAP = 4;

/**
 * @typedef {object} Track
 * @property {string} file Beside the playlist.
 * @property {string} title
 * @property {string} [credit] Composer, performer, licence.
 */

/**
 * The tracks of a playlist file's content: well-formed ones only (a file
 * name without a path, a title).
 * @param {unknown} data
 * @returns {Track[]}
 */
export function readPlaylist(data) {
    if (!Array.isArray(data)) return [];
    return data
        .filter((t) => t && typeof t.file === 'string' && /^[\w.-]+$/.test(t.file) && !t.file.startsWith('.'))
        .map((t) => ({
            file: t.file,
            title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : t.file,
            ...(typeof t.credit === 'string' && t.credit.trim() ? { credit: t.credit.trim() } : {}),
        }));
}

/**
 * A shuffled order of the tracks (indices), not starting with the one just
 * played (`last`), unless it is the only one.
 * @param {number} count
 * @param {() => number} random 0 to 1.
 * @param {number} [last]
 * @returns {number[]}
 */
export function shuffled(count, random, last = -1) {
    const order = Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    if (count > 1 && order[0] === last) [order[0], order[1]] = [order[1], order[0]];
    return order;
}

/**
 * Start the music player (once per page).
 * @returns {{ current: () => Track|null, tracks: () => Track[], onChange: (fn: () => void) => void }}
 *   What is playing (null between tracks or without music), and a call when that changes.
 */
export function createMusicPlayer() {
    /** @type {Track[]} */
    let tracks = [];
    let order = [];
    let playing = null;
    let fade = 0; // 0 to 1: the fade in or out
    let fadeTimer = null;
    let started = false;
    const listeners = new Set();
    const changed = () => listeners.forEach((fn) => fn());

    const audio = new Audio();
    audio.preload = 'auto';
    const apply = () => {
        audio.volume = Math.max(0, Math.min(1, prefs.get().music * fade));
    };
    prefs.subscribe(apply);

    /** Fade towards `to` (0 or 1), then call `done`. */
    function fadeTo(to, done) {
        clearInterval(fadeTimer);
        const step = 0.05 / FADE;
        fadeTimer = setInterval(() => {
            fade = to > fade ? Math.min(to, fade + step) : Math.max(to, fade - step);
            apply();
            if (fade === to) {
                clearInterval(fadeTimer);
                done?.();
            }
        }, 50);
    }

    function next() {
        if (!tracks.length) return;
        if (!order.length) order = shuffled(tracks.length, Math.random, tracks.indexOf(playing));
        playing = tracks[order.shift()];
        audio.src = FOLDER + playing.file;
        fade = 0;
        apply();
        audio.play().then(
            () => fadeTo(1),
            () => {
                // (blocked, or a file that will not play: the next one, later)
                playing = null;
                changed();
                setTimeout(next, GAP * 1000);
            },
        );
        changed();
    }

    audio.addEventListener('timeupdate', () => {
        // Fade out before the end
        if (audio.duration && audio.duration - audio.currentTime < FADE && fade === 1) fadeTo(0);
    });
    audio.addEventListener('ended', () => {
        playing = null;
        changed();
        setTimeout(next, GAP * 1000);
    });
    audio.addEventListener('error', () => {
        console.warn(`Music: could not play ${audio.src}`);
    });

    // Paused while the page is hidden, unless it plays in the background
    document.addEventListener('visibilitychange', () => {
        if (!playing) return;
        if (document.hidden && !prefs.get().musicInBackground) audio.pause();
        else if (!document.hidden && audio.paused) audio.play().catch(() => {});
    });

    const start = () => {
        if (started) return;
        started = true;
        removeEventListener('pointerdown', start, true);
        removeEventListener('keydown', start, true);
        next();
    };

    fetch(`${FOLDER}playlist.json`)
        .then((res) => (res.ok ? res.json() : []))
        .catch(() => [])
        .then((data) => {
            tracks = readPlaylist(data);
            changed();
            if (!tracks.length) return;
            addEventListener('pointerdown', start, true);
            addEventListener('keydown', start, true);
        });

    return {
        current: () => playing,
        tracks: () => tracks,
        onChange: (fn) => listeners.add(fn),
    };
}
