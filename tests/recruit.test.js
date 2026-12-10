import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { deployUnits, ownerOf, strengthenUnit, stackUnits, battalionCount } from '../engine/units.js';
import { validateAction, applyAction } from '../engine/actions.js';
import { recruitProvinces, recruitCost, armySize, trainingOf, endOfDay, isDrilling } from '../engine/recruit.js';
import { playFaction } from '../engine/ai.js';
import { settleGame } from '../engine/turn.js';
import { newCampaign } from '../engine/setup.js';
import { RECRUIT, UNITS } from '../engine/config.js';

const map = generateMap({ seed: 'demo' });
const player = map.factions.find((f) => f.isPlayer).id;
const base = deployUnits(map);
const towns = recruitProvinces(map);
/** One of the player's towns (or capital), and one of the player's provinces without any. */
const town = [...towns].find((id) => map.provinces[id].owner === player);
const plain = map.provinces.find((p) => p.owner === player && !towns.has(p.id)).id;
const enemyTown = [...towns].find((id) => map.provinces[id].owner !== player);
const actor = (balance = 100) => ({ faction: player, balance });

describe('where and for how much', () => {
    it('raises battalions in capitals and towns', () => {
        for (const f of map.factions) expect(towns.has(f.capital)).toBe(true);
        expect(towns.size).toBeGreaterThan(map.factions.length);
    });

    it('only in the faction’s own capital or towns', () => {
        expect(validateAction(base, map, actor(), { type: 'recruit', province: town }).ok).toBe(true);
        expect(validateAction(base, map, actor(), { type: 'recruit', province: plain }).reason).toBe(
            'Battalions are raised in a capital or a town.',
        );
        expect(validateAction(base, map, actor(), { type: 'recruit', province: enemyTown }).reason).toBe(
            'Battalions are raised in your own provinces.',
        );
        expect(validateAction(base, map, actor(), { type: 'recruit', province: -1 }).ok).toBe(false);
    });

    it('costs little for a small army', () => {
        const army = (n) => ({
            ...base,
            units: [],
            training: Array.from({ length: n }, () => ({ faction: player, province: town, days: 1 })),
        });
        expect([0, 4, 5, 9, 10, 15].map((n) => recruitCost(army(n), player))).toEqual([1, 1, 2, 2, 6, 7]);
    });

    it('costs more as the army grows, battalions in training included', () => {
        const size = armySize(base, player);
        expect(recruitCost(base, player)).toBe(RECRUIT.baseCost + Math.floor(size / RECRUIT.perBattalions));
        let c = base;
        for (let i = 0; i < RECRUIT.perBattalions; i++) c = applyAction(c, { type: 'recruit', province: town }, map);
        expect(armySize(c, player)).toBe(size + RECRUIT.perBattalions);
        expect(recruitCost(c, player)).toBe(recruitCost(base, player) + 1);
        // Too dear
        const cost = recruitCost(base, player);
        expect(validateAction(base, map, actor(cost - 1), { type: 'recruit', province: town })).toMatchObject({ ok: false, cost });
    });
});

describe('training and drilling', () => {
    const raised = applyAction(base, { type: 'recruit', province: town }, map);

    it('trains for a day, then arrives weak and drilling', () => {
        expect(trainingOf(raised, player, town)).toEqual([{ faction: player, province: town, days: 1 }]);
        expect(raised.units).toEqual(base.units);
        const { campaign, arrived } = endOfDay(raised, map);
        expect(campaign.training).toEqual([]);
        expect(arrived).toHaveLength(1);
        expect(arrived[0]).toMatchObject({
            faction: player,
            province: town,
            strength: RECRUIT.strength,
            motivation: RECRUIT.motivation,
            recruit: true,
        });
        expect(campaign.units.at(-1)).toEqual(arrived[0]);
    });

    it('is lost when its town fell meanwhile', () => {
        const owners = [...raised.owners];
        owners[town] = map.provinces[enemyTown].owner;
        const { campaign, arrived } = endOfDay({ ...raised, owners }, map);
        expect(arrived).toEqual([]);
        expect(campaign.training).toEqual([]);
    });

    it('drills up to full strength on the days it stays put, then is a battalion like any other', () => {
        let c = endOfDay(raised, map).campaign;
        const id = c.units.at(-1).id;
        const recruit = () => c.units.find((u) => u.id === id);
        c = endOfDay(c, map).campaign;
        expect(recruit().strength).toBe(RECRUIT.strength + RECRUIT.drillGain);
        // A day it moved: no drill
        c = endOfDay({ ...c, units: c.units.map((u) => (u.id === id ? { ...u, movesUsed: 1 } : u)) }, map).campaign;
        expect(recruit().strength).toBe(RECRUIT.strength + RECRUIT.drillGain);
        expect(recruit().movesUsed ?? 0).toBe(0);
        for (let i = 0; i < 10; i++) c = endOfDay(c, map).campaign;
        expect(recruit().strength).toBe(UNITS.maxStrength);
        expect(recruit().recruit).toBeUndefined();
        // Veterans do not drill
        const veteran = base.units.find((u) => u.faction === player);
        expect(c.units.find((u) => u.id === veteran.id).strength).toBe(veteran.strength);
    });

    it('drills inside a group too, and resupply can finish the job', () => {
        // Two recruits, stacked
        let c = endOfDay(applyAction(raised, { type: 'recruit', province: town }, map), map).campaign;
        const [other, recruit] = c.units.slice(-2);
        c = stackUnits(c, other.id, recruit.id);
        const group = c.units.find((u) => u.id === other.id);
        expect(isDrilling(group)).toBe(true);
        c = endOfDay(c, map).campaign;
        const drilled = c.units.find((u) => u.id === other.id).members.find((m) => m.id === recruit.id);
        expect(drilled.strength).toBe(RECRUIT.strength + RECRUIT.drillGain);

        const full = strengthenUnit(strengthenUnit({ ...recruit }));
        expect(full).toMatchObject({ strength: UNITS.maxStrength });
        expect(full.recruit).toBeUndefined();
    });

    it('arrives in the day’s settlement, with the report', () => {
        const now = new Date(2026, 10, 15, 10);
        const state = { tasks: [], ledger: { balance: 0, settledThrough: '2026-11-13' }, campaign: raised };
        const { state: after, settlement } = settleGame(state, { now, map });
        const mine = settlement.recruits;
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ province: town, day: '2026-11-14', recruit: true });
        // It arrived at the end of the 14th, without drilling that day
        expect(after.campaign.units.find((u) => u.id === mine[0].id).strength).toBe(RECRUIT.strength);
    });
});

describe('the enemy', () => {
    const enemy = map.factions.find((f) => !f.isPlayer);

    it('recruits when its army is thin for its land', () => {
        // Only one battalion left, and points to spend
        const own = base.units.filter((u) => u.faction !== enemy.id);
        const lone = base.units.find((u) => u.faction === enemy.id && battalionCount(u) === 1) ?? {
            ...base.units.find((u) => u.faction === enemy.id),
            members: undefined,
        };
        const c = { ...base, units: [...own, { ...lone, members: undefined }], ai: { [enemy.id]: 40 } };
        const { campaign, actions } = playFaction(c, map, enemy.id);
        expect(actions.some((a) => a.type === 'recruit')).toBe(true);
        for (const t of trainingOf(campaign, enemy.id)) {
            expect(towns.has(t.province)).toBe(true);
            expect(ownerOf(campaign, map, t.province)).toBe(enemy.id);
        }
    });

    it('does not when its army is large enough', () => {
        // A new game's armies
        const game = newCampaign(map, { placement: 'frontline' }, '2026-11-01');
        const { actions } = playFaction({ ...game, ai: { [enemy.id]: 40 } }, map, enemy.id);
        expect(actions.some((a) => a.type === 'recruit')).toBe(false);
    });
});
