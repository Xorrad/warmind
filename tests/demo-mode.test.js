import { describe, it, expect } from 'vitest';
import { resolveSession, isDemoOn, setDemo, resetDemo, demoKey, demoPrefix, DEMO_SESSION } from '../client/js/demo-mode.js';
import { generateDemoData, DEMO_CAMPAIGN } from '../engine/demo.js';
import { generateMap } from '../engine/mapgen.js';
import { newMapOptions, newCampaign } from '../engine/setup.js';
import { attackTargets, validateAction } from '../engine/actions.js';
import { isCeasefireDay, pendingCeasefire, declareCeasefire } from '../engine/ceasefire.js';
import { settleGame } from '../engine/turn.js';
import { dayKey } from '../engine/tasks.js';

/** A localStorage stand-in. */
function memoryStorage(entries = {}) {
    const data = new Map(Object.entries(entries));
    return {
        get length() {
            return data.size;
        },
        key: (i) => [...data.keys()][i] ?? null,
        getItem: (k) => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => data.set(k, String(v)),
        removeItem: (k) => data.delete(k),
        keys: () => [...data.keys()],
    };
}

describe('resolveSession', () => {
    it('uses the real data when there is no test session and no demo', () => {
        expect(resolveSession({ param: null, allowed: true, demoOn: false })).toBeNull();
        expect(resolveSession({ param: null, allowed: false, demoOn: false })).toBeNull();
    });

    it('uses the demo when it is on, even where the server disables test sessions', () => {
        expect(resolveSession({ param: null, allowed: false, demoOn: true })).toBe(DEMO_SESSION);
        expect(resolveSession({ param: 'war', allowed: false, demoOn: true })).toBe(DEMO_SESSION);
        expect(resolveSession({ param: 'war', allowed: false, demoOn: false })).toBeNull();
    });

    it('lets a test session named in the URL win where it is allowed (cleaned of odd characters)', () => {
        expect(resolveSession({ param: 'war', allowed: true, demoOn: true })).toBe('war');
        expect(resolveSession({ param: 'a b/c', allowed: true, demoOn: false })).toBe('abc');
        expect(resolveSession({ param: '//', allowed: true, demoOn: true })).toBe(DEMO_SESSION);
    });
});

describe('demo mode storage', () => {
    it('is turned on and off per user', () => {
        const storage = memoryStorage();
        expect(isDemoOn(storage, 1)).toBe(false);
        setDemo(storage, 1, true);
        expect(isDemoOn(storage, 1)).toBe(true);
        expect(isDemoOn(storage, 2)).toBe(false);
        setDemo(storage, 1, false);
        expect(isDemoOn(storage, 1)).toBe(false);
        expect(storage.getItem(demoKey(1))).toBeNull();
    });

    it('is off where storage is blocked', () => {
        expect(isDemoOn(null, 1)).toBe(false);
        const blocked = {
            getItem: () => {
                throw new Error('blocked');
            },
        };
        expect(isDemoOn(blocked, 1)).toBe(false);
    });

    it("forgets the user's demo data only, never the real game or the other test sessions", () => {
        const real = {
            'warmind.u1.prefs': '{}',
            'warmind.u1.tasks.v1': '[1]',
            'warmind.u1.session.demo.tasks.v1': '[2]',
            'warmind.u2.session.demo-mode.tasks.v1': '[3]',
        };
        const storage = memoryStorage({
            ...real,
            [demoKey(1)]: '1',
            [`${demoPrefix(1)}tasks.v1`]: '[4]',
            [`${demoPrefix(1)}campaign.v1`]: '{}',
            [`${demoPrefix(1)}clock.v1`]: '86400000',
        });
        expect(resetDemo(storage, 1)).toBe(3);
        expect(storage.keys().sort()).toEqual([...Object.keys(real), demoKey(1)].sort());
    });
});

describe('the demo game', () => {
    const now = new Date(2026, 11, 10, 15, 0);
    const data = generateDemoData({ now });
    const map = generateMap(newMapOptions(DEMO_CAMPAIGN.seed, DEMO_CAMPAIGN.setup));
    const campaign = newCampaign(map, DEMO_CAMPAIGN.setup, dayKey(now));
    const player = map.factions.find((f) => f.isPlayer).id;
    const state = { ...data, campaign };

    it('has one-off tasks, daily tasks, a project and medals', () => {
        expect(data.tasks.some((t) => !t.recurring && !t.projectId && !t.completedAt)).toBe(true);
        expect(data.tasks.some((t) => t.recurring && t.doneOn.length > 1)).toBe(true);
        expect(data.projects).toHaveLength(1);
        expect(data.medals.length).toBeGreaterThan(0);
    });

    it('starts out of a ceasefire, with one still possible to declare', () => {
        expect(data.ceasefires).toEqual([]);
        expect(isCeasefireDay(data.ceasefires, dayKey(now))).toBe(false);
        const declared = declareCeasefire(state, { from: dayKey(now), to: dayKey(now) }, now);
        expect(pendingCeasefire(declared.ceasefires, now)?.active).toBe(true);
    });

    it('starts with fronts where the player can attack', () => {
        const fronts = campaign.units.filter((u) => u.faction === player && attackTargets(campaign, map, u.id).length > 0);
        expect(fronts.length).toBeGreaterThan(0);
        const unit = fronts[0];
        const check = validateAction(
            campaign,
            map,
            { faction: player, balance: 1000, ceasefire: false },
            { type: 'attack', unitIds: [unit.id], to: attackTargets(campaign, map, unit.id)[0] },
        );
        expect(check.ok).toBe(true);
    });

    it('opens on a new day, and Skip day settles it: points credited and a report', () => {
        const today = { ...generateDemoData({ now, unsettledDays: 0, overdue: false }), campaign };
        expect(settleGame(today, { now, map }).settlement).toBeNull();
        const tomorrow = new Date(now.getTime() + 86400000);
        const { state: next, settlement } = settleGame(today, { now: tomorrow, map });
        expect(next.ledger.settledThrough).toBe(dayKey(now));
        expect(settlement.granted).toHaveLength(1);
        expect(settlement.granted[0].points).toBeGreaterThan(0);
        expect(next.ledger.balance).toBe(today.ledger.balance + settlement.granted[0].points);
    });

    it('has nothing overdue in demo mode, so the days it skips grant points', () => {
        const { tasks } = generateDemoData({ now, overdue: false });
        const open = tasks.filter((t) => !t.recurring && !t.completedAt);
        expect(open.length).toBeGreaterThan(0);
        const soonest = Math.min(...open.filter((t) => !t.projectId).map((t) => Date.parse(t.dueAt)));
        expect(soonest).toBeGreaterThan(now.getTime() + 86400000);
    });
});
