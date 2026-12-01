import { describe, it, expect } from 'vitest';
import { generateMap, MAP_VERSION } from '../engine/mapgen.js';
import { riversOf, riverBetween, borderKey } from '../engine/rivers.js';
import { settlementsOf, bridgeBetween } from '../engine/settlements.js';
import { deployUnits } from '../engine/units.js';
import { foreignRing } from '../engine/foreign.js';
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

    it('run along province borders, between land provinces (in the country)', () => {
        for (const river of rivers)
            for (let i = 1; i < river.points.length; i++) {
                const [a, b] = [provincesAt.get(key(river.points[i - 1])), provincesAt.get(key(river.points[i]))];
                // (abroad, or on the frontier: foreign provinces, not the game's)
                if (!a || !b || a.length < 2 || b.length < 2) continue;
                const shared = a.filter((p) => b.includes(p));
                if (shared.length < 2) continue;
                expect(shared).toHaveLength(2);
                for (const p of shared) expect(['sea', 'range']).not.toContain(p.terrain);
                expect(borders.has(borderKey(shared[0].id, shared[1].id))).toBe(true);
            }
    });

    it('end at the sea, abroad (a foreign sea or off the map) or in another river', () => {
        const riverPoints = new Set(rivers.flatMap((r) => r.points.map(key)));
        const { cells } = foreignRing(map);
        const foreignAt = new Map();
        for (const c of cells) for (const q of c.polygon) foreignAt.set(key(q), [...(foreignAt.get(key(q)) ?? []), c]);
        for (const river of rivers) {
            const end = river.points.at(-1);
            const at = provincesAt.get(key(end)) ?? [];
            const abroad = foreignAt.get(key(end)) ?? [];
            const isMouth = at.some((p) => p.terrain === 'sea') || abroad.some((c) => c.sea) || at.length + abroad.length === 1;
            const joins = rivers.some((r) => r !== river && r.points.some((q) => key(q) === key(end)));
            expect(isMouth || (joins && riverPoints.has(key(end)))).toBe(true);
        }
    });
});

describe('rivers and the foreign lands', () => {
    it('flow out of the country and in from abroad on some maps', () => {
        let out = 0;
        let into = 0;
        for (const seed of ['warmind', 'abc123', 'k3j9x', 'zz9']) {
            const m = generateMap({ seed, version: MAP_VERSION });
            const national = new Set(m.provinces.flatMap((p) => p.polygon.map(key)));
            for (const r of riversOf(m).rivers) {
                if (national.has(key(r.points[0])) && !national.has(key(r.points.at(-1)))) out++;
                if (!national.has(key(r.points[0]))) into++;
            }
        }
        expect(out).toBeGreaterThan(0);
        expect(into).toBeGreaterThan(0);
    });

    it('only make the country\u2019s borders into river borders', () => {
        for (const k of riversOf(map).borders) for (const id of k.split('|').map(Number)) expect(id).toBeGreaterThanOrEqual(0);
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

describe('where rivers end', () => {
    for (const seed of ['warmind', 'abc123', 'zz9']) {
        it(`at the sea, in another river, or in a lake; never off the map (${seed})`, () => {
            const m = generateMap({ seed, version: MAP_VERSION });
            const { rivers, lakes } = riversOf(m);
            const { cells, ring } = foreignRing(m);
            const seaPoints = new Set([
                ...m.provinces.filter((p) => p.terrain === 'sea').flatMap((p) => p.polygon.map(key)),
                ...cells.filter((c) => c.sea).flatMap((c) => c.polygon.map(key)),
            ]);
            for (const river of rivers) {
                const end = river.points.at(-1);
                const [x, y] = end;
                expect(Math.min(x + ring, y + ring, m.width + ring - x, m.height + ring - y)).toBeGreaterThan(10);
                const atSea = seaPoints.has(key(end));
                const joins = rivers.some((r) => r !== river && r.points.some((q) => key(q) === key(end)));
                const lake = lakes.some((l) => Math.hypot(l.at[0] - x, l.at[1] - y) < 0.01);
                expect(atSea || joins || lake).toBe(true);
            }
        });
    }
});
