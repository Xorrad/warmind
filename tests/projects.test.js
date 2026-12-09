import { describe, it, expect } from 'vitest';
import {
    validateProject,
    createProject,
    renameProject,
    moveError,
    moveTask,
    deleteProject,
    progressOf,
    isLocked,
    settleProjects,
    partitionProjects,
    projectPoints,
    projectsCompleting,
} from '../engine/projects.js';
import { computeDailyPoints } from '../engine/points.js';
import { completionGains } from '../engine/tick.js';
import { createTask, updateTask, toggleDone, partitionTasks } from '../engine/tasks.js';
import { settleGame } from '../engine/turn.js';
import { generateMap } from '../engine/mapgen.js';
import { deployUnits } from '../engine/units.js';
import { PROJECTS } from '../engine/config.js';
import { designMedal } from '../engine/medals.js';

const at = (d, h = 10) => new Date(2026, 10, d, h, 0);
const task = (id, due, extra = {}) => ({
    ...createTask({ title: id, severity: 2, recurring: false, dueAt: at(due, 20).toISOString() }, { id, now: at(1) }),
    ...extra,
});
const daily = (id) => createTask({ title: id, severity: 2, recurring: true }, { id, now: at(1) });
const project = (id, extra = {}) => ({ ...createProject({ title: id }, { id, now: at(1) }), ...extra });

describe('project fields', () => {
    it('needs a title, not too long', () => {
        expect(validateProject({ title: '  ' })).toHaveProperty('title');
        expect(validateProject({ title: 'x'.repeat(PROJECTS.titleMaxLength + 1) })).toHaveProperty('title');
        expect(validateProject({ title: 'Thesis' })).toEqual({});
        expect(() => createProject({ title: '' }, { id: 'p', now: at(1) })).toThrow();
    });

    it('starts open with its medal, and keeps its id when renamed', () => {
        const p = createProject({ title: ' Thesis ' }, { id: 'p', now: at(1) });
        expect(p).toEqual({ id: 'p', title: 'Thesis', createdAt: at(1).toISOString(), completedAt: null, medal: designMedal('p') });
        expect(renameProject(p, { title: 'Report' })).toEqual({ ...p, title: 'Report' });
        // Its own medal, given; another one while open, never once completed
        const chosen = designMedal('chosen');
        expect(createProject({ title: 'T', medal: chosen }, { id: 'q', now: at(1) }).medal).toBe(chosen);
        expect(renameProject(p, { title: 'T', medal: chosen }).medal).toBe(chosen);
        expect(renameProject({ ...p, completedAt: at(2).toISOString() }, { title: 'T', medal: chosen }).medal).toBe(p.medal);
    });
});

describe('tasks in and out of projects', () => {
    const projects = [project('a'), project('done', { completedAt: at(3).toISOString() })];

    it('a new or edited task can be given a project; a daily task never has one', () => {
        expect(task('t', 5, {}).projectId).toBeNull();
        const t = createTask(
            { title: 't', severity: 2, recurring: false, dueAt: at(5).toISOString(), projectId: 'a' },
            { id: 't', now: at(1) },
        );
        expect(t.projectId).toBe('a');
        // Editing without saying keeps it; turning it daily takes it out
        expect(updateTask(t, { title: 'u', severity: 2, recurring: false, dueAt: t.dueAt }).projectId).toBe('a');
        expect(updateTask(t, { title: 'u', severity: 2, recurring: true }).projectId).toBeNull();
        expect(createTask({ title: 'd', severity: 1, recurring: true, projectId: 'a' }, { id: 'd', now: at(1) }).projectId).toBeNull();
    });

    it('only one-off tasks still to do join; any leaves an open project', () => {
        expect(moveError(task('t', 5), 'a', projects)).toBeNull();
        expect(moveError(daily('d'), 'a', projects)).toMatch(/Daily/);
        expect(moveError(task('t', 5, { completedAt: at(2).toISOString() }), 'a', projects)).toMatch(/still to do/);
        expect(moveError(task('t', 5), 'gone', projects)).toMatch(/no longer exists/);
        expect(moveError(task('t', 5), 'done', projects)).toMatch(/already completed/);
        expect(moveError(task('t', 5, { projectId: 'a', completedAt: at(2).toISOString() }), null, projects)).toBeNull();
        // A completed project keeps its tasks
        expect(moveError(task('t', 5, { projectId: 'done' }), null, projects)).toMatch(/completed project/);
        // Staying where it is is always fine
        expect(moveError(task('t', 5, { projectId: 'done' }), 'done', projects)).toBeNull();
    });

    it('moves a task, or refuses', () => {
        const tasks = [task('t', 5), daily('d')];
        expect(moveTask(tasks, 't', 'a', projects)[0].projectId).toBe('a');
        expect(moveTask(tasks, 't', 'a', projects)[1]).toBe(tasks[1]);
        expect(() => moveTask(tasks, 'd', 'a', projects)).toThrow(/Daily/);
    });

    it('shows a project’s tasks with it, not in the todo or completed lists', () => {
        const tasks = [
            task('loose', 5),
            task('in', 5, { projectId: 'a' }),
            task('old', 2, { projectId: 'a', completedAt: at(2).toISOString() }),
        ];
        const { todo, completed } = partitionTasks(tasks, at(4));
        expect(todo.map((t) => t.id)).toEqual(['loose']);
        expect(completed).toEqual([]);
    });

    it('deleting a project sends its tasks back to the lists', () => {
        const tasks = [task('t', 5, { projectId: 'a' }), task('u', 5)];
        const after = deleteProject({ projects, tasks }, 'a');
        expect(after.projects.map((p) => p.id)).toEqual(['done']);
        expect(after.tasks.map((t) => t.projectId)).toEqual([null, null]);
    });
});

describe('project progress and completion', () => {
    const p = project('p');
    const tasks = [task('t1', 5, { projectId: 'p' }), task('t2', 8, { projectId: 'p' }), task('other', 4)];

    it('counts done, overdue and the next due date', () => {
        expect(progressOf(p, tasks, at(3))).toEqual({ total: 2, done: 0, overdue: 0, nextDue: tasks[0].dueAt, completesOn: null });
        const one = tasks.map((t) => (t.id === 't1' ? toggleDone(t, at(4)) : t));
        expect(progressOf(p, one, at(6))).toMatchObject({ done: 1, overdue: 0, nextDue: tasks[1].dueAt });
        expect(progressOf(p, tasks, at(6)).overdue).toBe(1);
    });

    it('completes the day after its last task is done, with a medal', () => {
        let all = tasks.map((t) => (t.id === 't1' ? toggleDone(t, at(4)) : t));
        all = all.map((t) => (t.id === 't2' ? toggleDone(t, at(6, 15)) : t));
        expect(progressOf(p, all, at(6, 16)).completesOn).toBe('2026-11-07');
        // Not yet on the same day (a misclick can still be undone)
        const sameDay = settleProjects({ projects: [p], tasks: all, medals: [] }, at(6, 23));
        expect(sameDay.awarded).toEqual([]);
        expect(sameDay.projects[0]).toBe(p);
        // The next day: completed, dated that morning, a bronze medal (2 tasks)
        const next = settleProjects({ projects: [p], tasks: all, medals: [] }, at(7, 8));
        expect(next.projects[0].completedAt).toBe(new Date(2026, 10, 7).toISOString());
        expect(next.awarded).toEqual([
            {
                id: 'medal-p',
                projectId: 'p',
                title: 'p',
                design: p.medal,
                tasks: 2,
                taskTitles: ['t1', 't2'],
                points: 2 * 2 * PROJECTS.pointsPerSeverity,
                awardedOn: '2026-11-07',
            },
        ]);
        expect(next.medals).toEqual(next.awarded);
        // Once only
        expect(settleProjects({ ...next, tasks: all }, at(9)).awarded).toEqual([]);
    });

    it('never completes an empty project', () => {
        expect(settleProjects({ projects: [p], tasks: [], medals: [] }, at(20)).awarded).toEqual([]);
    });

    it('a task checked today may be unchecked or moved; from the next day it stays', () => {
        const done = task('t', 5, { projectId: 'p', completedAt: at(4, 15).toISOString() });
        expect(isLocked(done, at(4, 22))).toBe(false);
        expect(isLocked(done, at(5, 8))).toBe(true);
        expect(isLocked({ ...done, projectId: null }, at(5, 8))).toBe(false);
        expect(isLocked({ ...done, completedAt: null }, at(5, 8))).toBe(false);
        const projects = [p];
        expect(moveError(done, null, projects, at(4, 22))).toBeNull();
        expect(moveError(done, null, projects, at(5, 8))).toMatch(/earlier day/);
    });

    it('lists open projects by next due date, then completed ones, latest first', () => {
        const list = [
            project('empty'),
            project('later'),
            project('soon'),
            project('old', { completedAt: at(2).toISOString() }),
            project('new', { completedAt: at(3).toISOString() }),
        ];
        const own = [task('a', 9, { projectId: 'later' }), task('b', 4, { projectId: 'soon' })];
        const { open, completed } = partitionProjects(list, own, at(2));
        expect(open.map((x) => x.id)).toEqual(['soon', 'later', 'empty']);
        expect(completed.map((x) => x.id)).toEqual(['new', 'old']);
    });
});

describe('projects in the daily settlement', () => {
    const map = generateMap({ seed: 'turn' });
    const campaign = deployUnits(map);

    it('completes projects with the day and reports their medals', () => {
        const done = task('t', 5, { projectId: 'p', completedAt: at(4, 12).toISOString() });
        const state = {
            tasks: [done],
            ledger: { balance: 0, settledThrough: '2026-11-03' },
            campaign,
            projects: [project('p')],
            medals: [],
        };
        const { state: after, settlement, medals } = settleGame(state, { now: at(5), map });
        expect(medals.map((m) => m.design)).toEqual([state.projects[0].medal]);
        expect(settlement.medals).toEqual(medals);
        expect(after.medals).toEqual(medals);
        expect(after.projects[0].completedAt).not.toBeNull();
        // Nothing lost from the state
        expect(after.tasks).toBe(state.tasks);
        // Its points, on top of the days': 5 per severity point of its task
        const days = settlement.granted.reduce((sum, g) => sum + g.points, 0);
        expect(medals[0].points).toBe(5 * done.severity);
        expect(after.ledger.balance).toBe(days + medals[0].points);
    });

    it('pays a project completed on a day already settled (no day to grant)', () => {
        const done = task('t', 5, { projectId: 'p', severity: 4, completedAt: at(4, 12).toISOString() });
        const state = {
            tasks: [done],
            ledger: { balance: 10, settledThrough: '2026-11-04' },
            campaign,
            projects: [project('p')],
            medals: [],
        };
        const { state: after, settlement, medals } = settleGame(state, { now: at(5), map });
        expect(settlement).toBeNull();
        expect(medals[0].points).toBe(20);
        expect(after.ledger.balance).toBe(30);
        // Once only
        expect(settleGame(after, { now: at(5, 20), map }).state.ledger.balance).toBe(30);
    });
});

describe('project tasks and the daily points', () => {
    const now = at(5, 12);
    const loose = task('loose', 6);
    const inProject = task('in', 3, { projectId: 'p', severity: 5 });

    it('count for nothing: no penalty, overdue or not, and no completion bonus', () => {
        const without = computeDailyPoints([loose], { provincesOwned: 3, now });
        expect(computeDailyPoints([loose, inProject], { provincesOwned: 3, now })).toEqual(without);
        const doneToday = { ...inProject, completedAt: at(5, 9).toISOString() };
        expect(computeDailyPoints([loose, doneToday], { provincesOwned: 3, now })).toEqual(without);
    });

    it('have no gain to show', () => {
        const gains = completionGains([loose, inProject], { provincesOwned: 3, now });
        expect(gains.has('loose')).toBe(true);
        expect(gains.has('in')).toBe(false);
    });

    it('pay with their project tonight once all are done (for the estimate)', () => {
        const p = project('p');
        const open = [task('a', 6, { projectId: 'p', severity: 3 }), task('b', 6, { projectId: 'p', severity: 1 })];
        expect(projectsCompleting([p], open, now)).toEqual([]);
        const done = open.map((t) => ({ ...t, completedAt: at(5, 9).toISOString() }));
        expect(projectsCompleting([p], done, now)).toEqual([{ id: 'p', title: 'p', points: 20 }]);
        // Not once completed
        expect(projectsCompleting([{ ...p, completedAt: at(6).toISOString() }], done, now)).toEqual([]);
    });

    it('make the project worth 5 points per severity point', () => {
        expect(projectPoints([task('a', 5, { severity: 1 }), task('b', 5, { severity: 5 })])).toBe(30);
        expect(projectPoints([])).toBe(0);
    });
});
