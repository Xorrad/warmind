/**
 * @file The onboarding tour on screen (its steps and progress: engine/
 * tutorial.js). A note from headquarters stands next to the part of the
 * page it is about, which a ring picks out while the rest is dimmed (the
 * page still answers clicks: the player does what the step asks there).
 *
 * The note waits while a popup is open (the task form, a battle, the
 * daily report) or the day is replayed on the map, and comes back after.
 * On a phone it sits at the bottom of the screen (or the top, when what it
 * is about is down there), and the step brings up the right view: the map
 * or one of the lists.
 */

import {
    TUTORIAL_STEPS,
    stepIndex,
    currentStep,
    startTutorial,
    endTutorial,
    nextStep,
    previousStep,
    listsGained,
    spendable,
} from '/engine/tutorial.js';
import { ACTION_COSTS } from '/engine/config.js';
import { attackCost } from '/engine/actions.js';
import { h } from './dom.js';
import { t } from '../i18n.js';

/**
 * How each step looks: its title and text (and a list after it), what it points at (the first of
 * these selectors that is on screen, with `around` when shown), what it
 * keeps open (`open`: an element given .tutorial-open, such as the points
 * badge, whose breakdown then shows), the view it needs on a phone, and,
 * for the steps that wait, what to do and what to say when it cannot be
 * done now.
 * @type {Record<string, { title: () => string, text: () => string, items?: () => string[], open?: string, around?: string[], target?: string[], view?: string, todo?: () => string, unable?: () => string }>}
 */
const STEPS = {
    welcome: {
        title: () => t('Welcome, General'),
        text: () =>
            t(
                'The country is torn by civil war, and your faction looks to you. But an army only marches when its general gets things done: every task you finish earns the orders your troops need. Allow me to show you around.',
            ),
    },
    points: {
        title: () => t('Action points'),
        text: () =>
            t(
                'Every order you give costs action points (AP). Each night at midnight, headquarters grants new ones: more for every province you hold and every task you finished that day, fewer for every task still waiting. The card under your points estimates tonight’s gain; point at your points later to see it again.',
            ),
        target: ['#points'],
        open: '#points',
        around: ['#points-details'],
    },
    task: {
        title: () => t('Your first task'),
        text: () =>
            t(
                'Start with your duties. Note down something real you have to do (homework, an errand, a goal), give it a severity and a due date, and add it.',
            ),
        target: ['[data-add="once"]'],
        view: 'todo',
        todo: () => t('Add a task to continue.'),
    },
    'task-list': {
        title: () => t('The todo list'),
        text: () =>
            t(
                'Each task shows the points it brings if you finish it today: tick it once it is done. Unfinished tasks cost points every day, more as their due date nears, and a single overdue task leaves the whole army without points.',
            ),
        target: ['#page-todo'],
        view: 'todo',
    },
    daily: {
        title: () => t('Daily tasks'),
        text: () =>
            t(
                'Some duties come back every day: flash cards, exercise, practice. Add one as a daily task: it returns every morning and counts your streak.',
            ),
        target: ['[data-add="daily"]'],
        view: 'streaks',
        todo: () => t('Add a daily task to continue.'),
    },
    project: {
        title: () => t('Projects'),
        text: () =>
            t(
                'Bigger goals deserve a project: a group of tasks that wins a unique medal, and extra points, once they are all done. Create one; you can add its tasks later.',
            ),
        target: ['[data-add-project]'],
        view: 'projects',
        todo: () => t('Create a project to continue.'),
    },
    map: {
        title: () => t('The front'),
        text: () =>
            t(
                'Here is the country. Your provinces wear your colour; the other factions hold the rest. Drag to move the map, scroll or use the buttons to zoom, and switch to the terrain or culture view with the buttons in the corner.',
            ),
        target: ['#map'],
        view: 'map',
    },
    select: {
        title: () => t('Your troops'),
        text: () => t('The boxes with a cross are units: battalions, regiments, divisions. Click one of yours to select it.'),
        target: ['#map'],
        view: 'map',
        todo: () => t('Select one of your units to continue.'),
        unable: () => t('You have no units left to command, so we will skip this part.'),
    },
    move: {
        title: () => t('Moving'),
        text: () =>
            t(
                'The dashed provinces show where it can move, and what it costs. Click one to march there. The points of this move and of the attack next come back at the end of the briefing.',
            ),
        target: ['#map'],
        view: 'map',
        todo: () => t('Move a unit to continue.'),
        unable: () => t('None of your units can move right now. You can try it later.'),
    },
    attack: {
        title: () => t('Attacking'),
        text: () =>
            t(
                'Provinces in red are enemy ground within reach, with your chance of victory. A unit moves or attacks once a day, so pick one that has not moved yet, click a red province and confirm the attack.',
            ),
        target: ['#map'],
        view: 'map',
        todo: () => t('Attack an enemy province to continue.'),
        unable: () => t('None of your units can attack right now (no enemy in reach, or a ceasefire). You can try it later.'),
    },
    orders: {
        title: () => t('Other orders'),
        text: () => t('A selected unit has other orders, each with its cost:'),
        items: () => [
            t('Strengthen: brings a worn-out unit back to full strength.'),
            t('Stack and split: merge units into a larger formation, or divide one.'),
            t('Relocate: sends a unit further along a road.'),
            t('Recruit: select your capital or a town to raise new battalions.'),
        ],
        target: ['#province-info', '#map'],
        view: 'map',
    },
    day: {
        title: () => t('The end of the day'),
        text: () =>
            t(
                'Each day ends at midnight: you receive the points your tasks earned, then the enemy factions make their moves. When you come back, a report tells you what happened, and you can watch it again on the map.',
            ),
        target: ['.campaign-date'],
    },
    supply: {
        title: () => t('Supply lines'),
        text: () =>
            t(
                'Keep your lines open: a unit cut off from your main territory is encircled, and loses strength every day until it breaks out.',
            ),
        target: ['#map'],
        view: 'map',
    },
    ceasefire: {
        title: () => t('Ceasefire'),
        text: () =>
            t(
                'Going on leave? Declare a ceasefire with this white flag before you go: no points are won or lost, and nobody attacks until you are back.',
            ),
        target: ['[data-ceasefire-button]'],
    },
    finish: {
        title: () => t('Good luck, General'),
        text: () => t('That is all. The rest you will learn at the front. You can read this briefing again from the settings.'),
    },
};

/** Room kept between the note, what it points at and the edges of the screen (px). */
const GAP = 14;
/** Below this width, the note sits at the bottom (or top) of the screen. */
const NARROW = 700;

/** Whether something covers the page: a popup, or the day replayed on the map. */
const busy = () => Boolean(document.querySelector('dialog[open], .replay-hint'));

/** The box around these elements (those given). */
function union(elements) {
    const rects = elements.filter(Boolean).map((el) => el.getBoundingClientRect());
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** The first element of the selectors shown on screen, or null. */
function visibleTarget(selectors = []) {
    for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el || el.closest('[hidden]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
    }
    return null;
}

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('../store.js').createStore>} deps.store
 * @param {{ show: (view: string) => void }} deps.views
 * @param {{ canOrder: (kind: 'select'|'move'|'attack') => boolean }} deps.game
 * @returns {{
 *   mapReady: () => void,
 *   start: () => void,
 *   onSelect: () => void,
 *   onOrder: (type: string) => void,
 * }}
 */
export function createTutorial({ store, views, game }) {
    const tutorial = () => store.get().tutorial;
    const set = (next) => store.update((s) => ({ ...s, tutorial: next }));

    /** Whether the campaign is on the map (the tour waits for it). */
    let ready = false;
    /** Steps that waited and were done on this page: coming back to one, Next goes on. */
    const passed = new Set();
    /** The step on screen, and the lists as they were when it began (for the steps that wait for a new one). */
    let shown = null;
    let before = null;
    /**
     * On a phone, the note folds (to its title and what to do) while a unit's
     * card is open, so the map stays in sight; the player can fold or
     * unfold it. null: as the card goes; true/false: as the player chose
     * (for this step).
     */
    let unfolded = null;

    const ring = h('div', { class: 'tutorial-ring', 'aria-hidden': 'true', hidden: true });
    const note = h('section', {
        class: 'tutorial-note',
        role: 'dialog',
        'aria-modal': 'false',
        'aria-labelledby': 'tutorial-title',
        hidden: true,
    });
    document.body.append(ring, note);

    /* ---------- Steps ---------- */

    const go = (next) => {
        const step = currentStep(tutorial());
        if (step?.waits) passed.add(step.id);
        set(next);
    };
    /** End the tour (finished or skipped): the points of its orders come back. */
    const finish = () => {
        set(endTutorial());
        passed.clear();
    };

    /** Whether the player lacks the points of the tour's order (headquarters lends them). */
    const short = (waits) => {
        const cost = waits === 'move' ? ACTION_COSTS.move : waits === 'attack' ? attackCost(1) : 0;
        return cost > 0 && spendable(store.get().ledger.balance, tutorial()) < cost;
    };

    /** Whether the current step can be done now (only the map's can be impossible). */
    const possible = (step) => !['select', 'move', 'attack'].includes(step.waits) || game.canOrder(step.waits);

    /** A step that waits, and is done: go on (after the order that did it has run its course). */
    const done = (waits) => {
        const step = currentStep(tutorial());
        if (step?.waits !== waits) return;
        setTimeout(() => {
            if (currentStep(tutorial())?.id === step.id) go(nextStep(tutorial()));
        }, 0);
    };

    // New tasks, daily tasks and projects
    store.subscribe((state) => {
        const step = currentStep(state.tutorial);
        if (!ready || !step || !['task', 'daily', 'project'].includes(step.waits) || !before) return;
        if (listsGained(step.waits, before, state)) done(step.waits);
    });

    /* ---------- The note ---------- */

    /** Fill the note (leaving out the parts a step does not have). */
    const showParts = (...parts) => note.replaceChildren(...parts.filter(Boolean));
    const button = (label, onclick, kind = 'secondary') => h('button', { type: 'button', class: kind, onclick }, label);

    /** Fill the note for the current step (or the offer). */
    function fill() {
        const state = tutorial();
        if (state.status === 'offer') {
            showParts(
                h('p', { class: 'tutorial-from' }, t('Headquarters')),
                h('h2', { id: 'tutorial-title' }, t('A briefing from headquarters')),
                h('p', {}, t('General, headquarters has prepared a short briefing on leading your faction. Shall we go through it?')),
                h('p', { class: 'tutorial-hint' }, t('You can find it later in the settings.')),
                h(
                    'div',
                    { class: 'modal-actions' },
                    button(t('Not now'), finish),
                    button(t('Start the briefing'), () => set(startTutorial()), 'primary'),
                ),
            );
            return;
        }
        const step = currentStep(state);
        const ui = STEPS[step.id];
        const i = stepIndex(step.id);
        const last = i === TUTORIAL_STEPS.length - 1;
        const able = possible(step);
        const waiting = step.waits && able && !passed.has(step.id);
        showParts(
            h(
                'p',
                { class: 'tutorial-from' },
                h('span', {}, t('Headquarters')),
                h('span', { class: 'tutorial-count' }, t('Step {n} of {total}', { n: i + 1, total: TUTORIAL_STEPS.length })),
                h(
                    'button',
                    {
                        type: 'button',
                        class: 'tutorial-fold',
                        title: t('Fold or unfold the note'),
                        'aria-label': t('Fold or unfold the note'),
                        onclick: () => {
                            unfolded = note.classList.contains('folded');
                        },
                    },
                    '▾',
                ),
            ),
            h('h2', { id: 'tutorial-title' }, ui.title()),
            h('p', { class: 'tutorial-text', 'aria-live': 'polite' }, ui.text()),
            ui.items && h('ul', { class: 'tutorial-text tutorial-list' }, ...ui.items().map((item) => h('li', {}, item))),
            step.waits && !able && h('p', { class: 'tutorial-hint' }, ui.unable()),
            waiting &&
                short(step.waits) &&
                h('p', { class: 'tutorial-hint' }, t('Short of points? Headquarters lends you what this order needs.')),
            waiting &&
                h(
                    'p',
                    { class: 'tutorial-todo' },
                    ui.todo(),
                    ' ',
                    button(t('Skip this step'), () => go(nextStep(tutorial())), 'link'),
                ),
            h(
                'div',
                { class: 'modal-actions' },
                !last && button(t('Skip the tour'), finish, 'link'),
                i > 0 && button(t('Back'), () => go(previousStep(tutorial()))),
                !waiting && button(last ? t('Finish') : t('Next'), () => (last ? finish() : go(nextStep(tutorial()))), 'primary'),
            ),
        );
    }

    /** Whether the tour has something on screen: the offer, or a step under way. */
    const on = () => ready && (tutorial().status === 'offer' || Boolean(currentStep(tutorial())));

    /** The element the step keeps open (its .tutorial-open), or null. */
    let opened = null;
    function keepOpen(selector) {
        opened?.classList.remove('tutorial-open');
        opened = selector ? document.querySelector(selector) : null;
        opened?.classList.add('tutorial-open');
        // (lets it fit in the window, as on hover: see setupPointsPopover())
        opened?.dispatchEvent(new Event('mouseenter'));
    }

    /** What is on screen: the note for the step (or the offer), or nothing. */
    function render() {
        const state = tutorial();
        const step = currentStep(state);
        if (!on()) {
            note.hidden = true;
            ring.hidden = true;
            shown = null;
            keepOpen(null);
            return;
        }
        const key = state.status === 'offer' ? 'offer' : step.id;
        if (key !== shown) {
            shown = key;
            unfolded = null;
            const ui = step && STEPS[step.id];
            keepOpen(ui?.open ?? null);
            if (ui?.view) views.show(ui.view);
            const { tasks, projects } = store.get();
            before = { tasks, projects };
        }
        fill();
    }

    /** Place the note and the ring (what it points at may move: every frame, see loop()). */
    function place() {
        const step = currentStep(tutorial());
        const hide = busy();
        note.hidden = hide;
        ring.hidden = hide;
        if (!hide) {
            const target = step ? visibleTarget(STEPS[step.id].target) : null;
            const vw = innerWidth;
            const vh = innerHeight;
            // (with what shows around it: the ring takes it in, the note keeps clear)
            const r = target && union([target, ...(STEPS[step.id].around ?? []).map((s) => visibleTarget([s]))]);
            const folded = vw < NARROW && (unfolded === null ? Boolean(visibleTarget(['#province-info'])) : !unfolded);
            note.classList.toggle('folded', folded);
            // The ring (with nothing to point at: a point in the middle, which still dims the page)
            const pad = 6;
            Object.assign(
                ring.style,
                r
                    ? {
                          left: `${r.left - pad}px`,
                          top: `${r.top - pad}px`,
                          width: `${r.width + 2 * pad}px`,
                          height: `${r.height + 2 * pad}px`,
                      }
                    : { left: `${vw / 2}px`, top: `${vh / 2}px`, width: '0px', height: '0px' },
            );
            ring.classList.toggle('pointing', Boolean(r));
            // The note: beside what it is about, where it fits
            const w = note.offsetWidth;
            const nh = note.offsetHeight;
            let x;
            let y;
            if (vw < NARROW) {
                const tabs = document.querySelector('.mobile-tabs')?.getBoundingClientRect().height ?? 0;
                x = (vw - w) / 2;
                y = r && r.top + r.height / 2 > vh / 2 && r.height < vh / 2 ? GAP : vh - tabs - nh - GAP;
            } else if (!r) {
                x = (vw - w) / 2;
                y = (vh - nh) / 2;
            } else {
                const spots = [
                    [r.left, r.bottom + GAP],
                    [r.left, r.top - nh - GAP],
                    [r.right + GAP, r.top],
                    [r.left - w - GAP, r.top],
                ];
                // (a spot running off the right edge comes back in, as long as it stays clear of the target)
                const fits = ([sx, sy]) =>
                    sy >= GAP && sy + nh <= vh - GAP && sx >= GAP && (sx + w <= vw - GAP || sy >= r.bottom || sy + nh <= r.top);
                // A large target (the map): the note goes in its bottom-left
                // corner, clear of the unit card and the zoom buttons on the right
                [x, y] = spots.find(fits) ?? [r.left + GAP, Math.min(r.bottom, vh) - nh - GAP];
            }
            note.style.left = `${Math.round(Math.max(GAP, Math.min(x, vw - w - GAP)))}px`;
            note.style.top = `${Math.round(Math.max(GAP, Math.min(y, vh - nh - GAP)))}px`;
        }
    }

    /** One frame after the other while the tour is on screen. */
    let looping = false;
    function loop() {
        if (!on()) {
            looping = false;
            render();
            return;
        }
        place();
        requestAnimationFrame(loop);
    }
    function show() {
        render();
        if (looping || !on()) return;
        looping = true;
        requestAnimationFrame(loop);
    }
    store.subscribe(show);

    return {
        /** The campaign is on the map: a new player's tour starts, an older one is offered it, one under way goes on. */
        mapReady() {
            // (again after a new campaign: the tour may have been asked for)
            ready = true;
            if (tutorial().status === 'new') set(startTutorial());
            show();
        },
        /** From the settings: the tour from the start. */
        start() {
            // (the points of a tour under way come back: a new one starts from 0)
            passed.clear();
            set(startTutorial());
            show();
        },
        onSelect: () => done('select'),
        onOrder: (type) => done(type),
    };
}
