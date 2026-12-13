import { describe, it, expect } from 'vitest';
import {
    TUTORIAL_STEPS,
    normalizeTutorial,
    currentStep,
    stepIndex,
    startTutorial,
    endTutorial,
    nextStep,
    previousStep,
    tourOrder,
    tourSpent,
    spendOnTour,
    spendable,
    newTutorial,
    listsGained,
} from '../engine/tutorial.js';

const at = (step, spent = 0) => ({ status: 'active', step, spent });

describe('the tour’s steps', () => {
    it('have unique ids, from the welcome to the farewell', () => {
        const ids = TUTORIAL_STEPS.map((s) => s.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids[0]).toBe('welcome');
        expect(ids.at(-1)).toBe('finish');
    });

    it('wait for each of the player’s first deeds, in order', () => {
        const waits = TUTORIAL_STEPS.map((s) => s.waits).filter(Boolean);
        expect(waits).toEqual(['task', 'daily', 'project', 'select', 'move', 'attack']);
    });

    it('cover the tasks before the map, and the days after the orders', () => {
        const i = (id) => stepIndex(id);
        expect(i('task')).toBeLessThan(i('map'));
        expect(i('select')).toBeLessThan(i('move'));
        expect(i('move')).toBeLessThan(i('attack'));
        expect(i('attack')).toBeLessThan(i('day'));
    });
});

describe('the tour’s saved state', () => {
    it('starts for a new player, and is offered to one from before the tour', () => {
        expect(normalizeTutorial(undefined, { existing: false })).toEqual({ status: 'new', step: null });
        expect(normalizeTutorial(undefined, { existing: true })).toEqual({ status: 'offer', step: null });
        expect(normalizeTutorial(null, { existing: true })).toEqual({ status: 'offer', step: null });
    });

    it('keeps a known state, and mends a broken one', () => {
        expect(normalizeTutorial({ status: 'done', step: 'move' }, { existing: true })).toEqual({ status: 'done', step: null });
        expect(normalizeTutorial(at('move'), { existing: true })).toEqual(at('move'));
        expect(normalizeTutorial(at('move', 3), { existing: true })).toEqual(at('move', 3));
        expect(normalizeTutorial({ status: 'active', step: 'move', spent: -2 }, { existing: true })).toEqual(at('move'));
        // A step that no longer exists: from the start
        expect(normalizeTutorial(at('gone'), { existing: true })).toEqual(at('welcome'));
        expect(normalizeTutorial({ status: 'maybe' }, { existing: false })).toEqual({ status: 'new', step: null });
        expect(normalizeTutorial('done', { existing: true })).toEqual({ status: 'offer', step: null });
    });

    it('has a current step only while under way', () => {
        expect(currentStep(at('daily'))).toEqual({ id: 'daily', waits: 'daily' });
        expect(currentStep({ status: 'done', step: null })).toBeNull();
        expect(currentStep({ status: 'offer', step: null })).toBeNull();
        expect(currentStep(undefined)).toBeNull();
    });
});

describe('going through the tour', () => {
    it('goes forward and back one step at a time', () => {
        expect(newTutorial()).toEqual({ status: 'new', step: null });
        expect(startTutorial()).toEqual(at('welcome'));
        expect(nextStep(at('welcome'))).toEqual(at('points'));
        expect(previousStep(at('points'))).toEqual(at('welcome'));
        expect(previousStep(at('welcome'))).toEqual(at('welcome'));
    });

    it('keeps the points of the tour’s orders from step to step', () => {
        expect(nextStep(at('move', 1))).toEqual(at('attack', 1));
        expect(previousStep(at('attack', 4))).toEqual(at('move', 4));
    });

    it('ends after the last step, and can be ended any time', () => {
        expect(nextStep(at('finish'))).toEqual({ status: 'done', step: null });
        expect(endTutorial()).toEqual({ status: 'done', step: null });
    });

    it('stays as it is when not under way', () => {
        const done = { status: 'done', step: null };
        expect(nextStep(done)).toBe(done);
        expect(previousStep(done)).toBe(done);
    });

    it('walks every step from the first to the end', () => {
        let state = startTutorial();
        const seen = [];
        while (state.status === 'active') {
            seen.push(state.step);
            state = nextStep(state);
        }
        expect(seen).toEqual(TUTORIAL_STEPS.map((s) => s.id));
    });
});

describe('the tour’s orders', () => {
    it('are the move, then the attack, while their steps are on', () => {
        expect(tourOrder(at('move'))).toBe('move');
        expect(tourOrder(at('attack'))).toBe('attack');
    });

    it('are nothing at any other step, or out of the tour', () => {
        for (const s of TUTORIAL_STEPS.filter((x) => x.waits !== 'move' && x.waits !== 'attack')) expect(tourOrder(at(s.id))).toBeNull();
        expect(tourOrder({ status: 'done', step: null })).toBeNull();
        expect(tourOrder({ status: 'offer', step: null })).toBeNull();
    });

    it('cost their points while the tour is on', () => {
        const spent = spendOnTour(spendOnTour(at('move'), 1), 3);
        expect(tourSpent(spent)).toBe(4);
        expect(spendable(20, spent)).toBe(16);
    });

    it('are lent the points a player lacks (never below 0)', () => {
        expect(spendable(2, at('attack', 4))).toBe(0);
    });

    it('give their points back when the tour ends', () => {
        const done = endTutorial();
        expect(tourSpent(done)).toBe(0);
        expect(spendable(20, done)).toBe(20);
        expect(spendOnTour(done, 3)).toBe(done);
    });
});

describe('what the player added', () => {
    const before = { tasks: [{ id: 'old', recurring: false, projectId: null }], projects: [{ id: 'p0' }] };
    const plus = (extra) => ({
        tasks: [...before.tasks, ...(extra.tasks ?? [])],
        projects: [...before.projects, ...(extra.projects ?? [])],
    });

    it('counts a new one-off task, not a daily one nor a project’s', () => {
        expect(listsGained('task', before, plus({ tasks: [{ id: 'n', recurring: false, projectId: null }] }))).toBe(true);
        expect(listsGained('task', before, plus({ tasks: [{ id: 'n', recurring: true }] }))).toBe(false);
        expect(listsGained('task', before, plus({ tasks: [{ id: 'n', recurring: false, projectId: 'p0' }] }))).toBe(false);
    });

    it('counts a new daily task', () => {
        expect(listsGained('daily', before, plus({ tasks: [{ id: 'n', recurring: true }] }))).toBe(true);
        expect(listsGained('daily', before, plus({ tasks: [{ id: 'n', recurring: false }] }))).toBe(false);
    });

    it('counts a new project', () => {
        expect(listsGained('project', before, plus({ projects: [{ id: 'p1' }] }))).toBe(true);
        expect(listsGained('project', before, before)).toBe(false);
    });

    it('does not count what was there before, edited or not', () => {
        const edited = { ...before, tasks: [{ id: 'old', recurring: false, projectId: null, title: 'changed' }] };
        expect(listsGained('task', before, edited)).toBe(false);
        expect(listsGained('select', before, plus({ tasks: [{ id: 'n' }] }))).toBe(false);
    });
});
