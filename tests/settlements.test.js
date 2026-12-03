import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { settlementsOf } from '../engine/settlements.js';
import { foreignRing } from '../engine/foreign.js';

describe('settlements', () => {
    for (const seed of ['warmind', 'abc123', 'k3j9x']) {
        it(`puts exactly one town, village or capital in each land province (${seed})`, () => {
            const map = generateMap({ seed, version: MAP_VERSION });
            const settlements = settlementsOf(map).settlements.filter((s) => !s.foreign);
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

describe('foreign lands', () => {
    const map = generateMap({ seed: 'warmind', version: MAP_VERSION });
    const foreign = foreignRing(map);

    it('are shared out between a few named countries, with national borders only between them', () => {
        expect(foreign.countries.length).toBeGreaterThanOrEqual(4);
        expect(new Set(foreign.countries.map((c) => c.name)).size).toBe(foreign.countries.length);
        for (const c of foreign.cells) {
            if (c.sea) expect(c.country).toBe(-1);
            else expect(foreign.countries[c.country]).toBeDefined();
        }
        // Neighbouring countries have different colours
        for (const c of foreign.cells)
            for (const n of c.neighbours) {
                const m = foreign.cells[n];
                if (!c.sea && !m.sea && c.country !== m.country)
                    expect(foreign.countries[c.country].color).not.toBe(foreign.countries[m.country].color);
            }
        expect(foreign.borders.national.length).toBeGreaterThan(0);
        for (const b of foreign.borders.national) expect(b.countries[0]).not.toBe(b.countries[1]);
        expect(foreign.borders.frontier.length).toBeGreaterThan(0);
    });

    it('have a town or village in every foreign province, out to the map\u2019s edge, on the road network', () => {
        const { settlements, roads } = settlementsOf(map);
        const abroad = settlements.filter((s) => s.foreign);
        expect(abroad).toHaveLength(foreign.cells.filter((c) => !c.sea).length);
        const onRoad = (at) => roads.some((r) => r.points.some((q) => Math.hypot(q[0] - at[0], q[1] - at[1]) < 3));
        expect(abroad.filter((s) => onRoad(s.at)).length).toBeGreaterThan(abroad.length * 0.9);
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

describe('roads at town and capital signs', () => {
    it('stop at the edge of the sign, on both sides', async () => {
        const { cutOut } = await import('../client/js/ui/map.js');
        const line = [
            [0, 0],
            [10, 0],
            [20, 0],
            [30, 0],
        ];
        const pieces = cutOut(line, [{ at: [15, 0], r: 4 }]);
        expect(pieces).toHaveLength(2);
        expect(pieces[0][0]).toEqual([0, 0]);
        expect(pieces[0].at(-1)[0]).toBeCloseTo(11);
        expect(pieces[1][0][0]).toBeCloseTo(19);
        expect(pieces[1].at(-1)).toEqual([30, 0]);
        // A road ending in a town stops at its edge; no hole: unchanged
        expect(cutOut(line, [{ at: [30, 0], r: 4 }])[0].at(-1)[0]).toBeCloseTo(26);
        expect(cutOut(line, [])).toEqual([line]);
    });
});

describe('town and village names', () => {
    it('are written where they cross no road, nearly always', async () => {
        const { placeLabels } = await import('../client/js/ui/map.js');
        const map = generateMap({ seed: 'warmind', version: MAP_VERSION });
        const { settlements, roads } = settlementsOf(map);
        const national = settlements.filter((s) => !s.foreign);
        const labels = placeLabels(national, roads);
        const points = roads.flatMap((r) => r.points);
        const size = { town: [7, 4.9], village: [5.5, 3.3] };
        let crossing = 0;
        for (const { kind, name, spot } of labels) {
            const [h, letter] = size[kind];
            const w = name.length * letter;
            const left = spot.anchor === 'start' ? spot.x : spot.anchor === 'end' ? spot.x - w : spot.x - w / 2;
            if (points.some(([x, y]) => x >= left && x <= left + w && y >= spot.y - h * 0.75 && y <= spot.y + h * 0.25)) crossing++;
        }
        expect(labels.length).toBeGreaterThan(100);
        expect(crossing / labels.length).toBeLessThan(0.1);
    });
});

describe('mountain ranges as drawn', () => {
    it('have a rough edge that never goes outside the range', async () => {
        const { roughOutline } = await import('../client/js/ui/map.js');
        const map = generateMap({ seed: 'warmind', version: MAP_VERSION });
        const inside = ([x, y], poly) => {
            let isIn = false;
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const [xi, yi] = poly[i];
                const [xj, yj] = poly[j];
                if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) isIn = !isIn;
            }
            return isIn;
        };
        const toEdge = ([x, y], poly) =>
            Math.min(
                ...poly.map((a, i) => {
                    const b = poly[(i + 1) % poly.length];
                    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
                    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
                    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
                }),
            );
        for (const range of map.provinces.filter((p) => p.terrain === 'range')) {
            const rough = roughOutline(range.polygon, `test:${range.id}`);
            expect(rough.length).toBeGreaterThan(range.polygon.length);
            for (const pt of rough) expect(inside(pt, range.polygon) || toEdge(pt, range.polygon) < 0.1).toBe(true);
            // and it is rough: many points moved in
            expect(rough.filter((pt) => toEdge(pt, range.polygon) > 0.5).length).toBeGreaterThan(rough.length / 3);
        }
    });
});

describe('places and roads', () => {
    for (const seed of ['warmind', 'k3j9x', 'zz9']) {
        it(`puts every town and village on a road (${seed})`, () => {
            const map = generateMap({ seed, version: MAP_VERSION });
            const { settlements, roads } = settlementsOf(map);
            const points = roads.flatMap((r) => r.points);
            const off = settlements.filter((s) => !points.some((q) => Math.hypot(q[0] - s.at[0], q[1] - s.at[1]) < 3));
            expect(off.map((s) => s.name)).toEqual([]);
        });
    }
});
