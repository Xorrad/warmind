/**
 * @file The app, loaded by main.js once the user is logged in: map,
 * tasks, projects, units, daily settlement.
 *
 * The game is saved on the server (store.js). Each campaign has its own
 * map seed and options (setup.js), saved with it; without a campaign (a new
 * account, or after a reset), the new game menu opens first. Test sessions
 * (?session=...) stay in the browser and also accept a ?seed=... and the
 * seed controls of the top bar, which would wipe a real campaign. Demo
 * mode (demo-mode.js, on when its flag is in this browser's storage; no
 * longer in the settings) is a test session with sample tasks and a
 * campaign of its own, started without the menu.
 */

import { generateMap } from '/engine/mapgen.js';
import { ownedMap } from '/engine/units.js';
import { replaySteps } from '/engine/replay.js';
import { encircledUnits } from '/engine/encirclement.js';
import { ENCIRCLEMENT } from '/engine/config.js';
import { newMapOptions, mapOptionsOf, newCampaign } from '/engine/setup.js';
import { settleGame } from '/engine/turn.js';
import { createMapView } from './ui/map.js';
import { foreignRing } from '/engine/foreign.js';
import { riversOf } from '/engine/rivers.js';
import { settlementsOf } from '/engine/settlements.js';
import { createGameController } from './game.js';
import { createBattleDialog } from './ui/battle.js';
import { createDispatchDialog } from './ui/dispatch.js';
import { h } from './ui/dom.js';
import { createNotices } from './ui/notices.js';
import { currentUser } from './user.js';
import { logout, resetSave, deleteAccount } from './api.js';
import { renderVersion, renderPoints, setupPointsPopover, setupTopbarFold } from './ui/topbar.js';
import { renderTasks } from './ui/tasks.js';
import { setupViews } from './ui/views.js';
import { renderProjects } from './ui/projects.js';
import { setupTaskDrag } from './ui/drag.js';
import { createTaskDialog, createProjectDialog, createConfirmDialog, closeOnBackdrop } from './ui/modals.js';
import { createSettingsDialog } from './ui/settings.js';
import { setupButtonSounds, playDispatch, playMedal, playStack, playRefused } from './ui/sound.js';
import { createMusicPlayer } from './ui/music.js';
import { createRadio } from './ui/radio.js';
import { applyVision } from './colors.js';
import { prefs } from './prefs.js';
import { createNewGameDialog, randomSeed } from './ui/new-game.js';
import { store, session, demoMode, saveStatus, stopSaving } from './store.js';
import { prefix } from './session.js';
import { setDemo, resetDemo } from './demo-mode.js';
import { DEMO_CAMPAIGN } from '/engine/demo.js';
import { now as clockNow, canSkip, skipDays, skippedDays } from './clock.js';
import { createTask, updateTask, toggleDone, isDoneToday, dayKey } from '/engine/tasks.js';
import { estimateToday, completionGains } from '/engine/tick.js';
import { createProject, renameProject, deleteProject, tasksOf, moveTask, moveError, projectsCompleting } from '/engine/projects.js';
import { t, tn, locale, translateMessage, localName } from './i18n.js';
import { medalName } from './ui/medals.js';
import { createCeasefireDialog, renderCeasefireScreen } from './ui/ceasefire.js';
import { ceasefireDays, declareCeasefire, endCeasefire } from '/engine/ceasefire.js';
import { spendable, newTutorial, endTutorial } from '/engine/tutorial.js';
import { createTutorial } from './ui/tutorial.js';

const seedInput = /** @type {HTMLInputElement} */ (document.getElementById('seed'));
/** The generated map, and the same map with the campaign's current owners. */
let baseMap = null;
let map = null;
let mapCampaign = null;

/** The date screen of the top bar: it opens the ceasefire popup, and shows the ceasefire. */
const ceasefireScreen = document.querySelector('[data-ceasefire-open]');
const ceasefireButton = document.querySelector('[data-ceasefire-button]');

/** Recompute the displayed map when the campaign (owners) changed. */
function syncMap() {
    const { campaign } = store.get();
    if (!baseMap || campaign === mapCampaign) return false;
    const before = map;
    map = ownedMap(baseMap, campaign);
    mapCampaign = campaign;
    return before !== null && before.provinces.some((p, i) => p.owner !== map.provinces[i].owner);
}

const notify = createNotices(document.getElementById('notices'));

const view = createMapView(document.getElementById('map'), {
    onSelect: (province) => game.selectProvince(province),
    onUnitClick: (unitId, event) => game.selectUnit(unitId, event),
});

// The music, and the radio in the top bar that plays it
const music = createMusicPlayer();
createRadio(document.getElementById('radio'), music);
const game = createGameController({
    view,
    store,
    getMap: () => map,
    info: document.getElementById('province-info'),
    // The orders of the selected unit, shown in the province card
    actionBar: h('div', { class: 'unit-actions', role: 'group', 'aria-label': t('Unit orders') }),
    notify,
    battle: createBattleDialog(document.getElementById('battle-dialog')),
    // The onboarding tour (created further down, with the views) waits for
    // the player's units and orders
    onSelect: () => tutorial?.onSelect(),
    onOrder: (type) => tutorial?.onOrder(type),
});
/** @type {ReturnType<typeof createTutorial>|null} */
let tutorial = null;

/** Let the browser paint and handle input before going on (a new task, after a frame). */
const breathe = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
/** The latest load (an older one still running stops when it sees a newer one). */
let loading = 0;

/**
 * Show a map: the campaign's (`setup` null), or a new one for a new
 * campaign with these options. The page (top bar, tasks) shows first; the
 * map's lands, rivers and roads take a while (about a second) and are
 * worked out in steps, the browser free to paint and answer in between. A
 * new campaign starts once they are known (its units may stand in towns).
 * @param {object} options For generateMap().
 * @param {import('/engine/setup.js').Setup|null} [setup]
 */
async function load(options, setup = null) {
    const run = ++loading;
    seedInput.value = options.seed;
    if (session && !demoMode) {
        // Test sessions: keep the seed in the URL so a map can be shared
        const url = new URL(location.href);
        url.searchParams.set('seed', options.seed);
        history.replaceState(null, '', url);
    }

    baseMap = applyVision(generateMap(options), prefs.get().vision);
    // Seas, ranges and unnamed provinces named in the player's language
    for (const p of baseMap.provinces) p.name = localName(p.name);
    map = null;
    mapCampaign = null;
    game.reset();
    // Campaigns saved before turns were counted start counting today
    if (!setup && !store.get().campaign.startedOn) {
        store.update((s) => ({ ...s, campaign: { ...s.campaign, startedOn: dayKey(clockNow()) } }));
    }
    if (!setup) syncMap();
    renderAll();
    const mapEl = document.getElementById('map');
    // (the label is drawn by the style sheet, in the player's language)
    mapEl.style.setProperty('--drawing-label', JSON.stringify(t('Drawing the map…')));
    mapEl.classList.add('drawing');
    for (const step of [foreignRing, riversOf, settlementsOf]) {
        await breathe();
        if (run !== loading) return;
        step(baseMap);
    }
    await breathe();
    if (run !== loading) return;
    // Units and owners belong to a map: a new campaign for a new map
    if (setup) {
        store.update((s) => ({ ...s, campaign: newCampaign(baseMap, setup, dayKey(clockNow())) }));
        syncMap();
    }
    view.render(map);
    mapEl.classList.remove('drawing');
    settle();
    renderAll();
    game.refresh();
    // The campaign is on the map: the tour can start (or go on)
    tutorial.mapReady();
}

/** Go on with the saved campaign. */
const resume = () => load(mapOptionsOf(store.get().campaign));
/** Start a new campaign (it replaces the current one). */
const startCampaign = (seed, setup) => load(newMapOptions(seed, setup), setup);

/* ---------- Tasks ---------- */

const panels = {
    todo: document.getElementById('todo-list'),
    streaks: document.getElementById('streak-list'),
    completed: document.getElementById('completed-list'),
};
const pointsEl = document.getElementById('points');
setupPointsPopover(pointsEl);

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const setTasks = (fn) => store.update((s) => ({ ...s, tasks: fn(s.tasks) }));

const projectTitle = (id) => store.get().projects.find((p) => p.id === id)?.title;

// The list open in the task folder (on a phone: the list or the map on screen)
const views = setupViews(document.getElementById('app'));
tutorial = createTutorial({ store, views, game });
/** The list a task is in. */
const pageOf = (task) => (task.recurring ? 'streaks' : task.projectId ? 'projects' : 'todo');

const taskDialog = createTaskDialog(
    document.getElementById('task-dialog'),
    (fields, id) => {
        const now = clockNow();
        const before = id ? store.get().tasks.find((x) => x.id === id) : null;
        setTasks((tasks) =>
            id ? tasks.map((x) => (x.id === id ? updateTask(x, fields) : x)) : [...tasks, createTask(fields, { id: newId(), now })],
        );
        const to = fields.recurring ? null : (fields.projectId ?? null);
        const moved = before && (before.projectId ?? null) !== to;
        const heading = moved
            ? to
                ? t('Moved to {project}', { project: projectTitle(to) })
                : t('Moved to the todo list')
            : id
              ? t('Task updated')
              : to
                ? t('New task in {project}', { project: projectTitle(to) })
                : fields.recurring
                  ? t('New daily task')
                  : t('New task');
        notify(fields.title.trim(), 'info', heading);
        // A new task, or one moved to another list: show it there
        if (!id || moved || Boolean(before.recurring) !== Boolean(fields.recurring)) views.show(pageOf({ ...fields, projectId: to }));
    },
    () => store.get().projects,
);

/** Points a task brings if completed now (as shown on its badge). */
function gainOf(id) {
    if (!map) return 0;
    const now = clockNow();
    const { tasks, ceasefires } = store.get();
    return completionGains(tasks, { provincesOwned: provincesOwned(), now, ceasefires }).get(id) ?? 0;
}

const askConfirm = createConfirmDialog(document.getElementById('confirm-dialog'));

/* ---------- Projects ---------- */

const projectPanel = { list: document.getElementById('project-list'), medals: document.querySelector('[data-medal-case]') };

const projectDialog = createProjectDialog(
    document.getElementById('project-dialog'),
    (fields, id) => {
        store.update((s) => ({
            ...s,
            projects: id
                ? s.projects.map((p) => (p.id === id ? renameProject(p, fields) : p))
                : [...s.projects, createProject(fields, { id: newId(), now: clockNow() })],
        }));
        notify(fields.title.trim(), 'info', id ? t('Project updated') : t('New project'));
    },
    // Every medal differs from the others: those to win and those won
    () => [...store.get().projects.map((p) => p.medal), ...store.get().medals.map((m) => m.design)],
);

const projectCallbacks = {
    onAdd: () => projectDialog.open(),
    onEdit: (id) => projectDialog.open(store.get().projects.find((p) => p.id === id)),
    onAddTask: (id) => taskDialog.open(null, 'once', id),
    onDelete: (id) => {
        const { projects, tasks } = store.get();
        const project = projects.find((p) => p.id === id);
        if (!project) return;
        const count = tasksOf(id, tasks).length;
        askConfirm({
            title: t('Delete project'),
            message: [
                t('"{title}" and its medal will be deleted.', { title: project.title }),
                count && tn(count, 'Its task goes back to the task lists.', 'Its {n} tasks go back to the task lists.'),
            ]
                .filter(Boolean)
                .join(' '),
            confirm: t('Delete'),
            danger: true,
        }).then((yes) => {
            if (!yes) return;
            store.update((s) => ({ ...s, ...deleteProject(s, id) }));
            notify(project.title, 'info', t('Project deleted'));
        });
    },
};
document.querySelector('[data-add-project]').addEventListener('click', projectCallbacks.onAdd);

// Tasks dragged into a project, or out of it (onto the todo list)
setupTaskDrag(document.getElementById('sidebar'), {
    openList: views.show,
    check: (taskId, projectId) => {
        const task = store.get().tasks.find((x) => x.id === taskId);
        if (!task || (task.projectId ?? null) === projectId) return undefined;
        return moveError(task, projectId, store.get().projects, clockNow());
    },
    onMove: (taskId, projectId) => {
        const task = store.get().tasks.find((x) => x.id === taskId);
        setTasks((tasks) => moveTask(tasks, taskId, projectId, store.get().projects, clockNow()));
        playStack();
        notify(task.title, 'info', projectId ? t('Moved to {project}', { project: projectTitle(projectId) }) : t('Moved to the todo list'));
    },
    onRefused: (message) => {
        playRefused();
        notify(translateMessage(message), 'error', t('Cannot move it there'));
    },
});
// Every popup closes when clicking outside it (like Escape)
for (const dialog of document.querySelectorAll('dialog.modal')) closeOnBackdrop(dialog);

const taskCallbacks = {
    onToggle: (id) => {
        const before = store.get().tasks.find((x) => x.id === id);
        if (!before) return;
        const now = clockNow();
        const wasDone = before.recurring ? isDoneToday(before, now) : before.completedAt !== null;
        const gain = wasDone ? 0 : gainOf(id);
        setTasks((tasks) => tasks.map((x) => (x.id === id ? toggleDone(x, now) : x)));
        if (wasDone) notify(before.title, 'info', t('Marked as not done'));
        else
            notify(
                `${before.title}${gain > 0 ? ` (${t('+{n} AP', { n: gain })})` : ''}`,
                'success',
                before.recurring ? t('Done for today') : t('Task done'),
            );
    },
    onEdit: (id) => taskDialog.open(store.get().tasks.find((x) => x.id === id)),
    onDelete: (id) => {
        const task = store.get().tasks.find((x) => x.id === id);
        if (!task) return;
        askConfirm({
            title: t('Delete task'),
            message: t('"{title}" will be deleted for good.', { title: task.title }),
            confirm: t('Delete'),
            danger: true,
        }).then((yes) => {
            if (!yes) return;
            setTasks((tasks) => tasks.filter((x) => x.id !== id));
            notify(task.title, 'info', t('Task deleted'));
        });
    },
};

function provincesOwned() {
    const player = map.factions.find((f) => f.isPlayer);
    return map.provinces.filter((p) => p.owner === player.id).length;
}

const dispatch = createDispatchDialog(document.getElementById('dispatch-dialog'));

/** Settlement reports already shown on this page (by id). */
const shownNews = new Set();
let settling = false;

/**
 * Settle every day that ended: credit its points, let the enemy factions
 * play, give units their moves back (in this browser's time zone; test
 * sessions use their own clock). The change is saved like any other (if
 * another device settled first, the save conflicts and the page reloads
 * its version). Then show what happened.
 */
function settle() {
    if (!map || settling) return;
    settling = true;
    try {
        const { state, settlement, medals } = settleGame(store.get(), { now: clockNow(), map: baseMap });
        if (state !== store.get()) store.update(() => state);
        // Medals without a report (no day to settle): a notice each
        if (!settlement) {
            for (const m of medals)
                notify(
                    m.points ? t('For "{title}", and +{n} AP', { title: m.title, n: m.points }) : t('For "{title}"', { title: m.title }),
                    'success',
                    t('{medal} won', { medal: medalName(m.design) }),
                );
            if (medals.length) playMedal();
        }
        const items = settlement ? [{ id: state.ledger.settledThrough, ...settlement }] : [];
        const fresh = items.filter((n) => !shownNews.has(n.id));
        if (fresh.length && !document.getElementById('dispatch-dialog').open) {
            for (const n of fresh) shownNews.add(n.id);
            showNews(fresh);
        }
    } finally {
        settling = false;
    }
}

/**
 * The last report shown, kept (in this browser) to open it again: with the
 * campaign it is about (a new campaign has other provinces).
 */
const RECAP_KEY = `${prefix}last-recap.v1`;
const savedRecap = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(RECAP_KEY) ?? 'null');
        return saved && saved.campaign === store.get().campaign?.seed && Array.isArray(saved.items) ? saved.items : null;
    } catch {
        return null;
    }
};

// The button that opens it again, with the map's view buttons
const recapButton = document.createElement('button');
recapButton.type = 'button';
recapButton.className = 'map-terrain-toggle map-recap';
recapButton.title = t('Open the last daily report again');
recapButton.setAttribute('aria-label', t('Open the last daily report again'));
recapButton.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h8.5v11H4.5a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M11.5 5.5H14V12a1.5 1.5 0 0 1-2.5 1.1M5.2 5.5h4.2M5.2 8h4.2M5.2 10.5h2.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
recapButton.addEventListener('click', () => {
    const items = savedRecap();
    if (items && !document.getElementById('dispatch-dialog').open) showNews(items, { again: true });
});
document.querySelector('#map .map-zoom')?.prepend(recapButton);
/** Whether there is a report to open again. */
const renderRecapButton = () => (recapButton.disabled = !savedRecap());

/**
 * The "While you were away" report, then the replay of the attacks on the
 * map. Kept to open it again (`again`: it is being opened again).
 */
function showNews(items, { again = false } = {}) {
    if (!again) {
        try {
            localStorage.setItem(RECAP_KEY, JSON.stringify({ campaign: store.get().campaign?.seed, items }));
        } catch {
            // (full storage: it just cannot be opened again)
        }
        renderRecapButton();
    }
    const granted = items.flatMap((n) => n.granted);
    const reports = items.flatMap((n) => n.reports);
    const medals = items.flatMap((n) => n.medals ?? []);
    const recruits = items.flatMap((n) => n.recruits ?? []);
    const starved = items.flatMap((n) => n.starved ?? []);
    const events = reports.map((r) => ({
        province: r.province,
        from: [...new Set(r.attackers.map((o) => o.before.province))],
        captured: r.captured,
        color: map.factions[r.attackerFaction].color,
    }));
    playDispatch();
    if (medals.length && !again) setTimeout(playMedal, 600);
    dispatch.show(
        granted,
        reports,
        map,
        medals,
        async (focusId) => {
            await replay(items.map((n) => n.replay).filter(Boolean));
            view.highlight(events);
            if (focusId !== null) view.focus(focusId);
            // The summary stays until the next click (anywhere) or Escape
            const stop = (e) => {
                if (e.type === 'keydown' && e.key !== 'Escape') return;
                view.clearHighlight();
                document.removeEventListener('pointerdown', stop, true);
                document.removeEventListener('keydown', stop, true);
            };
            document.addEventListener('pointerdown', stop, true);
            document.addEventListener('keydown', stop, true);
        },
        recruits,
        starved,
    );
}

/**
 * Replay the settled days on the map from the state they started in, one
 * step after the other (replay.js): the orders of each enemy faction (its
 * units slide to where they went), each battle on its own (the map brings
 * it into view; the province takes its new colour), each day's end (the
 * player's new battalions announced). A click fast-forwards the current
 * step and goes on; Escape skips the rest. Clicks meanwhile only do that
 * (the map is not clicked through). The map is held meanwhile: the game's
 * own redraws wait, then the map shows the present again.
 * @param {import('/engine/replay.js').Replay[]} replays
 */
async function replay(replays) {
    const mapEl = document.getElementById('map');
    const player = map.factions.find((f) => f.isPlayer)?.id;
    const steps = replays.flatMap((r) => replaySteps(baseMap, r));
    const battles = steps.filter((s) => s.kind === 'battle').length;
    if (!steps.length) return;
    let current = null;
    let skipAll = false;
    const hint = document.createElement('p');
    hint.className = 'replay-hint';
    mapEl.append(hint);
    const onPointer = (e) => {
        e.preventDefault();
        e.stopPropagation();
        current?.finish();
    };
    const swallow = (e) => {
        e.preventDefault();
        e.stopPropagation();
    };
    const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        skipAll = true;
        current?.finish();
    };
    /** Animations as a step: over when they all are (or after `longest` ms at the latest). */
    const playing = (anims, longest) => {
        let timer;
        const finished = Promise.race([
            Promise.all(anims.map((a) => a.finished.catch(() => {}))),
            new Promise((resolve) => (timer = setTimeout(resolve, longest))),
        ]).then(() => clearTimeout(timer));
        return { finished, finish: () => anims.forEach((a) => a.finish()) };
    };
    // The map as it was
    const first = replays[0].start;
    let owners = first.owners;
    view.hold(true);
    view.clearHighlight();
    view.recolor(ownedMap(baseMap, first), { replay: true });
    view.renderUnits(first.units, { training: first.training ?? [], encircled: encircledUnits(first, baseMap), replay: true });
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('click', swallow, true);
    document.addEventListener('keydown', onKey, true);
    let fought = 0;
    try {
        for (const step of steps) {
            if (skipAll) break;
            const c = step.campaign;
            if (step.kind === 'battle') fought++;
            const skip = t('Click to skip, Escape to skip all');
            hint.textContent = battles ? `${t('Battle {n} of {total}', { n: Math.max(1, fought), total: battles })} · ${skip}` : skip;
            if (c.owners !== owners) {
                owners = c.owners;
                view.recolor(ownedMap(baseMap, c), { replay: true });
            }
            // Moves slide; a battle's units are placed, then it plays
            const motion = new Map(
                (step.kind === 'orders' ? step.actions : [])
                    .filter((a) => a.type === 'move' || a.type === 'relocate')
                    .map((a) => [a.unitId, [a.to]]),
            );
            const slides = view.renderUnits(c.units, {
                training: c.training ?? [],
                motion,
                encircled: encircledUnits(c, baseMap),
                replay: true,
            });
            if (step.kind === 'battle') {
                view.reveal(step.report.province);
                current = view.playBattle(step.report);
            } else if (step.kind === 'day-end') {
                const byProvince = new Map();
                for (const u of step.arrived.filter((x) => x.faction === player))
                    byProvince.set(u.province, (byProvince.get(u.province) ?? 0) + 1);
                const anims = [...byProvince].map(([id, n]) => view.announce(id, tn(n, '+{n} battalion', '+{n} battalions')));
                // Encircled units' losses (shown on the state before the day ended: those lost too)
                for (const s of step.starved)
                    anims.push(
                        view.announce(
                            s.province,
                            s.destroyed ? t('{unit} starved', { unit: localName(s.name) }) : `−${ENCIRCLEMENT.strengthLoss}%`,
                            'loss',
                        ),
                    );
                current = playing(anims, anims.length ? 1700 : 0);
            } else current = playing(slides, slides.length ? 900 : 0);
            await current.finished;
            // (a short pause after a battle, to tell them apart)
            if (!skipAll && step.kind === 'battle') await new Promise((resolve) => setTimeout(resolve, 250));
        }
    } finally {
        current = null;
        hint.remove();
        document.removeEventListener('pointerdown', onPointer, true);
        // (the click that follows the last pointerdown)
        setTimeout(() => document.removeEventListener('click', swallow, true), 0);
        document.removeEventListener('keydown', onKey, true);
        // The present again
        view.hold(false);
        view.recolor(map);
        game.refresh();
    }
}

const turnEl = document.querySelector('[data-campaign-turn]');
const campaignDateEl = document.querySelector('[data-campaign-date]');
/** Today's date and the campaign turn (turn 1 = the day it started), in the top bar. */
function renderDate(now) {
    const started = store.get().campaign?.startedOn;
    const days = started ? Math.round((new Date(`${dayKey(now)}T12:00`) - new Date(`${started}T12:00`)) / 86400000) : 0;
    turnEl.textContent = String(Math.max(0, days) + 1);
    campaignDateEl.dateTime = dayKey(now);
    campaignDateEl.textContent = now.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function renderAll() {
    renderRecapButton();
    const now = clockNow();
    renderDate(now);
    const { tasks, ledger, projects, medals, ceasefires, tutorial: tour } = store.get();
    renderCeasefireScreen(ceasefireScreen, ceasefires, now, ceasefireButton);
    if (!map) return;
    const context = { provincesOwned: provincesOwned(), now, ceasefires };
    const gains = completionGains(tasks, context);
    renderTasks(panels, tasks, now, gains, taskCallbacks, ceasefireDays(ceasefires));
    renderProjects(projectPanel, { projects, tasks, medals }, now, gains, projectCallbacks, taskCallbacks);
    // (less what the tour's orders cost: given back when it ends)
    renderPoints(pointsEl, spendable(ledger.balance, tour), estimateToday(tasks, context), {
        tasks,
        provincesOwned: context.provincesOwned,
        // (a project's tasks count for nothing in the day: the project pays)
        completedToday: tasks.filter((x) => !x.projectId && isDoneToday(x, now)).length,
        projects: projectsCompleting(projects, tasks, now),
    });
}

store.subscribe(() => {
    if (syncMap()) view.recolor(map);
    renderAll();
    game.refresh();
});
// Due dates, streaks and day changes depend on the clock: check every minute
setInterval(() => {
    settle();
    renderAll();
}, 60 * 1000);

setupButtonSounds(document);

// On a phone, the date and the radio fold away (remembered here)
setupTopbarFold(document.getElementById('app'), document.querySelector('[data-topbar-fold]'));

/**
 * Reload in or out of demo mode, after turning it on or off (or resetting
 * it): without a test session or seed in the URL, which would win over it.
 */
function reloadForDemo() {
    const url = new URL(location.href);
    for (const name of ['session', 'seed', 'reset']) url.searchParams.delete(name);
    location.replace(url);
}
/** Turn demo mode on or off (the real game is kept as it is, on the server). */
const switchDemo = (on) => {
    setDemo(localStorage, currentUser().id, on);
    reloadForDemo();
};
/** Start the demo over: sample data and a new campaign again. */
const restartDemo = () => {
    // (the demo's data is not written again before the page leaves)
    if (demoMode) stopSaving();
    resetDemo(localStorage, currentUser().id);
    setDemo(localStorage, currentUser().id, true);
    reloadForDemo();
};

// Test session indicator, with links to reset or leave it
if (session) {
    const badge = document.getElementById('session-badge');
    badge.querySelector('[data-session-name]').textContent = demoMode ? '' : session;
    if (demoMode) badge.querySelector('[data-session-label]').textContent = t('Demo mode');
    badge.classList.toggle('demo', demoMode);
    const link = (fn) => {
        const url = new URL(location.href);
        fn(url.searchParams);
        return url.pathname + url.search;
    };
    badge.querySelector('[data-session-reset]').addEventListener('click', (e) => {
        e.preventDefault();
        if (demoMode) restartDemo();
        else location.href = link((p) => p.set('reset', ''));
    });
    badge.querySelector('[data-session-exit]').addEventListener('click', (e) => {
        e.preventDefault();
        if (demoMode) switchDemo(false);
        else location.href = link((p) => p.delete('session'));
    });
    // Time skipping: settle the day, let the enemies play, show the dispatch
    const dateEl = badge.querySelector('[data-session-date]');
    const showDate = () => {
        const days = skippedDays();
        dateEl.textContent = `${clockNow().toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}${days ? ` (+${t('{n} d', { n: days })})` : ''}`;
        dateEl.title = days
            ? tn(days, 'Clock moved {n} day ahead of real time', 'Clock moved {n} days ahead of real time')
            : t('Real date');
    };
    const skip = badge.querySelector('[data-session-skip]');
    skip.hidden = !canSkip;
    skip.addEventListener('click', () => {
        skipDays(1);
        showDate();
        settle();
        renderAll();
        game.refresh();
    });
    showDate();
    badge.hidden = false;
}

for (const button of document.querySelectorAll('[data-add]')) {
    button.addEventListener('click', () => taskDialog.open(null, button.dataset.add));
}

// (test sessions: a new campaign with the same options on another map)
const regenerate = (seed) => startCampaign(seed, store.get().campaign?.setup ?? {});
document.getElementById('regenerate').addEventListener('click', () => regenerate(seedInput.value.trim() || 'warmind'));
document.getElementById('random').addEventListener('click', () => regenerate(randomSeed()));
seedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') regenerate(seedInput.value.trim() || 'warmind');
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) game.clear();
});

renderVersion(document.getElementById('version'));

// Logged-in user and logout
document.querySelector('[data-user-name]').textContent = currentUser().username;
document.querySelector('[data-logout]').addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    await logout().catch(() => {});
    location.replace('/login/');
});
// Save indicator next to the user name
const saveEl = document.querySelector('[data-save-status]');
const SAVE_LABELS = {
    saved: [t('Saved'), t('Your game is saved on the server.')],
    saving: [t('Saving…'), t('Saving your game.')],
    offline: [t('Offline'), t('Could not reach the server: your changes are kept and will be saved when it is back.')],
    conflict: [t('Reloading…'), t('Your game was saved from another device: loading that version.')],
    local: [t('Test session'), t('Test sessions are kept in this browser only.')],
    demo: [t('Demo'), t('Demo mode: sample data kept in this browser only. Your own game is not touched.')],
};
saveStatus.subscribe((s) => {
    const [label, title] = SAVE_LABELS[s];
    saveEl.textContent = label;
    saveEl.title = title;
    saveEl.dataset.state = s;
});

// Seed controls: test sessions only (they would start a new campaign); the
// demo mode only has its bar (its badge and Skip day)
for (const el of document.querySelectorAll('[data-dev-only]')) el.hidden = !session;
for (const el of document.querySelectorAll('.dev-controls')) el.hidden ||= demoMode;

/* ---------- Settings and new games ---------- */

// (the ledger is new then: a new account, or after a reset)
const newGame = createNewGameDialog(document.getElementById('new-game-dialog'), (seed, setup, { tutorial: withTour }) => {
    // (the tour starts once the campaign is on the map)
    store.update((s) => ({
        ...s,
        ledger: { ...s.ledger, balance: setup.points },
        tutorial: withTour ? newTutorial() : endTutorial(),
    }));
    startCampaign(seed, setup);
});

const settings = createSettingsDialog(
    document.getElementById('settings-dialog'),
    {
        async onReset() {
            const yes = await askConfirm({
                title: t('Reset account'),
                message: t('Your tasks, points and campaign will be wiped for good, and you will set up a new game.'),
                confirm: t('Reset'),
                danger: true,
            });
            if (!yes) return;
            try {
                if (!session) await resetSave();
            } catch (err) {
                notify(err.message, 'error', t('Could not reset'));
                return;
            }
            stopSaving();
            // Start again from nothing: the new game menu opens
            const url = new URL(location.href);
            url.searchParams.delete('seed');
            location.replace(url);
        },
        async onDelete(password) {
            if (!password) throw new Error(t('Type your password.'));
            await deleteAccount(password);
            stopSaving();
            location.replace('/login/');
        },
        onTutorial: () => tutorial.start(),
        onVision() {
            if (!baseMap) return;
            // (the displayed map shares the factions: recoloured with them)
            applyVision(baseMap, prefs.get().vision);
            // (while the map is drawn, the drawing takes the new colours)
            if (!map || document.getElementById('map').classList.contains('drawing')) return;
            view.recolor(map);
            game.refresh();
        },
    },
    music,
);
document.querySelector('[data-settings-open]').addEventListener('click', () => settings.open());

// Ceasefires: the date screen opens them
const ceasefire = createCeasefireDialog(document.getElementById('ceasefire-dialog'), {
    get: () => store.get().ceasefires,
    now: clockNow,
    onDeclare(dates) {
        store.update((s) => ({ ...s, ...declareCeasefire(s, dates, clockNow()) }));
        const when = new Date(`${dates.from}T12:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
        notify(
            dates.from === dayKey(clockNow())
                ? t('The war stops today. Enjoy the rest.')
                : t('The war stops on {date}. Enjoy the rest.', { date: when }),
            'info',
            t('Ceasefire declared'),
        );
    },
    onEnd() {
        store.update((s) => ({ ...s, ...endCeasefire(s, clockNow()) }));
    },
});
ceasefireScreen.addEventListener('click', () => ceasefire.open());
ceasefireButton.addEventListener('click', () => ceasefire.open());

// The saved campaign; none (a new account, or after a reset): the new game
// menu (in demo mode: the demo's campaign, at once). Test sessions may name
// a seed (?seed=): a campaign on it.
const saved = store.get().campaign;
const urlSeed = session && !demoMode ? new URLSearchParams(location.search).get('seed') : null;
if (saved && (!urlSeed || urlSeed === saved.seed)) resume();
else if (urlSeed) startCampaign(urlSeed, saved?.setup ?? {});
else if (demoMode) startCampaign(DEMO_CAMPAIGN.seed, DEMO_CAMPAIGN.setup);
else newGame.open({ required: true, seed: randomSeed() });
