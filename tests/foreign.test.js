import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { foreignRing, withFrontier, pointInPolygon, RING_SHARE } from '../engine/foreign.js';

const map = generateMap({ seed: 'foreign-test' });

describe('foreignRing', () => {
    const { ring, cells } = foreignRing(map);

    it('surrounds the map with a ring of cells', () => {
        expect(ring).toBe(Math.round(Math.min(map.width, map.height) * RING_SHARE));
        expect(cells.length).toBeGreaterThan(20);
        // Every side of the ring is covered: a point beyond each edge lies in a cell
        const probes = [
            [map.width / 2, -ring / 2],
            [map.width / 2, map.height + ring / 2],
            [-ring / 2, map.height / 2],
            [map.width + ring / 2, map.height / 2],
            [-ring / 2, -ring / 2],
        ];
        for (const probe of probes) expect(cells.some((c) => pointInPolygon(probe, c.polygon))).toBe(true);
    });

    it('stays within the ring', () => {
        for (const c of cells)
            for (const [x, y] of c.polygon) {
                expect(x).toBeGreaterThanOrEqual(-ring - 1e-6);
                expect(y).toBeGreaterThanOrEqual(-ring - 1e-6);
                expect(x).toBeLessThanOrEqual(map.width + ring + 1e-6);
                expect(y).toBeLessThanOrEqual(map.height + ring + 1e-6);
            }
    });

    it('continues the borders of the map: where two provinces meet on its edge, a foreign border starts', () => {
        const onEdge = ([x, y]) => x === 0 || y === 0 || x === map.width || y === map.height;
        const corner = ([x, y]) => (x === 0 || x === map.width) && (y === 0 || y === map.height);
        // Points of the edge shared by two provinces
        const count = new Map();
        for (const p of map.provinces)
            for (const pt of new Set(p.polygon.filter(onEdge).map(String))) count.set(pt, (count.get(pt) ?? 0) + 1);
        const meeting = [...count]
            .filter(([pt, n]) => n >= 2 && !corner(pt.split(',').map(Number)))
            .map(([pt]) => pt.split(',').map(Number));
        expect(meeting.length).toBeGreaterThan(10);
        const foreignPoints = cells.flatMap((c) => c.polygon);
        for (const [x, y] of meeting) expect(foreignPoints.some(([fx, fy]) => Math.hypot(fx - x, fy - y) < 1.5)).toBe(true);
    });

    it('gives the provinces on the edge a jagged frontier that fits the foreign provinces', () => {
        const { frontier } = foreignRing(map);
        expect(frontier.length).toBeGreaterThan(20);
        const edgeProvinces = map.provinces.filter((p) =>
            p.polygon.some(([x, y]) => x === 0 || y === 0 || x === map.width || y === map.height),
        );
        let bent = 0;
        for (const p of edgeProvinces) {
            const out = withFrontier(p.polygon, frontier, map);
            // Same province, more points where it meets the frontier, and some of them off the straight edge
            expect(out.length).toBeGreaterThanOrEqual(p.polygon.length);
            if (
                out.some(
                    ([x, y]) =>
                        (x > -8 && x < 0) ||
                        (x > map.width && x < map.width + 8) ||
                        (y > -8 && y < 0) ||
                        (y > map.height && y < map.height + 8),
                )
            )
                bent++;
        }
        expect(bent).toBeGreaterThan(edgeProvinces.length / 2);
        // Every point of a frontier line is a point of a foreign province (both sides fit)
        const foreignPoints = new Set(cells.flatMap((c) => c.polygon.map(String)));
        for (const line of frontier) for (const pt of line) expect(foreignPoints.has(String(pt))).toBe(true);
    });

    it('is the same for the same map', () => {
        expect(foreignRing(map)).toEqual(foreignRing(generateMap({ seed: 'foreign-test' })));
    });

    it('continues the sea where the edge of the map is sea', () => {
        const seaAtEdge = map.provinces.some((p) => p.terrain === 'sea' && p.polygon.some(([x, y]) => x <= 0 || y <= 0));
        if (seaAtEdge) expect(cells.some((c) => c.sea)).toBe(true);
        expect(cells.some((c) => !c.sea)).toBe(true);
    });
});

describe('version 2: an irregular country', () => {
    const v2 = generateMap({ seed: 'foreign-test', version: 2 });
    const { cells } = foreignRing(v2);

    it('does not touch the rectangle: foreign provinces all round', () => {
        for (const p of v2.provinces)
            for (const [x, y] of p.polygon) {
                expect(x).toBeGreaterThan(0);
                expect(y).toBeGreaterThan(0);
                expect(x).toBeLessThan(v2.width);
                expect(y).toBeLessThan(v2.height);
            }
    });

    it('fits the foreign provinces exactly along its outline', () => {
        // Points of the outline: on one province of the country only
        const count = new Map();
        for (const p of v2.provinces.filter((q) => q.terrain !== 'range'))
            for (const pt of new Set(p.polygon.map(String))) count.set(pt, (count.get(pt) ?? 0) + 1);
        const outline = [...count].filter(([, n]) => n === 1).map(([pt]) => pt);
        expect(outline.length).toBeGreaterThan(100);
        const foreignPoints = new Set(cells.flatMap((c) => c.polygon.map(String)));
        for (const pt of outline) expect(foreignPoints.has(pt)).toBe(true);
    });
});
