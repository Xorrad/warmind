import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import {
    deployUnits,
    stackUnits,
    splitUnit,
    strengthenUnit,
    battalionCount,
    echelonOf,
    upgradeCampaign,
    ordinal,
    addUnit,
    unitsIn,
    movesLeft,
    refreshMoves,
} from '../engine/units.js';
import { validateAction, applyAction, moveTargets, moveCost, isPassable } from '../engine/actions.js';
import { UNITS, ACTION_COSTS, TERRAINS } from '../engine/config.js';

const map = generateMap({ seed: 'demo' });
const player = map.factions.find((f) => f.isPlayer);
const rich = { faction: player.id, balance: 100 };

const unit = (fields = {}) => ({
    id: 1,
    number: 1,
    name: '1st Battalion',
    faction: 0,
    province: 0,
    strength: 60,
    motivation: 0.5,
    ...fields,
});
/** A campaign of battalions 1 to n of faction 0 in province 0 (each with `fields[i]`). */
const battalions = (n, fields = []) => ({
    seed: 'x',
    units: Array.from({ length: n }, (_, i) => unit({ id: i + 1, number: i + 1, name: `${ordinal(i + 1)} Battalion`, ...fields[i] })),
    nextId: n + 1,
    numbers: { 0: n + 1 },
});

describe('ordinal', () => {
    it('names regiments in English', () => {
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual([
            '1st',
            '2nd',
            '3rd',
            '4th',
            '11th',
            '12th',
            '13th',
            '21st',
            '22nd',
            '101st',
            '111th',
        ]);
    });
});

describe('deployUnits', () => {
    const campaign = deployUnits(map);

    it('is deterministic for a map', () => {
        expect(deployUnits(generateMap({ seed: 'demo' }))).toEqual(campaign);
        expect(campaign.seed).toBe('demo');
    });

    it('puts a unit on every capital and one per provincesPerUnit provinces', () => {
        for (const f of map.factions) {
            const own = campaign.units.filter((u) => u.faction === f.id);
            const owned = map.provinces.filter((p) => p.owner === f.id).length;
            expect(own.some((u) => u.province === f.capital && battalionCount(u) === UNITS.start.capitalBattalions)).toBe(true);
            expect(own).toHaveLength(1 + Math.floor(owned / UNITS.provincesPerUnit));
        }
    });

    it('only places units in passable provinces their faction owns, one per province', () => {
        for (const u of campaign.units) {
            const p = map.provinces[u.province];
            expect(isPassable(p)).toBe(true);
            expect(p.owner).toBe(u.faction);
        }
        expect(new Set(campaign.units.map((u) => u.province)).size).toBe(campaign.units.length);
    });

    it('gives unique ids and numbers each faction from 1st', () => {
        expect(new Set(campaign.units.map((u) => u.id)).size).toBe(campaign.units.length);
        for (const f of map.factions) {
            const names = campaign.units.filter((u) => u.faction === f.id).map((u) => u.name);
            expect(names[0]).toBe('1st Brigade');
            expect(new Set(names).size).toBe(names.length);
        }
    });
});

describe('unit operations', () => {
    it('stacks units into a group that keeps them as they were', () => {
        const c = battalions(2, [
            { strength: 100, motivation: 1 },
            { strength: 20, motivation: 0 },
        ]);
        const [first, second] = c.units;
        const stacked = stackUnits(c, 1, 2);
        expect(stacked.units).toHaveLength(1);
        expect(stacked.units[0]).toMatchObject({ id: 1, name: '1st Regiment', strength: 60, motivation: 0.5, members: [first, second] });
        expect(battalionCount(stacked.units[0])).toBe(2);
        // Split back: the same two battalions
        expect(splitUnit(stacked, 1).units).toEqual([first, second]);
    });

    it('names a group after its echelon as it grows, and splits it into what was stacked', () => {
        let c = battalions(5);
        c = stackUnits(c, 1, 2);
        c = stackUnits(c, 3, 4); // a second group: "3rd Regiment"
        c = stackUnits(c, 1, 3); // the groups together: "1st Brigade"
        expect(c.units.map((u) => u.name)).toEqual(['1st Brigade', '5th Battalion']);
        c = stackUnits(c, 1, 5);
        expect(c.units[0].name).toBe('1st Division');
        // Each split undoes one stack
        const split = splitUnit(c, 1);
        expect(split.units.map((u) => u.name)).toEqual(['1st Brigade', '5th Battalion']);
        const again = splitUnit(split, 1);
        expect(again.units.map((u) => u.name)).toEqual(['1st Regiment', '3rd Regiment', '5th Battalion']);
        expect(splitUnit(again, 1).units.map((u) => u.name)).toEqual(['1st Battalion', '2nd Battalion', '3rd Regiment', '5th Battalion']);
    });

    it('stacks several units at once into one group of them all', () => {
        const c = stackUnits(battalions(3), 1, [2, 3]);
        expect(c.units.map((u) => [u.name, u.members.length])).toEqual([['1st Brigade', 3]]);
        expect(splitUnit(c, 1).units).toEqual(battalions(3).units);
    });

    it('remembers a group stacked with a battalion, and splits back into them', () => {
        const c = stackUnits(battalions(4), 1, [2, 3]);
        const [brigade, battalion] = c.units;
        const both = stackUnits(c, 1, 4);
        expect(both.units[0].name).toBe('1st Brigade');
        expect(splitUnit(both, 1).units).toEqual([brigade, battalion]);
    });

    it('splits two stacked brigades back into the two brigades', () => {
        let c = battalions(6);
        c = stackUnits(stackUnits(c, 1, [2, 3]), 4, [5, 6]);
        expect(c.units.map((u) => u.name)).toEqual(['1st Brigade', '4th Brigade']);
        const [first, second] = c.units;
        const both = stackUnits(c, 1, 4);
        expect(both.units.map((u) => [u.name, battalionCount(u)])).toEqual([['1st Division', 6]]);
        expect(splitUnit(both, 1).units).toEqual([first, second]);
    });

    it('gives NATO marks by the battalions held', () => {
        expect([1, 2, 3, 4, 5, 6, 7, 9, 10, 12].map((n) => echelonOf(n).mark)).toEqual([
            'II',
            'III',
            'X',
            'X',
            'XX',
            'XX',
            'XXX',
            'XXX',
            'XXXX',
            'XXXX',
        ]);
    });

    it('strengthens every battalion up to the maximum', () => {
        expect(strengthenUnit(unit({ strength: 50 })).strength).toBe(50 + UNITS.strengthenAmount);
        expect(strengthenUnit(unit({ strength: UNITS.maxStrength - 1 })).strength).toBe(UNITS.maxStrength);
        const group = stackUnits(battalions(2, [{ strength: 50 }, { strength: 90 }]), 1, 2).units[0];
        expect(strengthenUnit(group).members.map((m) => m.strength)).toEqual([50 + UNITS.strengthenAmount, UNITS.maxStrength]);
    });

    it('turns units saved with a size into groups of as many battalions', () => {
        const old = {
            seed: 'x',
            units: [
                { id: 1, name: '1st Division', faction: 0, province: 3, size: 3, strength: 70, motivation: 0.5 },
                { id: 2, name: '2nd Division', faction: 0, province: 4, size: 1, strength: 40, motivation: 0.5, movesUsed: 1 },
            ],
            nextId: 3,
            numbers: { 0: 3 },
        };
        const c = upgradeCampaign(old);
        expect(c.units.map((u) => [u.id, u.name, battalionCount(u), u.province, u.strength])).toEqual([
            [1, '1st Brigade', 3, 3, 70],
            [2, '2nd Battalion', 1, 4, 40],
        ]);
        expect(movesLeft(c.units[1])).toBe(0);
        expect(upgradeCampaign(c)).toBe(c);
    });

    it('numbers new units per faction', () => {
        const c = { seed: 'x', units: [], nextId: 7, numbers: { 0: 3 } };
        const first = addUnit(c, { faction: 0, province: 0, strength: 50, motivation: 0.5 });
        expect(first.unit).toMatchObject({ id: 7, number: 3, name: '3rd Battalion' });
        expect(first.campaign).toMatchObject({ nextId: 8, numbers: { 0: 4 } });
    });
});

describe('actions', () => {
    const campaign = deployUnits(map);
    const own = campaign.units.find((u) => u.faction === player.id && u.province === player.capital);

    describe('move', () => {
        it('lists own passable neighbours with their terrain cost', () => {
            const targets = moveTargets(campaign, map, own.id);
            expect(targets.length).toBeGreaterThan(0);
            for (const { province, cost } of targets) {
                const p = map.provinces[province];
                expect(map.provinces[own.province].neighbours).toContain(province);
                expect(p.owner).toBe(player.id);
                expect(cost).toBe(ACTION_COSTS.move * TERRAINS[p.terrain].moveCost);
            }
        });

        it('moves a unit to an own neighbour and charges the terrain cost', () => {
            const to = moveTargets(campaign, map, own.id)[0].province;
            const v = validateAction(campaign, map, rich, { type: 'move', unitId: own.id, to });
            expect(v).toEqual({ ok: true, cost: moveCost(map, own.province, map.provinces[to]) });
            const after = applyAction(campaign, { type: 'move', unitId: own.id, to });
            expect(after.units.find((u) => u.id === own.id).province).toBe(to);
            expect(campaign.units.find((u) => u.id === own.id).province).toBe(own.province); // pure
        });

        it('refuses enemy, impassable and distant provinces', () => {
            const ownedProvinces = map.provinces.filter((p) => p.owner === player.id);
            const front = ownedProvinces.find((p) => p.neighbours.some((n) => map.provinces[n].owner !== player.id));
            const enemy = front.neighbours.find((n) => map.provinces[n].owner !== player.id);
            const atFront = { ...campaign, units: [...campaign.units, { ...own, id: 999, province: front.id }] };
            expect(validateAction(atFront, map, rich, { type: 'move', unitId: 999, to: enemy })).toMatchObject({
                ok: false,
                reason: expect.stringMatching(/attacked/),
            });

            const sea = map.provinces.find((p) => p.terrain === 'sea');
            expect(validateAction(campaign, map, rich, { type: 'move', unitId: own.id, to: sea.id }).ok).toBe(false);

            const far = ownedProvinces.find((p) => p.id !== own.province && !map.provinces[own.province].neighbours.includes(p.id));
            expect(validateAction(campaign, map, rich, { type: 'move', unitId: own.id, to: far.id })).toMatchObject({
                ok: false,
                reason: expect.stringMatching(/not next/),
            });
        });
    });

    it('refuses actions without enough AP, on missing units and on enemy units', () => {
        expect(validateAction(campaign, map, { faction: player.id, balance: 1 }, { type: 'strengthen', unitId: own.id })).toMatchObject({
            ok: false,
            cost: ACTION_COSTS.strengthen,
        });
        expect(validateAction(campaign, map, rich, { type: 'split', unitId: 12345 }).ok).toBe(false);
        const enemyUnit = campaign.units.find((u) => u.faction !== player.id);
        expect(validateAction(campaign, map, rich, { type: 'split', unitId: enemyUnit.id }).ok).toBe(false);
    });

    it('strengthens, and refuses a fully equipped unit', () => {
        const after = applyAction(campaign, { type: 'strengthen', unitId: own.id });
        expect(after.units.find((u) => u.id === own.id).strength).toBe(UNITS.start.strength + UNITS.strengthenAmount);
        const full = { ...campaign, units: campaign.units.map((u) => (u.id === own.id ? { ...u, strength: UNITS.maxStrength } : u)) };
        expect(validateAction(full, map, rich, { type: 'strengthen', unitId: own.id }).ok).toBe(false);
    });

    it('splits a group into its battalions, and refuses a single battalion', () => {
        const after = applyAction(campaign, { type: 'split', unitId: own.id });
        const here = unitsIn(after, own.province);
        expect(here.map((u) => u.name)).toEqual(own.members.map((m) => m.name));
        expect(here.every((u) => u.strength === own.strength && !u.members)).toBe(true);
        expect(after.units).toHaveLength(campaign.units.length + UNITS.start.capitalBattalions - 1);
        expect(validateAction(after, map, rich, { type: 'split', unitId: here[1].id })).toMatchObject({ ok: false });
    });

    it('stacks two units in the same province only', () => {
        const split = applyAction(campaign, { type: 'split', unitId: own.id });
        const [a, b] = unitsIn(split, own.province);
        expect(validateAction(split, map, rich, { type: 'stack', unitId: a.id, otherId: b.id })).toEqual({
            ok: true,
            cost: ACTION_COSTS.stack,
        });
        const stacked = applyAction(split, { type: 'stack', unitId: a.id, otherId: b.id });
        expect(unitsIn(stacked, own.province)).toHaveLength(UNITS.start.capitalBattalions - 1);
        expect(stacked.units.find((u) => u.id === a.id).members).toEqual([a, b]);

        const elsewhere = campaign.units.find((u) => u.faction === player.id && u.id !== own.id);
        expect(validateAction(campaign, map, rich, { type: 'stack', unitId: own.id, otherId: elsewhere.id })).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/same province/),
        });
        const army = stackUnits(battalions(UNITS.maxBattalions), 1, 2);
        let big = { ...army, units: army.units.map((u) => ({ ...u, faction: player.id, province: own.province })) };
        for (let id = 3; id <= UNITS.maxBattalions; id++) big = stackUnits(big, 1, id);
        big = { ...campaign, units: [...campaign.units, { ...big.units[0], id: 500 }] };
        expect(validateAction(big, map, rich, { type: 'stack', unitId: own.id, otherId: 500 }).ok).toBe(false);
    });
});

describe('daily moves', () => {
    const campaign = deployUnits(map);
    const own = campaign.units.find((u) => u.faction === player.id && u.province === player.capital);

    it('lets a unit move once a day', () => {
        const [first, second] = moveTargets(campaign, map, own.id);
        const moved = applyAction(campaign, { type: 'move', unitId: own.id, to: first.province });
        const after = moved.units.find((u) => u.id === own.id);
        expect(movesLeft(after)).toBe(UNITS.movesPerDay - 1);
        expect(moveTargets(moved, map, own.id)).toEqual([]);
        const back = map.provinces[first.province].neighbours.find((n) => map.provinces[n].owner === player.id) ?? second.province;
        expect(validateAction(moved, map, rich, { type: 'move', unitId: own.id, to: back })).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/already moved/),
        });
        // Other actions are still allowed
        expect(validateAction(moved, map, rich, { type: 'strengthen', unitId: own.id }).ok).toBe(true);
    });

    it('gives the moves back on a new day', () => {
        const to = moveTargets(campaign, map, own.id)[0].province;
        const moved = applyAction(campaign, { type: 'move', unitId: own.id, to });
        const rested = refreshMoves(moved);
        expect(movesLeft(rested.units.find((u) => u.id === own.id))).toBe(UNITS.movesPerDay);
        expect(moveTargets(rested, map, own.id).length).toBeGreaterThan(0);
        // Only the chosen units when a filter is given
        const enemyOnly = refreshMoves(moved, (u) => u.faction !== player.id);
        expect(movesLeft(enemyOnly.units.find((u) => u.id === own.id))).toBe(0);
    });

    it('keeps the moves already used when stacking or splitting', () => {
        const to = moveTargets(campaign, map, own.id)[0].province;
        const moved = applyAction(campaign, { type: 'move', unitId: own.id, to });
        const split = applyAction(moved, { type: 'split', unitId: own.id });
        expect(unitsIn(split, to)).toHaveLength(UNITS.start.capitalBattalions);
        for (const u of unitsIn(split, to)) expect(movesLeft(u)).toBe(0);
        const [a, b] = unitsIn(split, to);
        const rested = { ...split, units: split.units.map((u) => (u.id === a.id ? { ...u, movesUsed: 0 } : u)) };
        expect(movesLeft(stackUnits(rested, a.id, b.id).units.find((u) => u.id === a.id))).toBe(0);
    });
});
