/**
 * @file Colour vision (a setting): faction colours that stay apart for
 * colour-blind players.
 *
 * Each palette has a colour per entry of FACTIONS (the same order). They
 * were searched for the colours as the map draws them (faded, mixed with
 * the paper: atlasInk()), seen with the colour blindness simulated
 * (Machado et al. 2009): any two of them stay apart in OKLab (the test
 * keeps them so), where the usual colours of some factions look alike.
 */

import { FACTIONS } from '/engine/config.js';

/** @typedef {'normal'|'redGreen'|'blueYellow'} Vision */

/** @type {Record<Vision, { label: string, hint: string, factions?: string[] }>} */
export const VISIONS = {
    normal: { label: 'Normal', hint: 'The usual colours.' },
    redGreen: {
        label: 'Red-green',
        hint: 'For protanopia and deuteranopia (red and green look alike).',
        factions: ['#55cc88', '#881100', '#996611', '#ffaaff', '#226600', '#1188dd', '#bb8800', '#ddcc44', '#5599ee', '#664499', '#004499'],
    },
    blueYellow: {
        label: 'Blue-yellow',
        hint: 'For tritanopia (blue and green, yellow and pink look alike).',
        factions: ['#7799ff', '#881100', '#008866', '#eebbdd', '#eeaa22', '#dd7711', '#006600', '#883366', '#7766cc', '#11eecc', '#00bb88'],
    },
};

/** Each faction's colour as the map was generated with it. */
const generated = new WeakMap();

/**
 * Give a map's factions the colours of a colour vision (in place: every
 * map sharing its factions follows). Can be called again with another one.
 * @template {{ factions: { color: string }[] }} M
 * @param {M} map
 * @param {Vision} vision
 * @returns {M}
 */
export function applyVision(map, vision) {
    const palette = VISIONS[vision]?.factions;
    for (const f of map.factions) {
        if (!generated.has(f)) generated.set(f, f.color);
        const base = generated.get(f);
        const i = FACTIONS.findIndex((style) => style.color === base);
        f.color = palette && i >= 0 ? palette[i] : base;
    }
    return map;
}
