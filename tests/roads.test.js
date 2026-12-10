import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { deployUnits, ownerOf, movesLeft } from '../engine/units.js';
import { validateAction, applyAction } from '../engine/actions.js';
import { roadLinks, relocateTargets } from '../engine/roads.js';
import { ACTION_COSTS, RELOCATE } from '../engine/config.js';

const map = generateMap({ seed: 'demo' });
const base = deployUnits(map);
const links = roadLinks(map);
/** Every unit's relocation targets, to find cases. */
const all = base.units.map((u) => ({ unit: u, targets: relocateTargets(base, map, u.id) }));
const roadKind = (a, b) => links.get(a)?.get(b);

describe('road links', () => {
    it('join neighbouring provinces, both ways, with highways among them', () => {
        const kinds = new Set();
        for (const [a, near] of links) {
            for (const [b, kind] of near) {
                expect(map.provinces[a].neighbours).toContain(b);
                expect(roadKind(b, a)).toBe(kind);
                kinds.add(kind);
            }
        }
        expect([...kinds].sort()).toEqual(['highway', 'medium', 'small']);
    });
});

describe('relocating', () => {
    it('follows medium roads or highways through the faction’s land, up to the limits', () => {
        const some = all.filter((x) => x.targets.length);
        expect(some.length).toBeGreaterThan(0);
        for (const { unit, targets } of some) {
            for (const { province, path } of targets) {
                expect(path.at(-1)).toBe(province);
                expect(path.length).toBeLessThanOrEqual(RELOCATE.highwaySteps);
                const steps = path.map((id, i) => roadKind(i ? path[i - 1] : unit.province, id));
                expect(steps.every((k) => k === 'highway' || k === 'medium')).toBe(true);
                if (path.length > RELOCATE.roadSteps) expect(steps.every((k) => k === 'highway')).toBe(true);
                for (const id of path) expect(ownerOf(base, map, id)).toBe(unit.faction);
            }
        }
    });

    it('reaches further than a move along highways', () => {
        expect(all.some((x) => x.targets.some((t) => t.path.length > RELOCATE.roadSteps))).toBe(true);
    });

    it('costs a flat price and is the unit’s move of the day', () => {
        const { unit, targets } = all.find((x) => x.targets.some((t) => t.path.length > 1));
        const far = targets.find((t) => t.path.length > 1);
        const actor = { faction: unit.faction, balance: 10 };
        const action = { type: 'relocate', unitId: unit.id, to: far.province };
        expect(validateAction(base, map, actor, action)).toEqual({ ok: true, cost: ACTION_COSTS.relocate });
        const after = applyAction(base, action, map);
        const moved = after.units.find((u) => u.id === unit.id);
        expect(moved.province).toBe(far.province);
        expect(movesLeft(moved)).toBe(0);
        expect(validateAction(after, map, actor, { ...action, to: unit.province }).ok).toBe(false);
        expect(validateAction(base, map, { ...actor, balance: ACTION_COSTS.relocate - 1 }, action).ok).toBe(false);
    });

    it('does not go where no road of the faction leads', () => {
        const { unit } = all.find((x) => x.targets.length);
        const reachable = new Set(relocateTargets(base, map, unit.id).map((t) => t.province));
        const elsewhere = map.provinces.find((p) => p.owner === unit.faction && p.id !== unit.province && !reachable.has(p.id));
        const enemy = map.provinces.find((p) => p.owner >= 0 && p.owner !== unit.faction);
        const actor = { faction: unit.faction, balance: 10 };
        expect(validateAction(base, map, actor, { type: 'relocate', unitId: unit.id, to: elsewhere.id }).ok).toBe(false);
        expect(validateAction(base, map, actor, { type: 'relocate', unitId: unit.id, to: enemy.id }).ok).toBe(false);
    });
});
