import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { normalizeSetup, newMapOptions, mapOptionsOf, campaignMap, newCampaign } from '../engine/setup.js';
import { battalionCount } from '../engine/units.js';
import { settlementsOf } from '../engine/settlements.js';
import { playDay } from '../engine/ai.js';
import { SETUP, UNITS } from '../engine/config.js';

const land = (map) => map.provinces.filter((p) => p.owner >= 0);

describe('normalizeSetup', () => {
    it('fills in the defaults and keeps values in range', () => {
        expect(normalizeSetup()).toEqual(SETUP.defaults);
        expect(normalizeSetup({ size: 'huge', factions: 40, difficulty: 'nope', placement: 1 })).toEqual({
            ...SETUP.defaults,
            factions: SETUP.factions.max,
        });
        expect(normalizeSetup({ factions: 0 }).factions).toBe(SETUP.factions.min);
        expect(normalizeSetup({ factions: '3' }).factions).toBe(3);
    });
});

describe('maps of a setup', () => {
    it('gives campaigns from before the menu the map they always had', () => {
        const old = { seed: 'old', mapVersion: 3, units: [] };
        expect(mapOptionsOf(old)).toEqual({ seed: 'old', version: 3 });
        expect(campaignMap(old)).toEqual(generateMap({ seed: 'old', version: 3 }));
    });

    it('makes the default setup the same map as before', () => {
        expect(generateMap(newMapOptions('same', {}))).toEqual(generateMap({ seed: 'same', version: MAP_VERSION }));
    });

    it('scales the map with its size, provinces keeping their size', () => {
        const [small, medium, large] = ['small', 'medium', 'large'].map((size) => generateMap(newMapOptions('sizes', { size })));
        expect(land(small).length).toBeLessThan(land(medium).length);
        expect(land(large).length).toBeGreaterThan(land(medium).length);
        expect(large.width).toBeGreaterThan(medium.width);
        const area = (m) => (m.width * m.height) / m.cellCount;
        expect(area(small)).toBeCloseTo(area(medium), -2);
        expect(area(large)).toBeCloseTo(area(medium), -2);
    });

    it('places as many factions as asked', () => {
        for (const factions of [2, 4, 8]) expect(generateMap(newMapOptions('count', { factions })).factions).toHaveLength(factions);
    });

    it('generates the same map for a campaign as for its menu', () => {
        const setup = normalizeSetup({ size: 'small', factions: 3 });
        const map = generateMap(newMapOptions('again', setup));
        const campaign = newCampaign(map, setup, '2026-12-05');
        expect(campaignMap(campaign)).toEqual(map);
    });
});

describe('newCampaign', () => {
    const setup = { size: 'small', factions: 4 };
    const map = generateMap(newMapOptions('deploy', setup));

    it('places units in every town, or on every frontline province, plus the capital', () => {
        const towns = new Set(
            settlementsOf(map)
                .settlements.filter((s) => s.kind === 'town' && !s.foreign)
                .map((s) => s.province),
        );
        const cities = newCampaign(map, { ...setup, placement: 'cities' }, '2026-12-05');
        for (const f of map.factions) {
            const expected = land(map).filter((p) => p.owner === f.id && (p.id === f.capital || towns.has(p.id)));
            const placed = cities.units.filter((u) => u.faction === f.id).map((u) => u.province);
            expect(placed.sort((a, b) => a - b)).toEqual(expected.map((p) => p.id).sort((a, b) => a - b));
        }
        const front = newCampaign(map, { ...setup, placement: 'frontline' }, '2026-12-05');
        for (const f of map.factions) {
            const isFront = (p) => p.neighbours.some((n) => map.provinces[n].owner !== f.id);
            const expected = land(map).filter((p) => p.owner === f.id && (p.id === f.capital || isFront(p)));
            expect(front.units.filter((u) => u.faction === f.id)).toHaveLength(expected.length);
        }
        const capital = front.units.find((u) => u.province === map.factions[0].capital);
        expect(battalionCount(capital)).toBe(UNITS.start.capitalBattalions);
    });

    it('gives the enemies starting points by difficulty, and keeps the setup', () => {
        for (const [difficulty, { multiplier }] of Object.entries(SETUP.difficulties)) {
            const c = newCampaign(map, { ...setup, difficulty }, '2026-12-05');
            expect(c.setup.difficulty).toBe(difficulty);
            expect(c.mapVersion).toBe(MAP_VERSION);
            expect(c.startedOn).toBe('2026-12-05');
            expect(c.ai).toEqual(Object.fromEntries([1, 2, 3].map((id) => [id, SETUP.startingPoints * multiplier])));
        }
    });

    it('does not cut a starting bank above the savings cap', () => {
        const c = newCampaign(map, { ...setup, difficulty: 'hard' }, '2026-12-05');
        // Nothing to spend on: no units
        const idle = { ...c, units: [] };
        const after = playDay(idle, map, '2026-12-05').campaign;
        for (const id of [1, 2, 3]) expect(after.ai[id]).toBeGreaterThanOrEqual(SETUP.startingPoints * 3);
    });
});
