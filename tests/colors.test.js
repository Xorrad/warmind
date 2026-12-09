import { describe, it, expect } from 'vitest';
import { FACTIONS } from '../engine/config.js';
import { generateMap } from '../engine/mapgen.js';
import { VISIONS, applyVision } from '../client/js/colors.js';
import { atlasInk } from '../client/js/ui/map.js';

// Dichromacy, simulated (Machado et al. 2009, severity 1; linear RGB)
const SIMULATIONS = {
    protanopia: [
        [0.152286, 1.052583, -0.204868],
        [0.114503, 0.786281, 0.099216],
        [-0.003882, -0.048116, 1.051998],
    ],
    deuteranopia: [
        [0.367322, 0.860646, -0.227968],
        [0.280085, 0.672501, 0.047413],
        [-0.01182, 0.04294, 0.968881],
    ],
    tritanopia: [
        [1.255528, -0.076749, -0.178779],
        [-0.078411, 0.930809, 0.147602],
        [0.004733, 0.691367, 0.3039],
    ],
};
const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** A colour in OKLab, as seen with a colour blindness (or none). */
function oklab(hex, simulation) {
    let rgb = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
    const m = SIMULATIONS[simulation];
    if (m) rgb = m.map((row) => Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])));
    const [r, g, b] = rgb;
    const l = Math.cbrt(0.4122214708 * r + 0.5363434651 * g + 0.0514459929 * b);
    const mm = Math.cbrt(0.2119034982 * r + 0.6806995745 * g + 0.1073969307 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * mm - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s,
    ];
}

/** The closest two colours as the map draws them (atlasInk), seen with a colour blindness. */
function closest(colors, simulation) {
    const labs = colors.map((c) => oklab(atlasInk(c), simulation));
    let min = Infinity;
    for (let i = 0; i < labs.length; i++) {
        for (let j = i + 1; j < labs.length; j++) min = Math.min(min, Math.hypot(...labs[i].map((v, k) => v - labs[j][k])));
    }
    return min;
}

const usual = FACTIONS.map((f) => f.color);
// (about 0.02 apart in OKLab is the smallest difference one can see)
const APART = 0.04;

describe('colour vision palettes', () => {
    it('have a colour per faction, all different', () => {
        for (const v of Object.values(VISIONS).filter((x) => x.factions)) {
            expect(v.factions).toHaveLength(FACTIONS.length);
            expect(new Set(v.factions).size).toBe(FACTIONS.length);
        }
    });

    it.each([
        ['redGreen', ['protanopia', 'deuteranopia']],
        ['blueYellow', ['tritanopia']],
    ])('keep every faction apart on the map with %s colour blindness', (vision, simulations) => {
        for (const simulation of simulations) {
            expect(closest(VISIONS[vision].factions, simulation)).toBeGreaterThan(APART);
            // (where the usual colours do not)
            expect(closest(usual, simulation)).toBeLessThan(APART);
        }
        // Still apart for normal vision
        expect(closest(VISIONS[vision].factions, 'none')).toBeGreaterThan(APART);
    });
});

describe('applyVision', () => {
    it("gives each faction its palette's colour, and back", () => {
        const map = generateMap({ seed: 'vision', factionCount: 6 });
        const before = map.factions.map((f) => f.color);
        const index = (color) => usual.indexOf(color);
        applyVision(map, 'redGreen');
        expect(map.factions.map((f) => f.color)).toEqual(before.map((c) => VISIONS.redGreen.factions[index(c)]));
        applyVision(map, 'blueYellow');
        expect(map.factions.map((f) => f.color)).toEqual(before.map((c) => VISIONS.blueYellow.factions[index(c)]));
        applyVision(map, 'normal');
        expect(map.factions.map((f) => f.color)).toEqual(before);
    });

    it('keeps the colours of anything else (an unknown vision, a colour of no faction style)', () => {
        const map = { factions: [{ color: '#123456' }, { color: FACTIONS[1].color }] };
        applyVision(map, 'redGreen');
        expect(map.factions[0].color).toBe('#123456');
        expect(map.factions[1].color).toBe(VISIONS.redGreen.factions[1]);
        applyVision(map, 'nope');
        expect(map.factions[1].color).toBe(FACTIONS[1].color);
    });
});
