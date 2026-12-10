/**
 * @file The radio set in the top bar, by the date: it plays the music
 * (music.js). A flat wooden front with a speaker grille, a small LCD
 * screen (the track and its time), previous, play / pause and next keys,
 * and a volume knob (the music volume of the settings: drag it up or
 * down, turn the wheel over it, or use the arrow keys).
 */

import { h } from './dom.js';
import { prefs } from '../prefs.js';
import { t } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** The knob turns this far either side of the middle, in degrees. */
const KNOB_SWEEP = 135;
/** Pixels of drag for the whole volume range. */
const KNOB_TRAVEL = 160;

/**
 * Minutes and seconds.
 * @param {number} seconds
 * @returns {string} e.g. 3:07
 */
export function clock(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * What the screen shows.
 * @param {{ tracks: number, started: boolean, paused: boolean, title: string|null, at: number, of: number }} state
 * @returns {[string, string]} The two lines.
 */
export function screenLines({ tracks, started, paused, title, at, of }) {
    if (!tracks) return [t('NO SIGNAL'), '-:--'];
    if (!started) return ['WARMIND RADIO', `▶ ${t('PRESS PLAY')}`];
    if (paused) return [title ?? 'WARMIND RADIO', `❚❚ ${title ? clock(at) : t('PAUSED')}`];
    if (!title) return [t('TUNING…'), '∙ ∙ ∙'];
    return [title, `▶ ${clock(at)}${of ? ` / ${clock(of)}` : ''}`];
}

/** A key's icon (cream on the black bakelite). */
function icon(d) {
    const el = document.createElementNS(SVG_NS, 'svg');
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    el.append(path);
    return el;
}
const ICONS = {
    previous: 'M3 3h2v10H3zM14 3v10L6 8z',
    next: 'M11 3h2v10h-2zM2 3v10l8-5z',
    play: 'M4 2.5v11L13 8z',
    pause: 'M4 3h3v10H4zM9 3h3v10H9z',
};

/**
 * Build the radio in its place.
 * @param {HTMLElement} slot Where it goes (in the top bar).
 * @param {ReturnType<import('./music.js').createMusicPlayer>} music
 */
export function createRadio(slot, music) {
    const line1 = h('span', { class: 'radio-line radio-title' }, h('span'));
    const line2 = h('span', { class: 'radio-line radio-time' });
    const screen = h('div', { class: 'radio-screen', role: 'status', 'aria-live': 'off' }, line1, line2);

    const key = (name, label) =>
        h(
            'button',
            { type: 'button', class: `radio-key radio-${name}`, title: label, 'aria-label': label, 'data-music-control': '' },
            icon(ICONS[name]),
        );
    const previous = key('previous', t('Previous track'));
    const playPause = key('play', t('Play music'));
    const next = key('next', t('Next track'));
    previous.addEventListener('click', () => music.previous());
    playPause.addEventListener('click', () => music.toggle());
    next.addEventListener('click', () => music.next());

    const knob = h(
        'div',
        {
            class: 'radio-knob',
            role: 'slider',
            tabindex: '0',
            title: t('Music volume (drag up or down)'),
            'aria-label': t('Music volume'),
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'data-music-control': '',
        },
        h('span', { class: 'radio-knob-cap' }),
    );

    const radio = h(
        'section',
        { class: 'radio', 'aria-label': t('Radio') },
        h('span', { class: 'radio-grille', 'aria-hidden': 'true' }),
        screen,
        h('div', { class: 'radio-keys', role: 'group', 'aria-label': t('Music') }, previous, playPause, next),
        knob,
    );
    slot.replaceChildren(radio);

    /** A title too long for the screen scrolls by, to and fro. */
    function fitTitle() {
        const over = line1.firstChild.scrollWidth - line1.clientWidth;
        line1.style.setProperty('--over', `${-Math.max(0, over)}px`);
        line1.classList.toggle('scrolling', over > 0);
    }

    // The screen and the play key follow the music
    let shown = ['', ''];
    function render() {
        const track = music.current();
        const { at, of } = music.time();
        const lines = screenLines({
            tracks: music.tracks().length,
            started: music.started(),
            paused: music.paused(),
            title: track ? track.title.toUpperCase() : null,
            at,
            of,
        });
        if (lines[0] !== shown[0]) {
            line1.firstChild.textContent = lines[0];
            fitTitle();
        }
        if (lines[1] !== shown[1]) line2.textContent = lines[1];
        shown = lines;
        const playingNow = music.started() && !music.paused();
        radio.classList.toggle('on', playingNow);
        playPause.replaceChildren(icon(playingNow ? ICONS.pause : ICONS.play));
        const label = playingNow ? t('Pause music') : t('Play music');
        playPause.title = label;
        playPause.setAttribute('aria-label', label);
        screen.setAttribute('aria-label', `${lines[0]}, ${lines[1]}`);
    }
    music.onChange(render);
    music.onTime(render);
    render();
    // (fonts and the layout settle after the first paint)
    new ResizeObserver(fitTitle).observe(line1);

    // The knob: the music volume
    const showVolume = () => {
        const v = prefs.get().music;
        knob.style.setProperty('--turn', `${-KNOB_SWEEP + v * 2 * KNOB_SWEEP}deg`);
        knob.setAttribute('aria-valuenow', String(Math.round(v * 100)));
        knob.setAttribute('aria-valuetext', `${Math.round(v * 100)} %`);
    };
    const setVolume = (v) => prefs.set({ music: Math.round(Math.max(0, Math.min(1, v)) * 100) / 100 });
    prefs.subscribe(showVolume);
    showVolume();

    let drag = null;
    knob.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        knob.focus();
        knob.setPointerCapture(e.pointerId);
        drag = { y: e.clientY, from: prefs.get().music };
        knob.classList.add('turning');
    });
    knob.addEventListener('pointermove', (e) => {
        if (drag) setVolume(drag.from + (drag.y - e.clientY) / KNOB_TRAVEL);
    });
    const release = () => {
        drag = null;
        knob.classList.remove('turning');
    };
    knob.addEventListener('pointerup', release);
    knob.addEventListener('pointercancel', release);
    knob.addEventListener(
        'wheel',
        (e) => {
            e.preventDefault();
            setVolume(prefs.get().music - Math.sign(e.deltaY) * 0.05);
        },
        { passive: false },
    );
    knob.addEventListener('keydown', (e) => {
        const step = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05, PageUp: 0.2, PageDown: -0.2 }[e.key];
        if (step !== undefined) setVolume(prefs.get().music + step);
        else if (e.key === 'Home') setVolume(0);
        else if (e.key === 'End') setVolume(1);
        else return;
        e.preventDefault();
    });
}
