import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { riversOf, riverBetween, borderKey } from '../engine/rivers.js';
import { settlementsOf, bridgeBetween } from '../engine/settlements.js';
import { deployUnits } from '../engine/units.js';
import { moveCost, unbridgedRiver, validateAction, attackCostFor, attackCost } from '../engine/actions.js';
import { ACTION_COSTS, TERRAINS } from '../engine/config.js';

const map = generateMap({ seed: 'warmind', version: MAP_VERSION });
const key = (q) => `${q[0]},${q[1]}`;
/** Provinces each border point belongs to. */
const provincesAt = new Map();
for (const p of map.provinces) for (const q of p.polygon) provincesAt.set(key(q), [...(provincesAt.get(key(q)) ?? []), p]);

describe('rivers', () => {
    const { rivers, lakes, borders } = riversOf(map);

    it('are found on every map, the same each time', () => {
        expect(rivers.length).toBeGreaterThan(5);
        expect(borders.size).toBeGreaterThan(10);
        expect(riversOf(generateMap({ seed: 'warmind', version: MAP_VERSION }))).toBe(riversOf(map));
        for (const lake of lakes) expect(lake.points.length).toBeGreaterThan(5);
    });

    it('run along province borders, between land provinces', () => {
        for (const river of rivers)
            for (let i = 1; i < river.points.length; i++) {
                const [a, b] = [provincesAt.get(key(river.points[i - 1])), provincesAt.get(key(river.points[i]))];
                expect(a, 'a river point is a border point').toBeDefined();
                const shared = a.filter((p) => b.includes(p));
                expect(shared).toHaveLength(2);
                for (const p of shared) expect(['sea', 'range']).not.toContain(p.terrain);
                expect(borders.has(borderKey(shared[0].id, shared[1].id))).toBe(true);
            }
    });

    it('end at the sea, the frontier or another river', () => {
        const riverPoints = new Set(rivers.flatMap((r) => r.points.map(key)));
        for (const river of rivers) {
            const end = river.points.at(-1);
            const at = provincesAt.get(key(end));
            const isMouth = at.length === 1 || at.some((p) => p.terrain === 'sea');
            const joins = rivers.some((r) => r !== river && r.points.some((q) => key(q) === key(end)));
            expect(isMouth || (joins && riverPoints.has(key(end)))).toBe(true);
        }
    });
});

describe('bridges and the cost of crossing', () => {
    const pairs = [...riversOf(map).borders].map((k) => k.split('|').map(Number));
    const bridged = pairs.filter(([a, b]) => bridgeBetween(map, a, b));
    const open = pairs.filter(([a, b]) => !bridgeBetween(map, a, b));

    it('has some rivers bridged by roads, and most not', () => {
        expect(bridged.length).toBeGreaterThan(0);
        expect(open.length).toBeGreaterThan(bridged.length);
        for (const k of settlementsOf(map).bridges) expect(riversOf(map).borders.has(k)).toBe(true);
    });

    it('doubles the cost of moving across an unbridged river, not across a bridge', () => {
        const passable = ([a, b]) => TERRAINS[map.provinces[a].terrain].passable && TERRAINS[map.provinces[b].terrain].passable;
        const [a, b] = open.find(passable);
        expect(riverBetween(map, a, b)).toBe(true);
        expect(unbridgedRiver(map, a, b)).toBe(true);
        const base = ACTION_COSTS.move * (TERRAINS[map.provinces[b].terrain].moveCost ?? 1);
        expect(moveCost(map, a, map.provinces[b])).toBe(base * ACTION_COSTS.riverCrossing);
        const [c, d] = bridged.find(passable);
        expect(moveCost(map, c, map.provinces[d])).toBe(ACTION_COSTS.move * (TERRAINS[map.provinces[d].terrain].moveCost ?? 1));
        // No river at all: the plain cost
        const p = map.provinces.find((q) => q.owner >= 0 && q.neighbours.some((n) => !riverBetween(map, q.id, n)));
        const n = p.neighbours.find((m) => !riverBetween(map, p.id, m));
        expect(unbridgedRiver(map, p.id, n)).toBe(false);
    });

    it('charges a move or an attack across an unbridged river in validateAction', () => {
        const passable = ([a, b]) => TERRAINS[map.provinces[a].terrain].passable && TERRAINS[map.provinces[b].terrain].passable;
        const [a, b] = open.find(([x, y]) => passable([x, y]) && map.provinces[x].owner >= 0 && map.provinces[y].owner >= 0);
        const faction = map.provinces[a].owner;
        const campaign = deployUnits(map);
        const unit = { id: 9999, faction, province: a, size: 2, strength: 70, motivation: 0.5, name: 'Test' };
        const withUnit = { ...campaign, units: [...campaign.units, unit], owners: { [a]: faction, [b]: faction } };
        const owned = { ...map, provinces: map.provinces.map((p) => (p.id === b ? { ...p, owner: faction } : p)) };
        const move = validateAction(withUnit, owned, { faction, balance: 100 }, { type: 'move', unitId: 9999, to: b });
        expect(move).toEqual({ ok: true, cost: moveCost(map, a, map.provinces[b]) });
        expect(move.cost).toBe(ACTION_COSTS.move * (TERRAINS[map.provinces[b].terrain].moveCost ?? 1) * ACTION_COSTS.riverCrossing);
        const enemy = {
            ...map,
            provinces: map.provinces.map((p) => (p.id === b ? { ...p, owner: (faction + 1) % map.factions.length } : p)),
        };
        expect(attackCostFor(withUnit, enemy, [9999], b)).toBe(attackCost(1) * ACTION_COSTS.riverCrossing);
    });
});
