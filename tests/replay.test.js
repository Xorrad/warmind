import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { newCampaign } from '../engine/setup.js';
import { settleGame } from '../engine/turn.js';
import { replaySteps } from '../engine/replay.js';

const map = generateMap({ seed: 'demo' });
/** A campaign left alone for a few days: the enemy plays them. */
function settled(days = 3) {
    const campaign = newCampaign(map, { placement: 'frontline' }, '2026-12-01');
    const state = { tasks: [], ledger: { balance: 0, settledThrough: '2026-12-01' }, campaign, projects: [], medals: [], ceasefires: [] };
    const now = new Date(`2026-12-${String(1 + days + 1).padStart(2, '0')}T09:00`);
    return settleGame(state, { now, map });
}

describe('replaying settled days', () => {
    const { state, settlement } = settled();
    const steps = replaySteps(map, settlement.replay);

    it('ends on the settled campaign', () => {
        const last = steps.at(-1).campaign;
        expect(last.units).toEqual(state.campaign.units);
        expect(last.owners).toEqual(state.campaign.owners);
        expect(last.training ?? []).toEqual(state.campaign.training ?? []);
    });

    it('goes through every battle of the report, in order, each on its own', () => {
        const battles = steps.filter((s) => s.kind === 'battle');
        expect(battles.length).toBe(settlement.reports.length);
        expect(battles.length).toBeGreaterThan(0);
        battles.forEach((s, i) => {
            expect(s.report.province).toBe(settlement.reports[i].province);
            expect(s.report.captured).toBe(settlement.reports[i].captured);
        });
    });

    it('ends each day with its step', () => {
        expect(steps.filter((s) => s.kind === 'day-end').map((s) => s.day)).toEqual(settlement.granted.map((g) => g.day));
    });
});
