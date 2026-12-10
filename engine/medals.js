/**
 * @file Medal designs, in the style of Soviet orders and medals.
 *
 * Every project gets its own medal, designed when the project is created
 * (and redesigned on request until it is won). A design is drawn from a
 * seed: a pentagonal ribbon mount with stripes, a body (disc, star, rayed
 * star, pentagon, cog or wreath) in a metal, enamel, an emblem in the
 * middle, sometimes a banner, and a name ("Order of the Iron Banner",
 * "Medal «For Steadfastness»"). The whole design is kept with the project,
 * so a medal never changes once made, whatever becomes of this file.
 */

import { createRng } from './rng.js';

/**
 * @typedef {object} MedalDesign
 * @property {string} seed
 * @property {string} name
 * @property {string[]} ribbon Stripe colours, left to right (symmetric).
 * @property {'disc'|'star'|'rayed'|'pentagon'|'cog'|'wreath'} shape
 * @property {'gold'|'silver'|'bronze'|'copper'} metal
 * @property {string} enamel Colour of the enamelled parts.
 * @property {'star'|'hammer'|'cog'|'wheat'|'torch'} emblem
 * @property {boolean} banner A banner across the bottom of the body.
 */

/** Ribbon colours of Soviet decorations. */
export const RIBBON_COLOURS = {
    red: '#b3191e',
    crimson: '#7d1014',
    gold: '#e2b33c',
    blue: '#2f5d9e',
    sky: '#7aa9d6',
    green: '#2e7d4f',
    black: '#1f1c1a',
    orange: '#e07b1f',
    white: '#efe7d6',
    grey: '#8a8f93',
};
const ENAMELS = ['#b3191e', '#b3191e', '#b3191e', '#efe7d6', '#2f5d9e', '#2e7d4f'];
const SHAPES = ['disc', 'star', 'rayed', 'pentagon', 'cog', 'wreath'];
const METALS = ['gold', 'silver', 'bronze', 'copper'];
const EMBLEMS = ['star', 'hammer', 'cog', 'wheat', 'torch'];

const ORDER_ADJECTIVES = [
    'Red',
    'Iron',
    'Glorious',
    'Steadfast',
    'Victorious',
    'Vigilant',
    'Unbroken',
    'Tireless',
    'Radiant',
    'Valiant',
    'Indomitable',
    'Resolute',
    'Crimson',
    'Golden',
    'Northern',
    'Eternal',
    'Heroic',
    'Fearless',
];
const ORDER_NOUNS = [
    'Banner',
    'Star',
    'Front',
    'Dawn',
    'Hammer',
    'Furnace',
    'Vanguard',
    'Anvil',
    'Harvest',
    'Beacon',
    'Sickle',
    'Torch',
    'Rampart',
    'Bastion',
    'Locomotive',
    'Tractor',
    'Compass',
    'Oak',
    'Spark',
    'Summit',
];
const MEDAL_CAUSES = [
    'Labour Valour',
    'Steadfastness',
    'Diligence',
    'Vigilance',
    'Distinguished Toil',
    'the Plan Fulfilled',
    'Perseverance',
    'Iron Will',
    'Exemplary Service',
    'Selfless Work',
    'the Deadline Kept',
    'Tenacity',
    'Courage in Labour',
    'Exemplary Study',
    'the Night Shift',
    'Discipline',
    'Initiative',
    'Mastery',
    'the Long March',
    'Quality of Work',
];

/**
 * Stripes of a ribbon: a symmetric pattern of 3 to 7 stripes, or the
 * black and orange stripes of the guards.
 * @param {import('./rng.js').Rng} rng
 */
function ribbonOf(rng) {
    const names = Object.keys(RIBBON_COLOURS);
    if (rng.chance(0.12)) return ['orange', 'black', 'orange', 'black', 'orange'];
    const half = [];
    const n = rng.int(1, 3);
    for (let i = 0; i < n; i++) {
        let c;
        do c = rng.pick(names);
        while (c === half.at(-1));
        half.push(c);
    }
    let middle = rng.pick(names);
    while (middle === half.at(-1)) middle = rng.pick(names);
    return [...half, middle, ...[...half].reverse()];
}

/**
 * The words of a medal's name (the interface names it in other languages
 * with them).
 * @typedef {{ kind: 'order', adjective: string, noun: string } | { kind: 'medal', cause: string }} MedalNameParts
 */

/** A Soviet-style name: an order for stars and cogs, a medal for discs. */
function partsOf(rng, shape) {
    if (shape === 'disc' || shape === 'wreath') return { kind: 'medal', cause: rng.pick(MEDAL_CAUSES) };
    return { kind: 'order', adjective: rng.pick(ORDER_ADJECTIVES), noun: rng.pick(ORDER_NOUNS) };
}

/** @param {MedalNameParts} parts */
const englishName = (parts) => (parts.kind === 'medal' ? `Medal «For ${parts.cause}»` : `Order of the ${parts.adjective} ${parts.noun}`);

/**
 * The words of the name a seed's medal is given.
 * @param {string} seed
 * @returns {MedalNameParts}
 */
export function medalNameParts(seed) {
    const rng = createRng(`medal ${seed}`);
    return partsOf(rng, rng.pick(SHAPES));
}

/** Every word a medal's name can have (for the translations). */
export const MEDAL_WORDS = { adjectives: ORDER_ADJECTIVES, nouns: ORDER_NOUNS, causes: MEDAL_CAUSES };

/**
 * The medal of a seed.
 * @param {string} seed
 * @returns {MedalDesign}
 */
export function designMedal(seed) {
    const rng = createRng(`medal ${seed}`);
    const shape = rng.pick(SHAPES);
    return {
        seed,
        name: englishName(partsOf(rng, shape)),
        ribbon: ribbonOf(rng),
        shape,
        metal: rng.pick(METALS),
        enamel: rng.pick(ENAMELS),
        // (a star on a star is lost: something else in the middle)
        emblem: shape === 'star' || shape === 'rayed' ? rng.pick(['hammer', 'cog', 'wheat', 'torch']) : rng.pick(EMBLEMS),
        banner: rng.chance(0.35),
    };
}

/** What makes two designs look alike. */
export const medalKey = (d) => [d.name, d.shape, d.metal, d.enamel, d.emblem, d.banner, d.ribbon.join('-')].join('|');

/**
 * A design unlike every one already given (another project's, or a medal
 * won): the seed's own, or the first of seed-1, seed-2… that differs.
 * @param {string} seed
 * @param {MedalDesign[]} taken
 * @returns {MedalDesign}
 */
export function uniqueMedal(seed, taken) {
    const keys = new Set(taken.map(medalKey));
    const names = new Set(taken.map((d) => d.name));
    let design = designMedal(seed);
    // A different look, and a different name too when possible
    for (let i = 1; i < 200 && (keys.has(medalKey(design)) || names.has(design.name)); i++) design = designMedal(`${seed}-${i}`);
    return design;
}
