import { describe, it, expect } from 'vitest';
import {
    ceasefireDays,
    ceasefireError,
    daysLeftIn,
    declareCeasefire,
    endCeasefire,
    isCeasefireDay,
    lengthOf,
    pendingCeasefire,
} from '../engine/ceasefire.js';
import { CEASEFIRE } from '../engine/config.js';
import { streakOf } from '../engine/tasks.js';
import { settleDays, estimateToday, completionGains } from '../engine/tick.js';
import { settleGame } from '../engine/turn.js';
import { validateAction } from '../engine/actions.js';
import { generateMap } from '../engine/mapgen.js';
import { deployUnits } from '../engine/units.js';

// Sunday 15 November 2026, 10:00 local time
const now = new Date(2026, 10, 15, 10, 0);
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).toISOString();

const oneOff = (id, dueAt, extra = {}) => ({
    id,
    title: id,
    severity: 3,
    recurring: false,
    dueAt,
    createdAt: at(2026, 11, 1),
    completedAt: null,
    doneOn: [],
    ...extra,
});
const daily = (doneOn) => ({
    id: 'd',
    title: 'Run',
    severity: 2,
    recurring: true,
    dueAt: null,
    createdAt: at(2026, 10, 1),
    completedAt: null,
    doneOn,
});

describe('ceasefire days', () => {
    const ceasefires = [{ from: '2026-11-20', to: '2026-11-22', shifted: [] }];

    it('counts its days, both ends included', () => {
        expect(lengthOf(ceasefires[0])).toBe(3);
        expect([...ceasefireDays(ceasefires)]).toEqual(['2026-11-20', '2026-11-21', '2026-11-22']);
        expect(isCeasefireDay(ceasefires, '2026-11-22')).toBe(true);
        expect(isCeasefireDay(ceasefires, '2026-11-23')).toBe(false);
        expect(isCeasefireDay(undefined, '2026-11-23')).toBe(false);
    });

    it('finds the one planned or on, never one over', () => {
        expect(pendingCeasefire(ceasefires, now)).toEqual({ ceasefire: ceasefires[0], active: false });
        expect(pendingCeasefire(ceasefires, new Date(2026, 10, 21))).toEqual({ ceasefire: ceasefires[0], active: true });
        expect(pendingCeasefire(ceasefires, new Date(2026, 10, 23))).toBeNull();
    });

    it('spends a yearly allowance', () => {
        expect(daysLeftIn(ceasefires, 2026)).toBe(CEASEFIRE.daysPerYear - 3);
        expect(daysLeftIn(ceasefires, 2027)).toBe(CEASEFIRE.daysPerYear);
    });
});

describe('declaring a ceasefire', () => {
    it('starts today or later, within its notice, and lasts a limited time', () => {
        expect(ceasefireError([], { from: '2026-11-15', to: '2026-11-21' }, now)).toBeNull();
        expect(ceasefireError([], { from: '', to: '2026-11-21' }, now)).toMatch(/first and last day/);
        expect(ceasefireError([], { from: '2026-11-14', to: '2026-11-21' }, now)).toMatch(/past/);
        expect(ceasefireError([], { from: '2026-11-21', to: '2026-11-20' }, now)).toMatch(/before the first/);
        expect(ceasefireError([], { from: '2027-03-01', to: '2027-03-02' }, now)).toMatch(/within 90 days/);
        expect(ceasefireError([], { from: '2026-11-16', to: '2026-12-07' }, now)).toMatch(/at most 21 days/);
    });

    it('is one at a time', () => {
        const planned = [{ from: '2026-11-20', to: '2026-11-22', shifted: [] }];
        expect(ceasefireError(planned, { from: '2026-11-25', to: '2026-11-26' }, now)).toMatch(/already planned/);
    });

    it('keeps to the days left in the year', () => {
        const spent = [
            { from: '2026-01-01', to: '2026-01-21', shifted: [] },
            { from: '2026-06-01', to: '2026-06-06', shifted: [] },
        ];
        // 27 of 30 used: 3 left
        expect(ceasefireError(spent, { from: '2026-11-20', to: '2026-11-22' }, now)).toBeNull();
        expect(ceasefireError(spent, { from: '2026-11-20', to: '2026-11-23' }, now)).toBe('Only 3 ceasefire days are left in 2026.');
    });

    it('pushes back the deadlines in or after it, by its length', () => {
        const tasks = [
            oneOff('before', at(2026, 11, 19)),
            oneOff('during', at(2026, 11, 21, 18)),
            oneOff('after', at(2026, 12, 1)),
            oneOff('done', at(2026, 11, 21), { completedAt: at(2026, 11, 14) }),
            daily([]),
        ];
        const result = declareCeasefire({ tasks, ceasefires: [] }, { from: '2026-11-20', to: '2026-11-22' }, now);
        const due = Object.fromEntries(result.tasks.map((x) => [x.id, x.dueAt]));
        expect(due.before).toBe(at(2026, 11, 19));
        expect(due.during).toBe(at(2026, 11, 24, 18));
        expect(due.after).toBe(at(2026, 12, 4));
        expect(due.done).toBe(at(2026, 11, 21));
        expect(result.ceasefires).toEqual([{ from: '2026-11-20', to: '2026-11-22', shifted: ['during', 'after'] }]);
    });

    it('brings them forward again when cancelled, or by the days not used when ended early', () => {
        const tasks = [oneOff('a', at(2026, 11, 25)), oneOff('b', at(2026, 11, 26))];
        const declared = declareCeasefire({ tasks, ceasefires: [] }, { from: '2026-11-20', to: '2026-11-24' }, now);
        expect(declared.tasks.map((x) => x.dueAt)).toEqual([at(2026, 11, 30), at(2026, 12, 1)]);

        // Cancelled before it starts: as if never declared
        const cancelled = endCeasefire(declared, now);
        expect(cancelled.ceasefires).toEqual([]);
        expect(cancelled.tasks.map((x) => x.dueAt)).toEqual([at(2026, 11, 25), at(2026, 11, 26)]);

        // Ended on its third day: it lasted two (and b was done meanwhile)
        const third = new Date(2026, 10, 22, 9);
        const withDone = { ...declared, tasks: [declared.tasks[0], { ...declared.tasks[1], completedAt: at(2026, 11, 21) }] };
        const ended = endCeasefire(withDone, third);
        expect(ended.ceasefires).toEqual([{ from: '2026-11-20', to: '2026-11-21', shifted: ['a', 'b'] }]);
        expect(ended.tasks.map((x) => x.dueAt)).toEqual([at(2026, 11, 27), at(2026, 12, 1)]);
    });

    it('ended on its first day, is gone', () => {
        const declared = declareCeasefire({ tasks: [], ceasefires: [] }, { from: '2026-11-15', to: '2026-11-17' }, now);
        expect(endCeasefire(declared, now).ceasefires).toEqual([]);
        // Nothing to end
        expect(endCeasefire({ tasks: [], ceasefires: [] }, now)).toEqual({ tasks: [], ceasefires: [] });
    });
});

describe('during a ceasefire', () => {
    const ceasefires = [{ from: '2026-11-12', to: '2026-11-15', shifted: [] }];
    const paused = ceasefireDays(ceasefires);

    it('streaks hold over its days, done or not', () => {
        const task = daily(['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-13']);
        expect(streakOf(task, now)).toBe(0);
        expect(streakOf(task, now, paused)).toBe(4);
        // A day missed before it still breaks the streak
        expect(streakOf(daily(['2026-11-09', '2026-11-11']), now, paused)).toBe(1);
    });

    it('its days grant no points, and cost none', () => {
        const late = [oneOff('late', at(2026, 11, 10))];
        const { ledger, granted } = settleDays({ balance: 4, settledThrough: '2026-11-10' }, late, {
            provincesOwned: 10,
            now,
            ceasefires,
        });
        expect(granted.slice(1)).toEqual([
            { day: '2026-11-12', points: 0, ceasefire: true },
            { day: '2026-11-13', points: 0, ceasefire: true },
            { day: '2026-11-14', points: 0, ceasefire: true },
        ]);
        // (the 11th, without a ceasefire, was lost to the overdue task)
        expect(granted[0]).toEqual({ day: '2026-11-11', points: 0 });
        expect(ledger).toEqual({ balance: 4, settledThrough: '2026-11-14' });
    });

    it('today is worth nothing, whatever is done', () => {
        const tasks = [oneOff('late', at(2026, 11, 10)), daily([])];
        const estimate = estimateToday(tasks, { provincesOwned: 10, now, ceasefires });
        expect(estimate).toMatchObject({ total: 0, overdue: [], penalties: [], bonus: 0, ceasefire: true });
        expect(completionGains(tasks, { provincesOwned: 10, now, ceasefires }).size).toBe(0);
    });

    it('the enemy rests, and the player cannot attack', () => {
        const map = generateMap({ seed: 'turn' });
        const campaign = deployUnits(map);
        const state = { tasks: [], ledger: { balance: 0, settledThrough: '2026-11-11' }, campaign };
        const resting = settleGame({ ...state, ceasefires }, { now, map });
        expect(resting.settlement.reports).toEqual([]);
        expect(resting.state.campaign.battles ?? 0).toBe(campaign.battles ?? 0);
        expect(resting.state.campaign.ai ?? {}).toEqual(campaign.ai ?? {});

        const player = map.factions.find((f) => f.isPlayer).id;
        const unit = campaign.units.find((u) => u.faction === player);
        const attack = { type: 'attack', unitIds: [unit.id], to: map.provinces[unit.province].neighbours[0] };
        expect(validateAction(campaign, map, { faction: player, balance: 999, ceasefire: true }, attack)).toEqual({
            ok: false,
            reason: 'No attacks during the ceasefire.',
        });
    });
});
