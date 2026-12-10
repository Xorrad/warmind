/**
 * @file Todo / Streaks / Completed side panels (and the task rows of the
 * Projects panel, see projects.js).
 */

import { TASKS } from '/engine/config.js';
import { partitionTasks, isOverdue, isDoneToday, streakOf, daysLeft, dayKey } from '/engine/tasks.js';
import { isLocked, canJoin } from '/engine/projects.js';
import { h } from './dom.js';
import { t, tn, locale } from '../i18n.js';
import { playCrossOut, playUncross } from './sound.js';

/** How long the pencil takes to cross a task out; the task moves after. */
export const STRIKE_MS = 1000;

/**
 * Tasks being crossed out: id → timer that commits the toggle. They are
 * drawn as done in the meantime, even if the lists are re-rendered.
 * @type {Map<string, ReturnType<typeof setTimeout>>}
 */
const striking = new Map();
/** The commit of each pending toggle (to flush them when leaving the page). */
const commits = new Map();

// Leaving the page during an animation: save the checks anyway
addEventListener('pagehide', () => {
    for (const [id, timer] of striking) {
        clearTimeout(timer);
        commits.get(id)?.();
    }
    striking.clear();
    commits.clear();
});

/**
 * The checkbox of a task: crossing out plays a pen stroke and waits for the
 * line to be drawn before the task moves (onToggle); unchecking is
 * immediate. Clicking again during the animation cancels it.
 */
function onCheck(event, task, done, onToggle) {
    const li = event.target.closest('.task');
    if (striking.has(task.id)) {
        clearTimeout(striking.get(task.id));
        striking.delete(task.id);
        commits.delete(task.id);
        li.classList.remove('done', 'striking');
        playUncross();
        return;
    }
    if (done) {
        playUncross();
        onToggle(task.id);
        return;
    }
    playCrossOut();
    li.classList.add('striking');
    // Next frame, so the line grows from nothing
    requestAnimationFrame(() => li.classList.add('done'));
    const commit = () => onToggle(task.id);
    commits.set(task.id, commit);
    striking.set(
        task.id,
        setTimeout(() => {
            striking.delete(task.id);
            commits.delete(task.id);
            commit();
        }, STRIKE_MS),
    );
}

/**
 * @typedef {object} TaskCallbacks
 * @property {(kind: 'once'|'daily') => void} onAdd
 * @property {(id: string) => void} onToggle
 * @property {(id: string) => void} onEdit
 * @property {(id: string) => void} onDelete
 */

/**
 * Render the three panels into their containers.
 * @param {{ todo: HTMLElement, streaks: HTMLElement, completed: HTMLElement }} panels
 * @param {import('/engine/tasks.js').Task[]} tasks
 * @param {Date} now
 * @param {Map<string, number>} gains Points each open task would add if completed now.
 * @param {TaskCallbacks} callbacks
 * @param {Set<string>} [paused] Ceasefire days (streaks hold over them).
 */
export function renderTasks(panels, tasks, now, gains, callbacks, paused = new Set()) {
    const { todo, streaks, completed } = partitionTasks(tasks, now);
    const ctx = { now, gains, callbacks, paused };
    fill(panels.todo, todo, ctx, t('Nothing left to do. Add a task to earn points.'));
    fill(panels.streaks, streaks, ctx, t('No daily task yet. Add habits you want to keep every day.'));
    fillPaged(panels.completed, completed, ctx, t('Nothing completed yet.'));
    const counts = {
        todo: todo.filter((task) => !isDoneToday(task, now)).length,
        streaks: streaks.filter((task) => !isDoneToday(task, now)).length,
        completed: completed.length,
    };
    for (const [name, n] of Object.entries(counts)) {
        for (const count of document.querySelectorAll(`[data-count="${name}"]`)) count.textContent = String(n);
    }
}

function fill(container, tasks, ctx, emptyText) {
    container.replaceChildren(...(tasks.length ? tasks.map((task) => taskItem(task, ctx)) : [h('li', { class: 'task-empty' }, emptyText)]));
}

/** Completed tasks rendered per page; more are added when scrolling near the end. */
const PAGE_SIZE = 20;
const paging = new WeakMap();

/**
 * Like fill(), but only renders the first rows and appends the next page
 * whenever a sentinel at the end of the list scrolls into view. The number
 * of rows already shown survives re-renders, so the list does not jump back.
 */
function fillPaged(container, tasks, ctx, emptyText) {
    let state = paging.get(container);
    if (!state) {
        state = {
            shown: PAGE_SIZE,
            tasks: [],
            ctx: null,
            observer: null,
            sentinel: h('li', { class: 'task-sentinel', 'aria-hidden': 'true' }),
        };
        // Implicit root: works whether the list or the whole sidebar (mobile) scrolls
        state.observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((e) => e.isIntersecting) || state.shown >= state.tasks.length) return;
                const next = state.tasks.slice(state.shown, state.shown + PAGE_SIZE);
                state.shown += next.length;
                state.sentinel.before(...next.map((task) => taskItem(task, state.ctx)));
                if (state.shown >= state.tasks.length) state.sentinel.remove();
            },
            { rootMargin: '0px 0px 200px 0px' },
        );
        state.observer.observe(state.sentinel);
        paging.set(container, state);
    }
    state.tasks = tasks;
    state.ctx = ctx;
    if (!tasks.length) {
        container.replaceChildren(h('li', { class: 'task-empty' }, emptyText));
        return;
    }
    const rows = tasks.slice(0, state.shown).map((task) => taskItem(task, ctx));
    container.replaceChildren(...rows, ...(state.shown < tasks.length ? [state.sentinel] : []));
}

/**
 * One task: its checkbox, title and due date (a button that edits it),
 * points badge, streak and delete button. Also used in the projects panel.
 * @param {import('/engine/tasks.js').Task} task
 * @param {{ now: Date, gains: Map<string, number>, callbacks: TaskCallbacks, paused?: Set<string> }} ctx
 */
export function taskItem(task, { now, gains, callbacks: { onToggle, onEdit, onDelete }, paused = new Set() }) {
    const overdue = isOverdue(task, now);
    const done = (task.recurring ? isDoneToday(task, now) : task.completedAt !== null) || striking.has(task.id);
    const dueToday = !task.recurring && !done && !overdue && new Date(task.dueAt).toDateString() === now.toDateString();
    // A project's task done on an earlier day stays done, and in its project
    const locked = isLocked(task, now);
    // Dragged into a project (a task still to do), or out of one
    const draggable = !task.recurring && !locked && (Boolean(task.projectId) || canJoin(task));
    return h(
        'li',
        {
            class: `task${overdue ? ' overdue' : ''}${dueToday ? ' due-today' : ''}${done ? ' done' : ''}${task.recurring ? ' daily' : ''}${locked ? ' locked' : ''}`,
            'data-task-id': task.id,
            draggable: draggable ? 'true' : false,
        },
        h('input', {
            type: 'checkbox',
            class: 'task-check',
            checked: done,
            disabled: locked,
            title: locked ? t('Done on an earlier day: it counts for its project') : false,
            'aria-label': locked
                ? t('"{title}" is done (on an earlier day)', { title: task.title })
                : done
                  ? t('Mark "{title}" as not done', { title: task.title })
                  : t('Mark "{title}" as done', { title: task.title }),
            onchange: (e) => onCheck(e, task, done && !striking.has(task.id), onToggle),
        }),
        h(
            'button',
            { type: 'button', class: 'task-body', title: t('Edit task'), onclick: () => onEdit(task.id) },
            h('span', { class: 'task-title' }, h('span', { class: 'strike' }, task.title)),
            h('span', { class: 'task-meta' }, ...meta(task, now, overdue)),
        ),
        gains.has(task.id) && gainBadge(gains.get(task.id), overdue),
        task.recurring && streakBadge(task, now, done, paused),
        h(
            'button',
            {
                type: 'button',
                class: 'task-delete',
                'aria-label': t('Delete "{title}"', { title: task.title }),
                title: t('Delete'),
                onclick: () => onDelete(task.id),
            },
            '×',
        ),
    );
}

function meta(task, now, overdue) {
    const parts = [];
    if (task.recurring) {
        parts.push(h('span', { class: 'tag' }, isDoneToday(task, now) ? t('Done today') : t('Every day')));
    } else if (task.completedAt !== null) {
        const at = new Date(task.completedAt);
        const late = at.getTime() > Date.parse(task.dueAt);
        parts.push(
            h(
                'time',
                { class: 'tag', datetime: task.completedAt, title: at.toLocaleString(locale()) },
                t('Completed {when}', { when: formatRelative(at, now) }),
            ),
            late && h('span', { class: 'tag late' }, t('late')),
        );
    } else {
        parts.push(
            h(
                'span',
                { class: `tag due${overdue ? ' late' : ''}` },
                overdue ? t('Overdue · {when}', { when: formatDue(task, now) }) : formatDue(task, now),
            ),
        );
    }
    parts.push(
        h(
            'span',
            { class: 'severity', title: t('Severity {n} of {max}', { n: task.severity, max: TASKS.severity.max }) },
            '●'.repeat(task.severity) + '○'.repeat(TASKS.severity.max - task.severity),
        ),
    );
    return parts;
}

/**
 * Streak counter of a daily task. When today is not done yet the streak is
 * still alive but at risk, which is shown with a dimmed badge (on a
 * ceasefire day it is not at risk: it holds).
 */
function streakBadge(task, now, done, paused) {
    const streak = streakOf(task, now, paused);
    const resting = paused.has(dayKey(now));
    const state = done ? 'kept' : streak ? 'at-risk' : 'none';
    const label = done
        ? tn(streak, '{n}-day streak', '{n}-day streak|plural')
        : streak && resting
          ? tn(streak, '{n}-day streak, held during the ceasefire', '{n}-day streak, held during the ceasefire|plural')
          : streak
            ? tn(streak, '{n}-day streak, do it today to keep it', '{n}-day streak, do it today to keep it|plural')
            : t('No streak yet');
    return h(
        'span',
        { class: `streak-badge ${state}`, title: label, 'aria-label': label },
        h('span', { 'aria-hidden': 'true' }, '🔥'),
        String(streak),
    );
}

/**
 * Points the task is worth: how much completing it now raises tomorrow's
 * gain. An overdue task can be worth the whole day.
 */
function gainBadge(gain, overdue) {
    const title = gain
        ? overdue
            ? t("Completing it now adds {n} AP to tomorrow's gain (it stops blocking the whole day)", { n: gain })
            : t("Completing it now adds {n} AP to tomorrow's gain", { n: gain })
        : t('Completing it now adds nothing to tomorrow (another task is overdue, or the effect rounds to 0)');
    return h('span', { class: `gain-badge${gain ? '' : ' zero'}`, title }, t('+{n} AP', { n: gain }));
}

const relative = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });

/** "just now", "5 minutes ago", "3 hours ago", "yesterday", "4 days ago", "2 months ago"… */
function formatRelative(date, now) {
    const seconds = (now.getTime() - date.getTime()) / 1000;
    if (seconds < 45) return t('just now');
    if (seconds < 3600) return relative.format(-Math.round(seconds / 60), 'minute');
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(now) - startOf(date)) / 86400000);
    if (days === 0) return relative.format(-Math.round(seconds / 3600), 'hour');
    if (days < 7) return relative.format(-days, 'day');
    if (days < 30) return relative.format(-Math.round(days / 7), 'week');
    if (days < 365) return relative.format(-Math.round(days / 30), 'month');
    return relative.format(-Math.round(days / 365), 'year');
}

/** "today 18:00", "tomorrow 09:00", "in 3 days", "Fri 14 Nov"… */
function formatDue(task, now) {
    const due = new Date(task.dueAt);
    const time = due.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayDiff = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) - startOfToday) / 86400000);
    if (dayDiff === 0) return t('today {time}', { time });
    if (dayDiff === 1) return t('tomorrow {time}', { time });
    if (dayDiff === -1) return t('yesterday {time}', { time });
    if (dayDiff > 1 && daysLeft(task, now) < 7) return t('in {n} days', { n: dayDiff });
    return due.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
}
