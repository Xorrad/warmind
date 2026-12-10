/**
 * @file Sound effects: recordings (assets/sounds, see CREDITS.md there) of
 * a 1930s map room: typewriter keys, rubber stamps, wooden counters on the
 * map table, a pen on paper, a dispatch unfolded, and the guns and
 * trumpets of the front, far off.
 *
 * Each action always makes the same sound (one clip, the same static
 * under it), so that it can be told by ear. The clips are fetched and
 * decoded as the page loads (decoding needs no user
 * gesture), and played through an audio context created on the first
 * sound (browsers only allow sound after a user gesture: every sound
 * follows a click). Every effect follows the sound effects volume of the
 * settings.
 *
 * Everything is heard slightly as if over an old radio (RADIO): partly
 * through a narrow band with a soft overdrive, with a faint hiss and
 * crackle under each clip.
 */

import { prefs } from '../prefs.js';
import { createRng } from '/engine/rng.js';

const FOLDER = '/assets/sounds/';

/** The clips, files of FOLDER without `.mp3`. */
export const CLIPS = ['key', 'stamp', 'tap', 'move', 'stack', 'resupply', 'knock', 'gun-1', 'gun-2', 'trumpet-short', 'paper', 'pen-short'];

/** Decoded clips, by file name. */
const clips = new Map();

/** Fetch and decode every clip (once; a clip that fails is left silent). */
function loadClips() {
    const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
    if (!Offline || typeof fetch !== 'function') return;
    // (an offline context decodes without a user gesture; its buffers play in any context)
    const decoder = new Offline(1, 1, 44100);
    for (const name of CLIPS) {
        fetch(`${FOLDER}${name}.mp3`)
            .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(res.statusText))))
            .then((data) => decoder.decodeAudioData(data))
            .then((buffer) => clips.set(name, buffer))
            .catch(() => console.warn(`Sound: could not load ${name}`));
    }
}
if (globalThis.document) loadClips();

/**
 * The old radio: `wet` of the sound goes through the radio's band (`low` to
 * `high` Hz) and a soft overdrive (`drive`), the rest is heard as recorded;
 * under each clip, a hiss with crackles at `hiss` of the clip's volume.
 */
const RADIO = { wet: 0.55, low: 250, high: 3800, drive: 2.5, hiss: 0.035 };

let ctx = null;
/** Where effects are played into: the radio (in the context). */
let radio = null;
/** Hiss with crackles, looped under the clips. */
let staticNoise = null;

/** The radio of a context: the dry part, and the band through the overdrive. */
function createRadio(ac) {
    const input = ac.createGain();
    const dry = ac.createGain();
    dry.gain.value = 1 - RADIO.wet;
    input.connect(dry).connect(ac.destination);

    const high = ac.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = RADIO.low;
    const low = ac.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = RADIO.high;
    // A valve's soft clipping: tanh, scaled back to the same peak
    const shaper = ac.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(RADIO.drive * x) / Math.tanh(RADIO.drive);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    const wet = ac.createGain();
    wet.gain.value = RADIO.wet;
    input.connect(high).connect(low).connect(shaper).connect(wet).connect(ac.destination);
    return input;
}

/** Three seconds of radio static: a soft hiss with sparse crackles (the same on every visit). */
function createStatic(ac) {
    const buffer = ac.createBuffer(1, ac.sampleRate * 3, ac.sampleRate);
    const data = buffer.getChannelData(0);
    const random = createRng('radio static').next;
    let crackle = 0;
    for (let i = 0; i < data.length; i++) {
        // A crackle now and then (about 12 a second), dying in a few ms
        if (random() < 12 / ac.sampleRate) crackle = (random() < 0.5 ? -1 : 1) * (2 + random() * 4);
        crackle *= 0.985;
        data[i] = (random() * 2 - 1) * 0.6 + crackle * random();
    }
    return buffer;
}

/** The audio context (null where there is none), resumed if suspended. */
function audio() {
    if (!ctx) {
        const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
        if (!Context) return null;
        ctx = new Context();
        radio = createRadio(ctx);
        staticNoise = createStatic(ctx);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
}

/**
 * The radio's static under a clip: from `t` for `duration` seconds, at
 * RADIO.hiss of the clip's volume, in the radio's band, fading in and out.
 */
function hiss(s, t, duration, volume) {
    const source = s.ac.createBufferSource();
    source.buffer = staticNoise;
    source.loop = true;
    const band = s.ac.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800;
    band.Q.value = 0.6;
    const gain = s.ac.createGain();
    const level = RADIO.hiss * volume;
    const fade = Math.min(0.04, duration / 4);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + fade);
    gain.gain.setValueAtTime(level, t + duration - fade);
    gain.gain.linearRampToValueAtTime(0, t + duration);
    source.connect(band).connect(gain).connect(s.out);
    source.start(t);
    source.stop(t + duration + 0.05);
}

/**
 * Where an effect is played: the context, its start time and an output at
 * the effects volume (scaled by `volume`); null when muted or impossible.
 * @param {number} volume 0 to 1.
 */
function begin(volume) {
    const level = volume * prefs.get().effects;
    if (level <= 0.001) return null;
    const ac = audio();
    if (!ac) return null;
    const out = ac.createGain();
    out.gain.value = level;
    out.connect(radio);
    return { ac, t: ac.currentTime + 0.01, out };
}

/**
 * Play a clip, with the radio's static under it (nothing if it is not
 * loaded).
 * @param {{ ac: AudioContext, out: AudioNode }} s From begin().
 * @param {number} t When.
 * @param {string} name One of CLIPS.
 * @param {number} [volume] 0 to 1, relative to the effect's.
 * @param {number} [length] Seconds to play at most (the end fades out).
 */
function clip(s, t, name, volume = 1, length = Infinity) {
    const buffer = clips.get(name);
    if (!buffer) return;
    const duration = Math.min(buffer.duration, length);
    const source = s.ac.createBufferSource();
    source.buffer = buffer;
    const gain = s.ac.createGain();
    gain.gain.setValueAtTime(volume, t);
    if (duration < buffer.duration) {
        gain.gain.setValueAtTime(volume, t + duration * 0.6);
        gain.gain.linearRampToValueAtTime(0, t + duration);
    }
    source.connect(gain).connect(s.out);
    source.start(t);
    source.stop(t + duration + 0.02);
    hiss(s, t, duration, volume);
}

/** Play a clip now, at a volume. */
function play(name, volume) {
    const s = begin(volume);
    if (s) clip(s, s.t, name);
}

/* ---------- Tasks ---------- */

/**
 * One smooth pen stroke, synthesised (no recording, no radio): the nib's
 * scratch is a narrow band of noise (a wide band sounds like sand),
 * gliding up as the pen speeds across, with the hiss above it cut. One
 * swell of pressure, no wobble: one movement.
 * @param {number} duration Seconds.
 * @param {number} pitch Centre of the scratch, in Hz.
 * @param {number} volume 0 to 1.
 */
function stroke(duration, pitch, volume) {
    volume *= prefs.get().effects;
    if (volume <= 0.001) return;
    const ac = audio();
    if (!ac) return;
    const t = ac.currentTime + 0.01;
    const end = t + duration;

    const source = ac.createBufferSource();
    source.buffer = noise(ac);

    const band = ac.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 7;
    band.frequency.setValueAtTime(pitch * 0.75, t);
    band.frequency.exponentialRampToValueAtTime(pitch * 1.2, t + duration * 0.6);
    band.frequency.exponentialRampToValueAtTime(pitch, end);
    // Cut the fine hiss that makes it sound sandy
    const smooth = ac.createBiquadFilter();
    smooth.type = 'lowpass';
    smooth.frequency.value = pitch * 2;
    smooth.Q.value = 0.5;

    // The hand: the nib lands, the line is drawn, the pen lifts
    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.04);
    gain.gain.setValueAtTime(volume, t + duration * 0.55);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    source.connect(band).connect(smooth).connect(gain).connect(ac.destination);
    source.start(t, Math.random(), duration + 0.05);
}

let whiteNoise = null;
/** Two seconds of white noise, reused by every stroke. */
function noise(ac) {
    if (!whiteNoise) {
        whiteNoise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
        const data = whiteNoise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return whiteNoise;
}

/** Crossing a task out: one synthesised stroke across the title. */
export const playCrossOut = () => stroke(0.55, 1900, 0.5);

/** Unchecking: a short, lighter stroke. */
export const playUncross = () => play('pen-short', 0.4);

/* ---------- Buttons ---------- */

/** A paper button: a typewriter key. */
export const playKey = () => play('key', 0.35);

/** A stamped (red) button: a rubber stamp brought down on the paper. */
export const playStamp = () => play('stamp', 0.55);

/**
 * Paper buttons (a key: the menus, + Task, the due date's +1 day / week /
 * month…) and stamped ones (a stamp); others make no sound, or their own.
 */
const KEYS = '.menu-btn:not(.danger), .add, .folder-tab, .mobile-tabs button, .session-skip, .modal-actions .secondary, .shortcuts button';
const STAMPS = '.modal-actions .primary, .menu-btn.danger';

/**
 * Sound the buttons of a page as they are pressed (one listener for all,
 * those added later included).
 * @param {ParentNode} root
 */
export function setupButtonSounds(root) {
    root.addEventListener('click', (e) => {
        const button = e.target.closest?.('button');
        if (!button || button.disabled) return;
        if (button.matches('[data-dispatch-close]')) playReportClose();
        else if (button.matches(STAMPS)) playStamp();
        else if (button.matches(KEYS)) playKey();
    });
}

/* ---------- Units on the map table ---------- */

/** Picking a unit up: a tap of its wooden counter. */
export const playSelect = () => play('tap', 0.45);

/** A move: the counter hops across the map and is set down. */
export const playMove = () => play('move', 0.5);

/** Stacking or splitting: counters put together (or apart). */
export const playStack = () => play('stack', 0.45);

/** Resupplying: an ammunition box handled and shut. */
export const playResupply = () => play('resupply', 0.45);

/** An order refused: a double knock on the table. */
export const playRefused = () => play('knock', 0.35);

/* ---------- The front ---------- */

/** The battle being heard (its output), cut off when another starts. */
let battle = null;

/**
 * A battle, short enough for attacks in a row (a new one cuts off the
 * last): a gun far off, then how it went: a trumpet call for a capture,
 * nothing more when the province held despite the victory, an answering
 * gun for a repulse. About a second.
 * @param {'captured'|'held'|'repelled'} outcome
 */
export function playBattle(outcome) {
    const s = begin(0.6);
    if (!s) return;
    if (battle) {
        battle.gain.setValueAtTime(battle.gain.value, s.t);
        battle.gain.linearRampToValueAtTime(0, s.t + 0.08);
    }
    battle = s.out;
    clip(s, s.t, 'gun-1', 1, 1);
    if (outcome === 'captured') clip(s, s.t + 0.35, 'trumpet-short', 0.6);
    else if (outcome === 'repelled') clip(s, s.t + 0.3, 'gun-2', 0.45, 0.8);
}

/** News from the front (the report of the days away): a dispatch unfolded. */
export const playDispatch = () => play('paper', 0.5);

/** A project completed: a medal (a short bugle call). */
export const playMedal = () => play('trumpet-short', 0.45);

/** Closing the report: two typewriter keys (the sound of + Task, twice). */
export function playReportClose() {
    const s = begin(0.35);
    if (!s) return;
    clip(s, s.t, 'key');
    clip(s, s.t + 0.12, 'key');
}
