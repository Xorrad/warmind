/**
 * @file The Projects panel: the medal case (every medal won; hovering one
 * shows the project it was won for), then the open projects with their
 * tasks, progress and next due date. A completed project leaves the list
 * once its medal is awarded. Tasks are dragged in and out (drag.js).
 */

import { progressOf, partitionProjects, tasksOf, projectPoints } from '/engine/projects.js';
import { PROJECTS } from '/engine/config.js';
import { isCompleted } from '/engine/tasks.js';
import { h } from './dom.js';
import { taskItem } from './tasks.js';
import { medalSvg, medalName } from './medals.js';
import { t, tn, locale } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Whether each project is unfolded (by id), on this page: they start unfolded. */
const unfolded = new Map();

/**
 * @typedef {object} ProjectCallbacks
 * @property {() => void} onAdd New project.
 * @property {(id: string) => void} onEdit Rename it, or change its medal.
 * @property {(id: string) => void} onDelete
 * @property {(id: string) => void} onAddTask New task in it.
 */

/**
 * Render the Projects panel.
 * @param {{ list: HTMLElement, medals: HTMLElement }} where
 * @param {{ projects: import('/engine/projects.js').Project[], tasks: import('/engine/tasks.js').Task[], medals: import('/engine/projects.js').Medal[] }} state
 * @param {Date} now
 * @param {Map<string, number>} gains As for the task panels.
 * @param {ProjectCallbacks} callbacks
 * @param {import('./tasks.js').TaskCallbacks} taskCallbacks
 */
export function renderProjects(where, { projects, tasks, medals }, now, gains, callbacks, taskCallbacks) {
    const { open } = partitionProjects(projects, tasks, now);
    const ctx = { now, gains, callbacks: taskCallbacks };
    where.list.replaceChildren(
        ...(open.length
            ? open.map((p) => projectItem(p, tasks, now, ctx, callbacks))
            : [
                  h(
                      'li',
                      { class: 'task-empty' },
                      medals.length
                          ? t('No project under way. Start one to win another medal.')
                          : t('No project yet. Group tasks with a due date into a project to win its medal.'),
                  ),
              ]),
    );
    renderMedalCase(where.medals, medals, tasks);
    for (const count of document.querySelectorAll('[data-count="projects"]')) count.textContent = String(open.length);
}

function foldIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M6 4l4 4-4 4');
    svg.append(path);
    return svg;
}

/** An open project: progress, next due date, its tasks, add / delete. */
function projectItem(project, tasks, now, ctx, callbacks) {
    const progress = progressOf(project, tasks, now);
    const isUnfolded = unfolded.get(project.id) ?? true;
    const own = tasksOf(project.id, tasks).sort(
        (a, b) => Number(isCompleted(a, now)) - Number(isCompleted(b, now)) || Date.parse(a.dueAt) - Date.parse(b.dueAt),
    );
    const share = progress.total ? progress.done / progress.total : 0;
    const worth = projectPoints(tasksOf(project.id, tasks));
    const listId = `project-tasks-${project.id}`;
    return h(
        'li',
        {
            class: `project${isUnfolded ? ' unfolded' : ''}${progress.overdue ? ' overdue' : ''}`,
            'data-project-id': project.id,
        },
        h(
            'div',
            { class: 'project-head' },
            foldButton(project, isUnfolded, listId),
            h(
                'button',
                {
                    type: 'button',
                    class: 'project-title',
                    title: t('Rename the project, or change its medal'),
                    onclick: () => callbacks.onEdit(project.id),
                },
                project.title,
            ),
            h(
                'span',
                {
                    class: 'project-count',
                    title: tn(progress.total, '{done} of {n} task done', '{done} of {n} tasks done', { done: progress.done }),
                },
                `${progress.done}/${progress.total}`,
            ),
            h(
                'button',
                {
                    type: 'button',
                    class: 'add project-add',
                    title: t('Add a task to this project'),
                    'aria-label': t('Add a task to {project}', { project: project.title }),
                    onclick: () => callbacks.onAddTask(project.id),
                },
                '+',
            ),
            h(
                'button',
                {
                    type: 'button',
                    class: 'task-delete',
                    title: t('Delete the project'),
                    'aria-label': t('Delete the project "{project}"', { project: project.title }),
                    onclick: () => callbacks.onDelete(project.id),
                },
                '×',
            ),
        ),
        h(
            'div',
            { class: 'project-meta' },
            h(
                'span',
                {
                    class: 'project-meter',
                    role: 'progressbar',
                    'aria-label': t('{project}: tasks done', { project: project.title }),
                    'aria-valuemin': '0',
                    'aria-valuemax': String(progress.total),
                    'aria-valuenow': String(progress.done),
                },
                h('span', { style: `width:${Math.round(share * 100)}%` }),
            ),
            // What it pays when completed (its tasks add nothing to the days)
            progress.total > 0 &&
                h(
                    'span',
                    {
                        class: 'gain-badge project-points',
                        title: t(
                            'Completing the project brings {n} AP, the day after its last task is done ({per} AP per severity point of each task). Its tasks add nothing to the daily points.',
                            { n: worth, per: PROJECTS.pointsPerSeverity },
                        ),
                    },
                    t('+{n} AP', { n: worth }),
                ),
        ),
        h(
            'ul',
            { class: 'project-tasks', id: listId },
            ...(own.length
                ? own.map((task) => taskItem(task, ctx))
                : [h('li', { class: 'task-empty' }, t('Add tasks with +, or drag one here.'))]),
        ),
    );
}

/** The button that folds or unfolds a project's task list (in place). */
function foldButton(project, isUnfolded, listId) {
    const label = (open) => t(open ? 'Hide the tasks of {project}' : 'Show the tasks of {project}', { project: project.title });
    const button = h(
        'button',
        {
            type: 'button',
            class: 'project-fold',
            'aria-expanded': String(isUnfolded),
            'aria-controls': listId,
            'aria-label': label(isUnfolded),
            title: isUnfolded ? t('Hide its tasks') : t('Show its tasks'),
        },
        foldIcon(),
    );
    button.addEventListener('click', () => {
        const open = button.getAttribute('aria-expanded') !== 'true';
        unfolded.set(project.id, open);
        button.closest('.project').classList.toggle('unfolded', open);
        button.setAttribute('aria-expanded', String(open));
        button.setAttribute('aria-label', label(open));
        button.title = open ? t('Hide its tasks') : t('Show its tasks');
    });
    return button;
}

const dayName = (day) => new Date(`${day}T12:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });

/** The first medal shown (0: the latest), how many fit, and what was drawn last (to redraw). */
let first = 0;
let size = 1;
let lastCase = null;
/** Widths of a medal and an arrow, and the gap between them, as last measured (px). */
let widths = { item: 27, arrow: 18, gap: 1 };

/** How many medals fit in the case's width, beside its two arrows (at least one). */
function fitting(container) {
    const item = container.querySelector('.medal-case-item');
    const arrow = container.querySelector('.medal-case-arrow');
    if (item?.offsetWidth && arrow?.offsetWidth) {
        widths = { item: item.offsetWidth, arrow: arrow.offsetWidth, gap: parseFloat(getComputedStyle(container).columnGap) || 0 };
    }
    const room = container.clientWidth - 2 * (widths.arrow + widths.gap);
    return Math.max(1, Math.floor((room + widths.gap) / (widths.item + widths.gap)));
}

/** The case follows its width: as many medals as there is room for. */
const resized = new ResizeObserver(() => {
    if (lastCase && fitting(lastCase[0]) !== size) renderMedalCase(...lastCase);
});
let observed = null;

/**
 * The medals won (in the top bar), the latest first, as many as the room
 * allows, with arrows that step one medal newer or older; hovering or
 * focusing one shows its card.
 */
function renderMedalCase(container, medals, tasks) {
    lastCase = [container, medals, tasks];
    if (observed !== container) {
        resized.observe(container);
        observed = container;
    }
    container.hidden = !medals.length;
    if (!medals.length) return container.replaceChildren();
    const sorted = [...medals].sort((a, b) => b.awardedOn.localeCompare(a.awardedOn));
    size = fitting(container);
    // (the case kept full while there are enough medals)
    first = Math.max(0, Math.min(first, sorted.length - size));
    const step = (by) => {
        first += by;
        hideCard();
        renderMedalCase(container, medals, tasks);
        // Keep the keyboard on the arrows (or the other one, when this one is gone)
        const arrows = container.querySelectorAll('.medal-case-arrow:not(.spent)');
        (by < 0 ? arrows[0] : arrows[arrows.length - 1])?.focus();
    };
    // (at an end, the arrow is there but unseen and inert: the medals stay in place)
    const arrow = (by, label, glyph, spent) =>
        h(
            'button',
            {
                type: 'button',
                class: `medal-case-arrow${spent ? ' spent' : ''}`,
                'aria-label': label,
                title: spent ? false : label,
                disabled: spent,
                'aria-hidden': spent ? 'true' : false,
                onclick: () => step(by),
            },
            glyph,
        );
    container.setAttribute('aria-label', tn(medals.length, '{n} medal won', '{n} medals won'));
    container.replaceChildren(
        arrow(-1, t('Newer medal'), '‹', first === 0),
        ...sorted.slice(first, first + size).map((m) => {
            const button = h(
                'button',
                {
                    type: 'button',
                    class: 'medal-case-item',
                    'aria-label': t('{medal}, won for "{title}" on {date}', {
                        medal: medalName(m.design),
                        title: m.title,
                        date: dayName(m.awardedOn),
                    }),
                    'aria-describedby': 'medal-card',
                },
                medalSvg(m.design),
            );
            const show = () => showCard(button, m, tasks);
            // A mouse shows it on hover; a finger, by tapping (again to hide)
            const mouse = (fn) => (e) => e.pointerType === 'mouse' && fn();
            button.addEventListener('pointerenter', mouse(show));
            button.addEventListener('pointerleave', mouse(hideCard));
            button.addEventListener('pointerup', (e) => {
                if (e.pointerType !== 'mouse') card && !card.hidden && card.dataset.for === m.id ? hideCard() : show();
            });
            button.addEventListener('focus', show);
            button.addEventListener('blur', hideCard);
            return button;
        }),
        arrow(1, t('Older medal'), '›', first + size >= sorted.length),
    );
}

/** The card of the medal hovered (one for the page, over everything). */
let card = null;

/**
 * Show a medal's card by its button: the medal large, its name, when it was
 * won, and the project's tasks.
 */
function showCard(anchor, medal, tasks) {
    if (!card) {
        card = h('div', { class: 'medal-card', id: 'medal-card', role: 'tooltip', hidden: true });
        document.body.append(card);
    }
    // The titles kept with the medal (or, for an older one, its tasks as they are)
    const titles = medal.taskTitles?.length ? medal.taskTitles : tasksOf(medal.projectId, tasks).map((x) => x.title);
    card.replaceChildren(
        h('div', { class: 'medal-card-medal' }, medalSvg(medal.design)),
        h(
            'div',
            { class: 'medal-card-text' },
            h('strong', { class: 'medal-card-name' }, medalName(medal.design)),
            h('span', { class: 'medal-card-for' }, t('For "{title}", {date}', { title: medal.title, date: dayName(medal.awardedOn) })),
            h('ul', { class: 'medal-card-tasks' }, ...titles.map((x) => h('li', {}, x))),
        ),
    );
    card.hidden = false;
    card.dataset.for = medal.id;
    // Under the medal (in the top bar), kept on the screen
    const r = anchor.getBoundingClientRect();
    const { width, height } = card.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), innerWidth - width - 8);
    const top = r.bottom + 8 + height > innerHeight - 8 ? Math.max(8, r.top - 8 - height) : r.bottom + 8;
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
}

function hideCard() {
    if (card) card.hidden = true;
}
