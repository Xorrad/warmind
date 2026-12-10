/**
 * @file Top bar: logo, version, action points, settings.
 */

import { POINTS } from '/engine/config.js';
import { h } from './dom.js';
import { now } from '../clock.js';
import { t, tn, tParts, locale } from '../i18n.js';

import { getBuild } from '../api.js';

/**
 * Show the build version next to the logo, with its commit (outside
 * production, marked dev, so a dev deployment can be told apart from a
 * tagged release).
 * @param {HTMLElement} el
 */
export async function renderVersion(el) {
    try {
        const build = await getBuild();
        const dev = build.env !== 'production' ? '-dev' : '';
        el.textContent = `v${build.version}${build.commit ? `${dev} · ${build.commit}` : dev}`;
        el.title = [
            build.commit && t('commit {commit}', { commit: build.commit }),
            build.builtAt && t('started {date}', { date: build.builtAt }),
        ]
            .filter(Boolean)
            .join(', ');
    } catch {
        el.textContent = '';
    }
}

/**
 * Show the action points balance and the estimated gain at the end of the
 * day; the popover (on hover, focus or tap) explains how the gain is made.
 * @param {HTMLElement} el
 * @param {number} balance
 * @param {import('/engine/points.js').PointsBreakdown} estimate
 * @param {{ tasks: import('/engine/tasks.js').Task[], provincesOwned: number, completedToday: number }} details
 */
export function renderPoints(el, balance, estimate, { tasks, provincesOwned, completedToday, projects = [] }) {
    const penalized = estimate.overdue.length > 0;
    el.querySelector('[data-points-balance]').textContent = String(balance);
    const gain = el.querySelector('[data-points-gain]');
    // The day's points, and those of the projects completing with it (paid even on a day lost)
    const fromProjects = projects.reduce((sum, p) => sum + p.points, 0);
    gain.textContent = t('+{n} tomorrow', { n: estimate.total + fromProjects });
    gain.classList.toggle('penalized', penalized && !fromProjects);
    el.querySelector('#points-details').replaceChildren(
        ...popover(balance, estimate, { tasks, provincesOwned, completedToday, projects, fromProjects }),
    );
}

/**
 * Keep the points popover inside the window: when the badge sits near the
 * right edge (narrow screens), slide the card left and keep its arrow on
 * the badge.
 * @param {HTMLElement} el The points badge.
 */
export function setupPointsPopover(el) {
    const pop = el.querySelector('.points-popover');
    const place = () => {
        pop.style.left = '0px';
        pop.style.setProperty('--arrow-left', '24px');
        const overflow = pop.getBoundingClientRect().right - (window.innerWidth - 16);
        if (overflow > 0) {
            pop.style.left = `${-overflow}px`;
            pop.style.setProperty('--arrow-left', `${24 + overflow}px`);
        }
    };
    el.addEventListener('mouseenter', place);
    el.addEventListener('focusin', place);
}

/** "today 21:30" for today, "Tue 19:00" otherwise. */
function shortDue(date) {
    const time = date.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    return date.toDateString() === now().toDateString()
        ? t('today {time}', { time })
        : `${date.toLocaleDateString(locale(), { weekday: 'short' })} ${time}`;
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function popover(balance, estimate, { tasks, provincesOwned, completedToday, projects, fromProjects }) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const penalized = estimate.overdue.length > 0;
    const row = (label, value, cls = '') =>
        h('div', { class: `pp-row ${cls}` }, h('span', {}, label), h('span', { class: 'pp-value' }, value));

    const heaviest = [...estimate.penalties]
        .filter((p) => p.amount >= 0.05 && !estimate.overdue.includes(p.taskId))
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 3);

    // A ceasefire day: nothing won nor lost (only the projects pay)
    if (estimate.ceasefire) {
        return [
            h('div', { class: 'pp-balance' }, ...tParts('{n} AP available', { n: h('strong', {}, String(balance)) })),
            h('div', { class: 'pp-section' }, t('Estimated gain at midnight')),
            row(t('Ceasefire: no points won or lost today'), '0'),
            ...projects.map((p) => row(t('Project "{title}" completed', { title: p.title }), `+${p.points}`, 'pos')),
            row(t('Total'), `+${fromProjects}`, 'total'),
        ];
    }

    return [
        h('div', { class: 'pp-balance' }, ...tParts('{n} AP available', { n: h('strong', {}, String(balance)) })),
        h('div', { class: 'pp-section' }, t('Estimated gain at midnight')),
        row(tn(provincesOwned, 'Faction size ({n} province)', 'Faction size ({n} provinces)'), `+${fmt(estimate.base)}`),
        row(
            tn(estimate.penalties.length, '{n} unfinished task', '{n} unfinished tasks'),
            `−${fmt(estimate.penalty)}`,
            estimate.penalty ? 'neg' : '',
        ),
        estimate.capped &&
            h(
                'div',
                { class: 'pp-cap' },
                t('Capped at {share}% of the faction size (−{raw} without it), shared between all tasks.', {
                    share: Math.round(POINTS.maxPenaltyShare * 100),
                    raw: fmt(estimate.rawPenalty),
                }),
            ),
        row(tn(completedToday, '{n} completed today', '{n} completed today|plural'), `+${estimate.bonus}`, estimate.bonus ? 'pos' : ''),
        // Projects whose tasks are all done: they complete at midnight
        ...projects.map((p) => row(t('Project "{title}" completed', { title: p.title }), `+${p.points}`, 'pos')),
        penalized && row(t('Overdue task: whole day lost'), '0', fromProjects ? 'neg' : 'total neg'),
        (!penalized || fromProjects) && row(t('Total'), `+${estimate.total + fromProjects}`, 'total'),
        penalized &&
            h(
                'div',
                { class: 'pp-alert' },
                h('strong', {}, t('Overdue by midnight: no points at all')),
                h(
                    'ul',
                    {},
                    ...estimate.overdue.slice(0, 5).map((id) => {
                        const task = byId.get(id);
                        return h('li', {}, task.title, h('small', {}, ` · ${t('due {when}', { when: shortDue(new Date(task.dueAt)) })}`));
                    }),
                    estimate.overdue.length > 5 && h('li', { class: 'pp-more' }, t('+{n} more', { n: estimate.overdue.length - 5 })),
                ),
            ),
        heaviest.length > 0 &&
            h(
                'div',
                { class: 'pp-costly' },
                h('div', { class: 'pp-section' }, t('Costing the most')),
                ...heaviest.map((p) => row(byId.get(p.taskId)?.title ?? '?', `−${fmt(p.amount)}`, 'neg')),
            ),
        h(
            'p',
            { class: 'pp-note' },
            t(
                'A task costs its severity × the share of its time already gone. Points are credited when the day ends; completing tasks removes their cost and earns a bonus (up to +{cap}).',
                { cap: POINTS.completionBonusCap },
            ),
        ),
    ].filter(Boolean);
}

const FOLD_KEY = 'warmind.topbar.v1';

/**
 * The phone's fold button: it hides the date and the radio
 * (`topbar-folded` on the page), or shows them again. Remembered in this
 * browser. (On a wider screen the button is hidden and everything shows.)
 * @param {HTMLElement} app
 * @param {HTMLButtonElement} button
 */
export function setupTopbarFold(app, button) {
    let folded = false;
    try {
        folded = localStorage.getItem(FOLD_KEY) === 'folded';
    } catch {
        // Storage unavailable: unfolded
    }
    const sync = () => {
        app.classList.toggle('topbar-folded', folded);
        button.setAttribute('aria-expanded', String(!folded));
        const label = folded ? t('Show the date and the radio') : t('Hide the date and the radio');
        button.setAttribute('aria-label', label);
        button.title = label;
    };
    button.addEventListener('click', () => {
        folded = !folded;
        try {
            localStorage.setItem(FOLD_KEY, folded ? 'folded' : 'open');
        } catch {
            // Not remembered, still works
        }
        sync();
    });
    sync();
}
