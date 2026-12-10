/**
 * @file Projects: groups of one-off (timed) tasks.
 *
 * A task joins a project through its projectId. Only one-off tasks still
 * to do may join; any task may leave an open project. Once every task of a
 * project is done, the project completes when that day ends (the day
 * after, it is settled with the other news of the day) and awards its
 * medal, designed when the project was made (medals.js). Until then, a task
 * checked by mistake can be unchecked the same day; a task done on an
 * earlier day is locked in its project. A completed project is closed: it
 * lives on as its medal.
 *
 * Pure functions, like tasks.js: the time is always passed in.
 */

import { PROJECTS } from './config.js';
import { dayKey, shiftDay, isCompleted } from './tasks.js';
import { designMedal } from './medals.js';

/**
 * @typedef {object} Project
 * @property {string} id
 * @property {string} title
 * @property {string} createdAt ISO date-time.
 * @property {string|null} completedAt ISO date-time: the start of the day
 *   after its last task was done; null while open.
 * @property {import('./medals.js').MedalDesign} medal The medal it will award.
 *
 * @typedef {object} Medal A medal won.
 * @property {string} id
 * @property {string} projectId
 * @property {string} title The project's title, when it was awarded.
 * @property {import('./medals.js').MedalDesign} design
 * @property {number} tasks How many tasks the project held.
 * @property {string[]} taskTitles Their titles, in order of completion.
 * @property {number} points Action points it brought (see projectPoints).
 * @property {string} awardedOn YYYY-MM-DD.
 *
 * @typedef {object} Progress
 * @property {number} total Tasks in the project.
 * @property {number} done Of which completed.
 * @property {number} overdue Of which past their due date and not done.
 * @property {string|null} nextDue Earliest due date of the tasks still to do.
 * @property {string|null} completesOn When every task is done but the
 *   project is still open: the day it completes (YYYY-MM-DD).
 */

/** Start of a local day, as an ISO date-time. */
function startOfDay(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toISOString();
}

/**
 * Check project fields: each invalid field mapped to a message.
 * @param {{ title?: string }} fields
 * @returns {Record<string, string>}
 */
export function validateProject(fields) {
    const title = typeof fields.title === 'string' ? fields.title.trim() : '';
    if (!title) return { title: 'Give the project a title.' };
    if (title.length > PROJECTS.titleMaxLength) return { title: `Keep the title under ${PROJECTS.titleMaxLength} characters.` };
    return {};
}

function check(fields) {
    const errors = validateProject(fields);
    if (Object.keys(errors).length) throw new Error(Object.values(errors).join(' '));
}

/**
 * @param {{ title: string, medal?: import('./medals.js').MedalDesign }} fields
 *   medal: its design (one of the project's id when not given).
 * @param {{ id: string, now: Date }} context
 * @returns {Project}
 */
export function createProject(fields, { id, now }) {
    check(fields);
    return { id, title: fields.title.trim(), createdAt: now.toISOString(), completedAt: null, medal: fields.medal ?? designMedal(id) };
}

/**
 * Rename a project, or give it another medal (while open).
 * @param {Project} project
 * @param {{ title: string, medal?: import('./medals.js').MedalDesign }} fields
 * @returns {Project}
 */
export function renameProject(project, fields) {
    check(fields);
    const medal = fields.medal && isOpen(project) ? fields.medal : project.medal;
    return { ...project, title: fields.title.trim(), medal };
}

/** Whether the project is still open (not completed). */
export const isOpen = (project) => project.completedAt === null;

/**
 * The tasks of a project.
 * @param {string} projectId
 * @param {import('./tasks.js').Task[]} tasks
 */
export function tasksOf(projectId, tasks) {
    return tasks.filter((t) => t.projectId === projectId);
}

/**
 * Whether a task may join a project: a one-off task still to do.
 * @param {import('./tasks.js').Task} task
 */
export function canJoin(task) {
    return !task.recurring && task.completedAt === null;
}

/**
 * Whether a task of a project is locked: done on an earlier day than
 * `now` (a task checked today can still be unchecked, or moved).
 * @param {import('./tasks.js').Task} task
 * @param {Date} now
 */
export function isLocked(task, now) {
    return Boolean(task.projectId) && task.completedAt !== null && dayKey(new Date(task.completedAt)) < dayKey(now);
}

/**
 * Why a task cannot be moved to a project (or out of its project, with
 * `projectId` null); null when it can.
 * @param {import('./tasks.js').Task} task
 * @param {string|null} projectId
 * @param {Project[]} projects
 * @param {Date} [now] To lock tasks done on an earlier day in their project.
 * @returns {string|null}
 */
export function moveError(task, projectId, projects, now) {
    const from = task.projectId ? projects.find((p) => p.id === task.projectId) : null;
    if ((task.projectId ?? null) === projectId) return null;
    if (from && !isOpen(from)) return 'This task belongs to a completed project.';
    if (from && now && isLocked(task, now)) return 'Done on an earlier day: it stays with its project.';
    if (projectId === null) return null;
    const to = projects.find((p) => p.id === projectId);
    if (!to) return 'That project no longer exists.';
    if (!isOpen(to)) return 'That project is already completed.';
    if (task.recurring) return 'Daily tasks cannot join a project.';
    if (!canJoin(task)) return 'Only tasks still to do can join a project.';
    return null;
}

/**
 * Move a task into a project, or out of its project (`projectId` null).
 * @param {import('./tasks.js').Task[]} tasks
 * @param {string} taskId
 * @param {string|null} projectId
 * @param {Project[]} projects
 * @param {Date} [now]
 * @returns {import('./tasks.js').Task[]}
 */
export function moveTask(tasks, taskId, projectId, projects, now) {
    return tasks.map((t) => {
        if (t.id !== taskId) return t;
        const error = moveError(t, projectId, projects, now);
        if (error) throw new Error(error);
        return { ...t, projectId };
    });
}

/**
 * Delete a project: its tasks stay, out of any project. Its medal (if
 * any) is kept.
 * @param {{ projects: Project[], tasks: import('./tasks.js').Task[] }} state
 * @param {string} projectId
 */
export function deleteProject({ projects, tasks }, projectId) {
    return {
        projects: projects.filter((p) => p.id !== projectId),
        tasks: tasks.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t)),
    };
}

/**
 * How far a project has got.
 * @param {Project} project
 * @param {import('./tasks.js').Task[]} tasks All tasks.
 * @param {Date} now
 * @returns {Progress}
 */
export function progressOf(project, tasks, now) {
    const own = tasksOf(project.id, tasks);
    const open = own.filter((t) => !isCompleted(t, now));
    const nextDue = open.reduce((min, t) => (min === null || Date.parse(t.dueAt) < Date.parse(min) ? t.dueAt : min), null);
    const overdue = open.filter((t) => Date.parse(t.dueAt) < now.getTime()).length;
    let completesOn = null;
    if (isOpen(project) && own.length && !open.length) {
        const last = Math.max(...own.map((t) => Date.parse(t.completedAt)));
        completesOn = shiftDay(dayKey(new Date(last)), 1);
    }
    return { total: own.length, done: own.length - open.length, overdue, nextDue, completesOn };
}

/**
 * Complete every open project whose tasks were all done before today:
 * it is dated the day after its last task, and earns its medal (its design,
 * one of its id for a project made before medals had designs).
 * @param {{ projects: Project[], tasks: import('./tasks.js').Task[], medals: Medal[] }} state
 * @param {Date} now
 * @returns {{ projects: Project[], medals: Medal[], awarded: Medal[] }} The
 *   same arrays when nothing completed.
 */
export function settleProjects({ projects, tasks, medals }, now) {
    const today = dayKey(now);
    const awarded = [];
    const next = projects.map((project) => {
        const { completesOn, total } = progressOf(project, tasks, now);
        if (!completesOn || completesOn > today) return project;
        const own = tasksOf(project.id, tasks).sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt));
        awarded.push({
            id: `medal-${project.id}`,
            projectId: project.id,
            title: project.title,
            design: project.medal ?? designMedal(project.id),
            tasks: total,
            taskTitles: own.map((t) => t.title),
            points: projectPoints(own),
            awardedOn: completesOn,
        });
        return { ...project, completedAt: startOfDay(completesOn) };
    });
    if (!awarded.length) return { projects, medals, awarded };
    return { projects: next, medals: [...medals, ...awarded], awarded };
}

/**
 * Points a project brings when completed: pointsPerSeverity × the severity
 * of each of its tasks.
 * @param {import('./tasks.js').Task[]} own The project's tasks.
 * @returns {number}
 */
export function projectPoints(own) {
    return own.reduce((sum, t) => sum + PROJECTS.pointsPerSeverity * t.severity, 0);
}

/**
 * Open projects whose tasks are all done: they complete, and pay, at the
 * next settlement (the end of the day).
 * @param {Project[]} projects
 * @param {import('./tasks.js').Task[]} tasks
 * @param {Date} now
 * @returns {{ id: string, title: string, points: number }[]}
 */
export function projectsCompleting(projects, tasks, now) {
    return projects
        .filter((p) => isOpen(p) && progressOf(p, tasks, now).completesOn)
        .map((p) => ({ id: p.id, title: p.title, points: projectPoints(tasksOf(p.id, tasks)) }));
}

/**
 * Projects in display order: open ones by their next due date (empty ones
 * last), then completed ones, most recent first.
 * @param {Project[]} projects
 * @param {import('./tasks.js').Task[]} tasks
 * @param {Date} now
 * @returns {{ open: Project[], completed: Project[] }}
 */
export function partitionProjects(projects, tasks, now) {
    const due = (p) => {
        const next = progressOf(p, tasks, now).nextDue;
        return next === null ? Infinity : Date.parse(next);
    };
    const byTitle = (a, b) => a.title.localeCompare(b.title);
    const open = projects.filter(isOpen).sort((a, b) => due(a) - due(b) || byTitle(a, b));
    const completed = projects
        .filter((p) => !isOpen(p))
        .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt) || byTitle(a, b));
    return { open, completed };
}
