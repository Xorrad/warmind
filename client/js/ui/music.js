/**
 * @file Background music: the tracks of assets/music/playlist.json, played
 * one after another in a shuffled order, at the music volume of the
 * settings (followed as the slider moves).
 *
 * The playlist is a list of tracks:
 *   [{ "file": "march.ogg", "title": "The march", "credit": "Composer, licence" }]
 * with the files beside it. No playlist (or an empty one): no music.
 *
 * The browser is told what plays (the Media Session API): it shows the
 * track in its media controls (and the system's), whose play, pause,
 * previous and next keys work the player.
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
 * What the browser shows of a track: "Clair de lune (Debussy)" is the
 * piece "Clair de lune" by "Debussy".
 * @param {Track} track
 * @returns {{ title: string, artist: string, album: string }}
 */
export function mediaInfo(track) {
    const m = track.title.match(/^(.*\S)\s*\(([^()]+)\)$/);
    return { title: m ? m[1] : track.title, artist: m ? m[2] : '', album: 'WarMind radio' };
}

/**
 * Start the music player (once per page). It plays by itself from the
 * first click or key, except a click on its own controls (elements with
 * `data-music-control`), which say themselves what to do.
 */
export function createMusicPlayer() {
    /** @type {Track[]} */
    let tracks = [];
    let order = [];
    /** Tracks played, the last one last (for previous()). */
    const history = [];
    let playing = null;
    let fade = 0; // 0 to 1: the fade in or out
    let fadeTimer = null;
    let gapTimer = null;
    let started = false;
    /** Paused by the listener (not by the page being hidden). */
    let paused = false;
    const listeners = new Set();
    const session = globalThis.navigator?.mediaSession;
    const changed = () => {
        if (session) session.playbackState = !started || !playing ? 'none' : paused ? 'paused' : 'playing';
        listeners.forEach((fn) => fn());
    };

    const audio = new Audio();
    audio.preload = 'auto';
    const apply = () => {
        audio.volume = Math.max(0, Math.min(1, prefs.get().music * fade));
    };
    prefs.subscribe(apply);

    /** Fade towards `to` (0 or 1) in `seconds`, then call `done`. */
    function fadeTo(to, done, seconds = FADE) {
        clearInterval(fadeTimer);
        const step = 0.05 / seconds;
        fadeTimer = setInterval(() => {
            fade = to > fade ? Math.min(to, fade + step) : Math.max(to, fade - step);
            apply();
            if (fade === to) {
                clearInterval(fadeTimer);
                done?.();
            }
        }, 50);
    }

    /** Play a track from its start (fading in). */
    function play(track) {
        clearTimeout(gapTimer);
        playing = track;
        if (history.at(-1) !== track) history.push(track);
        if (history.length > 50) history.shift();
        audio.src = FOLDER + track.file;
        if (session && globalThis.MediaMetadata) session.metadata = new MediaMetadata(mediaInfo(track));
        fade = 0;
        apply();
        audio.play().then(
            () => fadeTo(1),
            () => {
                // (blocked, or a file that will not play: the next one, later)
                playing = null;
                changed();
                gapTimer = setTimeout(next, GAP * 1000);
            },
        );
        changed();
    }

    function next() {
        if (!tracks.length) return;
        if (!order.length) order = shuffled(tracks.length, Math.random, tracks.indexOf(playing ?? history.at(-1)));
        play(tracks[order.shift()]);
    }

    /** Cut the current track short (a quick fade), then `then`. */
    function cut(then) {
        clearTimeout(gapTimer);
        if (!playing || audio.paused) return then();
        fadeTo(0, then, 0.3);
    }

    /** After a track: a pause, then the next one. */
    function between() {
        playing = null;
        changed();
        if (!paused) gapTimer = setTimeout(next, GAP * 1000);
    }

    audio.addEventListener('timeupdate', () => {
        // Fade out before the end
        if (audio.duration && audio.duration - audio.currentTime < FADE && fade === 1) fadeTo(0);
        timeListeners.forEach((fn) => fn());
    });
    const timeListeners = new Set();
    audio.addEventListener('ended', between);
    audio.addEventListener('error', () => {
        console.warn(`Music: could not play ${audio.src}`);
    });

    // Paused while the page is hidden, unless it plays in the background
    document.addEventListener('visibilitychange', () => {
        if (!playing || paused) return;
        if (document.hidden && !prefs.get().musicInBackground) audio.pause();
        else if (!document.hidden && audio.paused) audio.play().catch(() => {});
    });

    const begin = () => {
        if (started) return false;
        started = true;
        removeEventListener('pointerdown', onGesture, true);
        removeEventListener('keydown', onGesture, true);
        return true;
    };
    function onGesture(e) {
        if (e.target?.closest?.('[data-music-control]')) return;
        if (begin()) next();
    }

    fetch(`${FOLDER}playlist.json`)
        .then((res) => (res.ok ? res.json() : []))
        .catch(() => [])
        .then((data) => {
            tracks = readPlaylist(data);
            changed();
            if (!tracks.length) return;
            addEventListener('pointerdown', onGesture, true);
            addEventListener('keydown', onGesture, true);
        });

    const player = {
        /** What is playing: null between tracks, before the music starts, or without music. */
        current: () => playing,
        tracks: () => tracks,
        /** Paused by the listener. */
        paused: () => paused,
        /** The music has started (by a click, or play()). */
        started: () => started,
        /** Seconds into the current track, and its length (0 if unknown). */
        time: () => ({ at: playing ? audio.currentTime : 0, of: playing && Number.isFinite(audio.duration) ? audio.duration : 0 }),
        /** Be told when the track or the pause changes. */
        onChange: (fn) => listeners.add(fn),
        /** Be told as the track plays (a few times a second). */
        onTime: (fn) => timeListeners.add(fn),

        /** Play, or pause (a quick fade out). */
        toggle() {
            if (!tracks.length) return;
            if (begin()) {
                paused = false;
                next();
            } else if (paused) {
                paused = false;
                if (playing) audio.play().then(() => fadeTo(1, null, 0.4), between);
                else next();
            } else {
                paused = true;
                clearTimeout(gapTimer);
                if (playing) fadeTo(0, () => audio.pause(), 0.4);
            }
            changed();
        },
        /** The next track (also unpauses). */
        next() {
            if (!tracks.length) return;
            begin();
            paused = false;
            cut(next);
        },
        /** Back to the start of the track, or (near its start) the track before. */
        previous() {
            if (!tracks.length) return;
            begin();
            paused = false;
            const restart = playing && audio.currentTime > 4;
            cut(() => {
                if (restart || history.length < 2) {
                    if (playing) play(playing);
                    else next();
                    return;
                }
                history.pop();
                const before = history.pop();
                // (the shuffled order goes on after it)
                play(before);
            });
        },
    };

    // The browser's (and the system's) media keys
    if (session) {
        const handlers = {
            play: () => (!started || paused) && player.toggle(),
            pause: () => started && !paused && player.toggle(),
            nexttrack: () => player.next(),
            previoustrack: () => player.previous(),
        };
        for (const [action, fn] of Object.entries(handlers)) {
            try {
                session.setActionHandler(action, fn);
            } catch {
                // (an action this browser does not offer)
            }
        }
    }
    return player;
}
