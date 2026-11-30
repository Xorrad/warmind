import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { settlementsOf } from '../client/js/ui/settlements.js';

describe('settlements', () => {
    for (const seed of ['warmind', 'abc123', 'k3j9x']) {
        it(`puts exactly one town, village or capital in each land province (${seed})`, () => {
            const map = generateMap({ seed, version: MAP_VERSION });
            const { settlements } = settlementsOf(map);
            const land = map.provinces.filter((p) => p.owner >= 0);
            expect(settlements).toHaveLength(land.length);
            expect(new Set(settlements.map((s) => s.province)).size).toBe(land.length);
            for (const s of settlements) {
                const p = map.provinces[s.province];
                expect(s.kind).toBe(p.isCapital ? 'capital' : s.kind === 'town' ? 'town' : 'village');
                if (p.isCapital) expect(s.at).toEqual(p.center);
            }
            // Mostly villages, some towns
            const towns = settlements.filter((s) => s.kind === 'town').length;
            expect(towns).toBeGreaterThan(0);
            expect(towns).toBeLessThan(settlements.length / 3);
        });
    }

    it('is the same for the same map', () => {
        const map = generateMap({ seed: 'same', version: MAP_VERSION });
        expect(settlementsOf(map)).toEqual(settlementsOf(map));
    });
});

describe('medium roads', () => {
    it('are drawn as two lines either side of the road', async () => {
        const { offsetLine } = await import('../client/js/ui/map.js');
        const road = [
            [0, 0],
            [10, 0],
            [10, 10],
        ];
        const left = offsetLine(road, 1);
        const right = offsetLine(road, -1);
        expect(left[0][1]).toBeCloseTo(1);
        expect(right[0][1]).toBeCloseTo(-1);
        // At the end, the road goes down (+y): its sides are at x = 9 and 11
        expect(left[2][0]).toBeCloseTo(9);
        expect(right[2][0]).toBeCloseTo(11);
    });
});
