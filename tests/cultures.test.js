import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { settlementsOf } from '../engine/settlements.js';
import { foreignRing } from '../engine/foreign.js';
import { namePartsOf } from '../engine/cultures.js';
import { CULTURES } from '../engine/config.js';

const seeds = ['warmind', 'abc123', 'k3j9x'];

describe('cultures (version 3 maps)', () => {
    for (const seed of seeds) {
        const map = generateMap({ seed, version: 3 });
        const land = map.provinces.filter((p) => p.owner >= 0);

        it(`gives every province a culture, in regions of comparable size (${seed})`, () => {
            expect(map.cultures).toHaveLength(CULTURES.perMap);
            for (const p of map.provinces) expect(map.cultures[p.culture], p.name).toBeDefined();
            const sizes = map.cultures.map((c) => land.filter((p) => p.culture === c.id).length);
            expect(Math.min(...sizes)).toBeGreaterThan((0.4 * land.length) / map.cultures.length);
        });

        it(`keeps the land, terrain and factions of version 2 (${seed})`, () => {
            const v2 = generateMap({ seed, version: 2 });
            expect(v2.cultures).toBeUndefined();
            const strip = (m) => m.provinces.map(({ name: _n, culture: _c, ...p }) => p);
            expect(strip(map)).toEqual(strip(v2));
            expect(map.factions).toEqual(v2.factions);
        });

        it(`names provinces, places and countries uniquely, in their culture (${seed})`, () => {
            const { settlements } = settlementsOf(map);
            const countries = foreignRing(map).countries;
            const names = [
                ...map.provinces.map((p) => p.name),
                ...settlements.filter((s) => s.kind !== 'capital').map((s) => s.name),
                ...countries.map((c) => c.name),
            ];
            expect(names.every(Boolean)).toBe(true);
            expect(new Set(names).size).toBe(names.length);
            // Each name starts with a syllable of its culture (less a
            // vowel its joint may have dropped)
            const fromCulture = (name, culture) =>
                namePartsOf(map, culture).start.some((s) => name.startsWith(/[aeiouy]$/.test(s) ? s.slice(0, -1) : s));
            for (const p of land) expect(fromCulture(p.name, p.culture), p.name).toBe(true);
            for (const place of settlements.filter((s) => s.province >= 0))
                expect(fromCulture(place.name, map.provinces[place.province].culture), place.name).toBe(true);
            for (const c of countries) expect(fromCulture(c.name, c.culture), c.name).toBe(true);
        });
    }
});
