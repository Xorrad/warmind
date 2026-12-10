import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { normalizeSetup, newMapOptions, mapOptionsOf, campaignMap, newCampaign } from '../engine/setup.js';
import { battalionCount } from '../engine/units.js';
import { settlementsOf } from '../engine/settlements.js';
import { playDay } from '../engine/ai.js';
import { SETUP, UNITS, FACTIONS, FACTION_SIDES } from '../engine/config.js';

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

    it("keeps the player's faction among the factions", () => {
        expect(normalizeSetup({ factions: 4, player: 3 }).player).toBe(3);
        expect(normalizeSetup({ factions: 4, player: '2' }).player).toBe(2);
        for (const player of [4, -1, 1.5, 'x', null]) expect(normalizeSetup({ factions: 4, player }).player).toBe(0);
    });

    it("keeps the player's starting points in range", () => {
        expect(normalizeSetup({ points: '25' }).points).toBe(25);
        expect(normalizeSetup({ points: 12.6 }).points).toBe(13);
        expect(normalizeSetup({ points: -5 }).points).toBe(SETUP.points.min);
        expect(normalizeSetup({ points: 1e6 }).points).toBe(SETUP.points.max);
        expect(normalizeSetup({ points: 'x' }).points).toBe(SETUP.defaults.points);
        // (setups saved before the slider)
        expect(normalizeSetup({ factions: 4 }).points).toBe(SETUP.defaults.points);
    });
});

describe('faction names', () => {
    // Each faction's middle, from 0 to 1 across the country (y: 0 north)
    const middles = (map) => {
        const lands = land(map);
        const xs = lands.map((p) => p.center[0]);
        const ys = lands.map((p) => p.center[1]);
        return map.factions.map((f) => {
            const own = lands.filter((p) => p.owner === f.id);
            const x = own.reduce((t, p) => t + p.center[0], 0) / own.length;
            const y = own.reduce((t, p) => t + p.center[1], 0) / own.length;
            return [
                (x - Math.min(...xs)) / (Math.max(...xs) - Math.min(...xs)),
                (y - Math.min(...ys)) / (Math.max(...ys) - Math.min(...ys)),
            ];
        });
    };
    const sides = { Northern: ([, v]) => 1 - v, Southern: ([, v]) => v, Eastern: ([u]) => u };
    const offs = { Northern: ([u]) => Math.abs(u - 0.5), Southern: ([u]) => Math.abs(u - 0.5), Eastern: ([, v]) => Math.abs(v - 0.5) };

    it('fit where the factions lie, on many maps', () => {
        let named = 0;
        for (let i = 0; i < 24; i++) {
            const map = generateMap(newMapOptions(`names${i}`, { size: 'small', factions: 2 + (i % 7) }));
            const where = middles(map);
            for (const [word, out] of Object.entries(sides)) {
                const f = map.factions.find((x) => x.name.startsWith(word));
                if (!f) continue;
                named++;
                // Furthest that way of all, and in the outer part of the country
                expect(Math.max(...where.map(out)), `${map.seed}: ${f.name}`).toBe(out(where[f.id]));
                expect(out(where[f.id])).toBeGreaterThanOrEqual(1 - FACTION_SIDES.share);
                // Mainly that way from the middle (within 45°)
                expect(out(where[f.id]) - 0.5).toBeGreaterThanOrEqual(offs[word](where[f.id]));
            }
            expect(new Set(map.factions.map((f) => f.name)).size).toBe(map.factions.length);
            expect(new Set(map.factions.map((f) => f.color)).size).toBe(map.factions.length);
        }
        // (the side names are still used)
        expect(named).toBeGreaterThan(10);
    });

    it('stay as they were on older maps', () => {
        const map = generateMap({ seed: 'names', version: 3, factionCount: 8 });
        expect(map.factions.map((f) => f.name)).toEqual(FACTIONS.slice(0, 8).map((f) => f.name));
    });
});

describe("the player's faction", () => {
    const setup = { size: 'small', factions: 4, player: 2 };
    const map = generateMap(newMapOptions('pick', setup));

    it('is the one picked, on the same map', () => {
        expect(map.factions.filter((f) => f.isPlayer).map((f) => f.id)).toEqual([2]);
        const strip = (m) => ({ ...m, factions: m.factions.map(({ isPlayer: _isPlayer, ...f }) => f) });
        expect(strip(map)).toEqual(strip(generateMap(newMapOptions('pick', { ...setup, player: 0 }))));
    });

    it('stays the one picked in the campaign, the others being the enemies', () => {
        const campaign = newCampaign(map, setup, '2026-12-05');
        expect(campaign.setup.player).toBe(2);
        expect(campaignMap(campaign).factions.find((f) => f.isPlayer).id).toBe(2);
        expect(Object.keys(campaign.ai).map(Number)).toEqual([0, 1, 3]);
    });

    it('is the first faction in campaigns from before the choice', () => {
        const { player: _player, ...older } = normalizeSetup(setup);
        const campaign = { seed: 'pick', mapVersion: MAP_VERSION, setup: older, units: [] };
        expect(campaignMap(campaign).factions.find((f) => f.isPlayer).id).toBe(0);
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

    it('places a few regiments in every town and the capital, plus one per frontline province on the frontline', () => {
        const towns = new Set(
            settlementsOf(map)
                .settlements.filter((s) => s.kind === 'town' && !s.foreign)
                .map((s) => s.province),
        );
        const { cityRegiments, battalions, capitalBattalions } = UNITS.start;
        // Province id -> the battalion counts of the units there
        const groups = (campaign, faction) => {
            const at = new Map();
            for (const u of campaign.units.filter((x) => x.faction === faction))
                at.set(u.province, [...(at.get(u.province) ?? []), battalionCount(u)]);
            return at;
        };
        const regiments = (n) => new Array(n).fill(battalions);
        for (const placement of ['cities', 'frontline']) {
            const campaign = newCampaign(map, { ...setup, placement }, '2026-12-05');
            for (const f of map.factions) {
                const isFront = (p) => p.neighbours.some((n) => map.provinces[n].owner !== f.id);
                const expected = new Map();
                for (const p of land(map).filter((x) => x.owner === f.id)) {
                    const here = [];
                    if (p.id === f.capital) here.push(capitalBattalions);
                    if (placement === 'frontline' && p.id !== f.capital && isFront(p)) here.push(battalions);
                    if (p.id === f.capital || towns.has(p.id)) here.push(...regiments(cityRegiments[placement]));
                    if (here.length) expected.set(p.id, here);
                }
                expect(groups(campaign, f.id)).toEqual(expected);
            }
        }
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
        // Nothing to spend on: no units, and an army in training too big to recruit more
        const training = map.factions.flatMap((f) => Array.from({ length: 500 }, () => ({ faction: f.id, province: f.capital, days: 9 })));
        const idle = { ...c, units: [], training };
        const after = playDay(idle, map, '2026-12-05').campaign;
        for (const id of [1, 2, 3]) expect(after.ai[id]).toBeGreaterThanOrEqual(SETUP.startingPoints * 3);
    });
});
