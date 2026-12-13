/**
 * @file Map interaction: selecting provinces and units, the info card, the
 * action bar and unit actions.
 *
 * Selection:
 *  - click a unit to select it alone (also when it was part of a group);
 *    click the only selected unit again to deselect it;
 *  - shift+click adds one of your units to the selection;
 *  - ctrl+click (⌘ on macOS) removes a unit from the selection.
 *
 * With units of yours selected, provinces they can move to are outlined in
 * dashed ink and the ones they can attack in red (with the odds); clicking a
 * dashed one
 * moves every selected unit that can go there, a red one opens the battle
 * popup with the selected units next to it ticked. The Move and Attack
 * buttons narrow the highlights to one kind. Every action goes through the
 * engine's validateAction() and spends action points from the ledger.
 */

import { TERRAINS, UNITS, ACTION_COSTS, RECRUIT, ENCIRCLEMENT } from '/engine/config.js';
import { validateAction, applyAction, moveTargets, attackTargets, attackCost, attackCostFor, possibleAttackers } from '/engine/actions.js';
import { unitsIn, movesLeft, battalionCount, echelonOf } from '/engine/units.js';
import { battleForces, winChance } from '/engine/combat.js';
import { relocateTargets } from '/engine/roads.js';
import { encircledUnits } from '/engine/encirclement.js';
import { renderActionBar } from './ui/actions.js';
import { h } from './ui/dom.js';
import { t, tn, translateMessage, localName } from './i18n.js';
import { isCeasefireDay } from '/engine/ceasefire.js';
import { recruitProvinces, recruitCost, isDrilling } from '/engine/recruit.js';
import { dayKey } from '/engine/tasks.js';
import { now } from './clock.js';
import { tourOrder as tourOrderOf, spendOnTour, spendable } from '/engine/tutorial.js';
import { playSelect, playMove, playStack, playResupply, playRefused, playBattle, playKey } from './ui/sound.js';

/** Same number for the same text (FNV-1a). */
function hashText(text) {
    let x = 2166136261;
    for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 16777619);
    return x >>> 0;
}

/**
 * Fictional latitude and longitude of a province, for the province card:
 * the map covers about 12° of latitude and 20° of longitude somewhere in
 * the northern and eastern hemispheres, placed by the map seed.
 * @returns {string} Like "51°24′ N · 23°10′ E".
 */
export function coordinates(map, p) {
    const seed = hashText(map.seed);
    const north = 44 + (seed % 9) + 12 * (1 - p.center[1] / map.height);
    const east = 8 + ((seed >>> 8) % 25) + 20 * (p.center[0] / map.width);
    const dms = (deg) => `${Math.floor(deg)}°${String(Math.floor((deg % 1) * 60)).padStart(2, '0')}′`;
    return `${dms(north)} N · ${dms(east)} E`;
}

/**
 * @param {{
 *   view: ReturnType<typeof import('./ui/map.js').createMapView>,
 *   store: typeof import('./store.js').store,
 *   getMap: () => import('/engine/mapgen.js').GameMap|null,
 *   info: HTMLElement,
 *   actionBar: HTMLElement,
 *   notify: ReturnType<typeof import('./ui/notices.js').createNotices>,
 *   battle: ReturnType<typeof import('./ui/battle.js').createBattleDialog>,
 *   onSelect?: () => void,
 *   onOrder?: (type: string) => void,
 * }} deps onSelect: one of the player's units was selected; onOrder: an
 *   order was given (its action type). Both for the onboarding tour.
 */
export function createGameController({ view, store, getMap, info, actionBar, notify, battle, onSelect, onOrder }) {
    /**
     * Selected unit ids (the first one is the "primary": its province is
     * shown in the info card), and what the highlights show: 'orders' (moves
     * and attacks), 'move', 'attack', or 'stack' (pick the other unit).
     * Several units can only be selected when they are all the player's.
     * @type {number[]}
     */
    let selection = [];
    let mode = null;
    let province = null;

    const campaign = () => store.get().campaign;
    const player = () => getMap().factions.find((f) => f.isPlayer);
    const unitById = (id) => campaign()?.units.find((u) => u.id === id) ?? null;
    /** Whether today is a ceasefire day: no attacks. */
    const ceasefire = () => isCeasefireDay(store.get().ceasefires, dayKey(now()));
    // (the points of the tour's orders are not there: engine/tutorial.js)
    const actor = () => ({
        faction: player().id,
        balance: spendable(store.get().ledger.balance, store.get().tutorial),
        ceasefire: ceasefire(),
    });
    const isOwn = (unit) => unit?.faction === player().id;
    /** The selected units that still exist. */
    const selectedUnits = () => selection.map(unitById).filter(Boolean);
    const ownSelection = () => selectedUnits().filter(isOwn);
    /**
     * Whether an order of this kind is the one the tour asks for: it costs
     * its points, given back when the tour ends, and is lent them if short.
     */
    const tour = (type) => tourOrderOf(store.get().tutorial) === type;

    /**
     * Whether the player can give an order of this kind now (the tour asks
     * for one only then): select (a unit of theirs), move or attack (a unit
     * with its move left, and a province to go to; no attack in a ceasefire).
     * @param {'select'|'move'|'attack'} kind
     */
    function canOrder(kind) {
        const map = getMap();
        const c = campaign();
        if (!map || !c) return false;
        const own = c.units.filter(isOwn);
        if (kind === 'select') return own.length > 0;
        if (kind === 'attack' && ceasefire()) return false;
        const targets = kind === 'move' ? moveTargets : attackTargets;
        return own.some((u) => movesLeft(u) > 0 && targets(c, map, u.id).length > 0);
    }

    /* ---------- Messages ---------- */

    /** A notice on the map (top left), titled "Orders" for the unit actions. */
    function say(message, kind = 'info') {
        notify(message, kind, kind === 'error' ? t('Order refused') : t('Orders'));
    }

    /* ---------- Targets of the selection ---------- */

    /** Provinces the selection can move to: which units can go and the total cost. */
    function groupMoves(units) {
        const byProvince = new Map();
        for (const u of units) {
            for (const target of moveTargets(campaign(), getMap(), u.id)) {
                const entry = byProvince.get(target.province) ?? { province: target.province, units: [], cost: 0 };
                entry.units.push(u.id);
                entry.cost += target.cost;
                byProvince.set(target.province, entry);
            }
        }
        return [...byProvince.values()];
    }

    /** Provinces the selection can relocate to by road, with the units that can and their way there. */
    function groupRelocates(units) {
        const byProvince = new Map();
        for (const u of units) {
            for (const { province: id, path } of relocateTargets(campaign(), getMap(), u.id)) {
                const entry = byProvince.get(id) ?? { province: id, units: [], paths: new Map() };
                entry.units.push(u.id);
                entry.paths.set(u.id, path);
                byProvince.set(id, entry);
            }
        }
        return [...byProvince.values()];
    }

    /** Provinces the selection can attack, with the selected units next to each. */
    function groupAttacks(units) {
        const byProvince = new Map();
        for (const u of units) {
            for (const id of attackTargets(campaign(), getMap(), u.id)) byProvince.set(id, [...(byProvince.get(id) ?? []), u.id]);
        }
        return [...byProvince].map(([provinceId, ids]) => ({ province: provinceId, units: ids }));
    }

    /* ---------- Actions ---------- */

    /** What each action of the selection would do right now. */
    function actionStates(units) {
        const c = campaign();
        const map = getMap();
        const { balance } = actor();
        const primary = units[0];
        const check = (action) => {
            const v = validateAction(c, map, actor(), action);
            return {
                ok: v.ok,
                cost: v.cost !== undefined ? String(v.cost) : undefined,
                reason: v.ok ? undefined : translateMessage(v.reason),
            };
        };

        const rested = units.some((u) => movesLeft(u) > 0);
        const tired =
            units.length > 1
                ? t('The selected units have already moved today.')
                : t('{unit} has already moved today.', { unit: localName(primary.name) });
        const needs = (cost) => t('Needs {cost} AP, you have {balance}.', { cost, balance });
        const moves = groupMoves(units);
        const costs = [...new Set(moves.map((m) => m.cost))].sort((a, b) => a - b);
        const move = !rested
            ? { ok: false, reason: tired }
            : moves.length
              ? {
                    ok: tour('move') || costs[0] <= balance,
                    cost: costs.length > 1 ? `${costs[0]}–${costs.at(-1)}` : String(costs[0]),
                    reason: needs(costs[0]),
                }
              : { ok: false, reason: t('No province of yours next to the selection.') };

        const relocateCost = ACTION_COSTS.relocate;
        const relocates = groupRelocates(units);
        const relocate = !rested
            ? { ok: false, reason: tired }
            : relocates.length
              ? { ok: relocateCost <= balance, cost: String(relocateCost), reason: needs(relocateCost) }
              : { ok: false, reason: t('No medium road or highway of yours leads further from here.') };

        const attack = ceasefire()
            ? { ok: false, reason: t('No attacks during the ceasefire.') }
            : !rested
              ? { ok: false, reason: tired }
              : groupAttacks(units).length
                ? { ok: tour('attack') || balance >= attackCost(1), cost: String(attackCost(1)), reason: needs(attackCost(1)) }
                : { ok: false, reason: t('No enemy province next to the selection.') };

        const toStrengthen = units.filter((u) => u.strength < UNITS.maxStrength);
        const strengthenCost = toStrengthen.length * ACTION_COSTS.strengthen;
        const strengthen = !toStrengthen.length
            ? {
                  ok: false,
                  reason: units.length > 1 ? t('The selected units are fully equipped.') : t('The unit is already fully equipped.'),
              }
            : { ok: strengthenCost <= balance, cost: String(strengthenCost), reason: needs(strengthenCost) };

        let stack;
        if (units.length > 1) {
            const together = units.filter((u) => u.province === primary.province);
            const count = together.reduce((n, u) => n + battalionCount(u), 0);
            const cost = (together.length - 1) * ACTION_COSTS.stack;
            stack =
                together.length < 2
                    ? {
                          ok: false,
                          reason: t('Select units standing in {province} to stack them.', {
                              province: map.provinces[primary.province].name,
                          }),
                      }
                    : count > UNITS.maxBattalions
                      ? { ok: false, reason: t('A group cannot hold more than {n} battalions.', { n: UNITS.maxBattalions }) }
                      : { ok: cost <= balance, cost: String(cost), reason: needs(cost) };
        } else {
            const others = unitsIn(c, primary.province).filter((u) => u.id !== primary.id && u.faction === primary.faction);
            const checks = others.map((o) => check({ type: 'stack', unitId: primary.id, otherId: o.id }));
            stack = others.length
                ? (checks.find((m) => m.ok) ?? checks[0])
                : { ok: false, reason: t('No other unit of yours in this province.') };
        }

        const split =
            units.length > 1 ? { ok: false, reason: t('Select a single unit to split it.') } : check({ type: 'split', unitId: primary.id });
        return { move, relocate, attack, strengthen, stack, split };
    }

    /**
     * Validate, apply and pay for an action.
     * @param {object} action
     * @returns {number|false} The cost paid, or false (the reason is shown).
     */
    function run(action) {
        const map = getMap();
        // The tour's order: counted on the tour (and lent when short), not
        // taken from the ledger, so it comes back when the tour ends
        const toured = tour(action.type);
        const v = validateAction(campaign(), map, toured ? { ...actor(), balance: Infinity } : actor(), action);
        if (!v.ok) {
            playRefused();
            say(translateMessage(v.reason), 'error');
            return false;
        }
        store.update((s) => ({
            ...s,
            campaign: applyAction(s.campaign, action, map),
            ...(toured ? { tutorial: spendOnTour(s.tutorial, v.cost) } : { ledger: { ...s.ledger, balance: s.ledger.balance - v.cost } }),
        }));
        onOrder?.(action.type);
        return v.cost;
    }

    /** Run several actions in a row (stops at the first refused one) and report once. */
    function runAll(actions, message) {
        let spent = 0;
        let done = 0;
        // (no redraw for each saved order: the caller redraws once, with the moves)
        quiet = true;
        try {
            for (const action of actions) {
                const cost = run(action);
                if (cost === false) break;
                spent += cost;
                done++;
            }
        } finally {
            quiet = false;
        }
        if (done) {
            ({ move: playMove, relocate: playMove, strengthen: playResupply, stack: playStack, split: playStack })[actions[0].type]?.();
            say(`${message(done)} (−${spent} AP)`, 'success');
        }
        return done;
    }

    /**
     * Open the battle popup for an attack on a province, with `ticked` units
     * pre-selected; every other unit of the player next to it can be added.
     */
    function openAttack(target, ticked) {
        const map = getMap();
        const c = campaign();
        const candidates = possibleAttackers(c, map, player().id, target.id).sort((a, b) => {
            const rank = (u) => (ticked.includes(u.id) ? ticked.indexOf(u.id) : ticked.length + u.id);
            return rank(a) - rank(b);
        });
        const evaluate = (ids) => {
            const forces = battleForces(c, map, ids, target.id);
            return { forces, chance: winChance(forces.attackPower, forces.defensePower), cost: attackCostFor(c, map, ids, target.id) };
        };
        // (the tour's attack is lent the points it lacks)
        const balance = tour('attack') ? Infinity : actor().balance;
        battle.open({ map, province: target, candidates, selected: ticked, balance, evaluate }, (ids) => {
            const cost = run({ type: 'attack', unitIds: ids, to: target.id });
            if (cost === false) {
                battle.close();
            } else {
                const r = campaign().log.at(-1);
                playBattle(r.captured ? 'captured' : r.winner === 'attacker' ? 'held' : 'repelled');
                if (r.captured) say(t('{province} captured (−{cost} AP)', { province: target.name, cost }), 'success');
                else
                    say(
                        r.winner === 'attacker'
                            ? t('{province} held despite the victory (−{cost} AP)', { province: target.name, cost })
                            : t('Attack on {province} repelled (−{cost} AP)', { province: target.name, cost }),
                        'error',
                    );
                battle.showResult(r, map);
                // Once the report is closed, the battle plays on the map
                battle.onClose(() => {
                    view.reveal(r.province);
                    view.playBattle(r);
                });
            }
            refresh();
        });
    }

    /**
     * Remove the province outline the map draws on click. The map reports
     * it as a deselection, which would reset the current selection: keep it.
     */
    function clearOutline() {
        const keep = [selection, mode, province];
        view.select(null);
        [selection, mode, province] = keep;
    }

    const showsMoves = () => mode === 'orders' || mode === 'move';
    const showsAttacks = () => mode === 'orders' || mode === 'attack';

    function onAction(type) {
        const units = ownSelection();
        if (!units.length) return;
        const [primary] = units;
        switch (type) {
            case 'move':
            case 'relocate':
            case 'attack':
                playKey();
                mode = mode === type ? 'orders' : type;
                break;
            case 'strengthen': {
                const todo = units.filter((u) => u.strength < UNITS.maxStrength);
                const done = runAll(
                    todo.map((u) => ({ type, unitId: u.id })),
                    (n) => (n === 1 ? t('{unit} resupplied', { unit: localName(todo[0].name) }) : t('{n} units resupplied', { n })),
                );
                refresh();
                // Each resupplied counter swells, its gain rising above it
                for (const u of todo.slice(0, done)) {
                    const gain = (unitById(u.id)?.strength ?? u.strength) - u.strength;
                    view.pulse(u.id, gain > 0 ? `+${gain}%` : '');
                }
                return;
            }
            case 'split':
                runAll([{ type, unitId: primary.id }], () =>
                    t('{unit} split into {units}', {
                        unit: localName(primary.name),
                        units: primary.members.map((m) => localName(m.name)).join(', '),
                    }),
                );
                break;
            case 'stack': {
                if (units.length > 1) {
                    // One group of them all
                    const others = units.filter((u) => u !== primary && u.province === primary.province);
                    if (
                        runAll([{ type, unitId: primary.id, otherIds: others.map((o) => o.id) }], () =>
                            tn(others.length, '{n} unit stacked with {unit}', '{n} units stacked with {unit}', {
                                unit: localName(primary.name),
                            }),
                        )
                    ) {
                        selection = [primary.id];
                    }
                    mode = 'orders';
                    break;
                }
                const others = unitsIn(campaign(), primary.province).filter((u) => u.id !== primary.id && u.faction === primary.faction);
                if (others.length === 1) {
                    runAll([{ type, unitId: primary.id, otherId: others[0].id }], () =>
                        t('{other} stacked with {unit}', { other: localName(others[0].name), unit: localName(primary.name) }),
                    );
                    mode = 'orders';
                } else {
                    mode = mode === 'stack' ? 'orders' : 'stack';
                    if (mode === 'stack') say(t('Click the unit to stack with {unit}.', { unit: localName(primary.name) }));
                }
                break;
            }
            default:
                say(t('{order} is not available yet.', { order: type }), 'error');
        }
        refresh();
    }

    /* ---------- Selection ---------- */

    /**
     * Unit clicks (on the map or in the info card).
     * @param {number} id
     * @param {{ shiftKey?: boolean, ctrlKey?: boolean, metaKey?: boolean }} [modifiers]
     */
    function selectUnit(id, { shiftKey = false, ctrlKey = false, metaKey = false } = {}) {
        const unit = unitById(id);
        if (!unit) return;
        const own = ownSelection();

        // Second step of a stack: the clicked unit joins the primary one
        if (mode === 'stack' && own.length && id !== own[0].id) {
            if (
                runAll([{ type: 'stack', unitId: own[0].id, otherId: id }], () =>
                    t('{other} stacked with {unit}', { other: localName(unit.name), unit: localName(own[0].name) }),
                )
            )
                mode = 'orders';
            refresh();
            return;
        }

        // Ctrl / ⌘ + click: take the unit out of the selection
        if (ctrlKey || metaKey) {
            selection = selection.filter((s) => s !== id);
            if (!selection.length) mode = null;
            refresh();
            return;
        }

        // Shift + click: add one of your units to the selection
        if (shiftKey) {
            if (!isOwn(unit)) {
                playRefused();
                say(t('Only your own units can be selected together.'), 'error');
                return;
            }
            playSelect();
            clearOutline();
            selection = [...(own.length === selection.length ? selection : []).filter((s) => s !== id), id];
            province ??= unit.province;
            mode ??= 'orders';
            refresh();
            onSelect?.();
            return;
        }

        // Clicking an enemy counter in a province the selection can attack
        if (own.length && !isOwn(unit) && showsAttacks()) {
            const attack = groupAttacks(own).find((a) => a.province === unit.province);
            if (attack) {
                openAttack(getMap().provinces[unit.province], attack.units);
                return;
            }
        }

        // Clicking the only selected unit again deselects it
        if (selection.length === 1 && selection[0] === id) {
            selection = [];
            mode = null;
            refresh();
            return;
        }

        playSelect();
        clearOutline();
        selection = [id];
        province = unit.province;
        mode = isOwn(unit) ? 'orders' : null;
        refresh();
        if (isOwn(unit)) onSelect?.();
    }

    /**
     * Province clicks: a dashed target moves the selection there, a red one
     * opens the battle popup, anything else selects the province.
     */
    function selectProvince(p) {
        const own = ownSelection();
        if (p && own.length) {
            if (showsMoves()) {
                const move = groupMoves(own).find((m) => m.province === p.id);
                if (move) {
                    clearOutline();
                    const done = runAll(
                        move.units.map((id) => ({ type: 'move', unitId: id, to: p.id })),
                        (n) =>
                            n === 1
                                ? t('{unit} moved to {province}', { unit: localName(unitById(move.units[0]).name), province: p.name })
                                : t('{n} units moved to {province}', { n, province: p.name }),
                    );
                    refresh({ motion: new Map(move.units.slice(0, done).map((id) => [id, [p.id]])) });
                    return;
                }
            }
            if (mode === 'relocate') {
                const trip = groupRelocates(own).find((m) => m.province === p.id);
                if (trip) {
                    clearOutline();
                    const name = localName(unitById(trip.units[0]).name);
                    const done = runAll(
                        trip.units.map((id) => ({ type: 'relocate', unitId: id, to: p.id })),
                        (n) =>
                            n === 1
                                ? t('{unit} relocated to {province} by road', { unit: name, province: p.name })
                                : t('{n} units relocated to {province} by road', { n, province: p.name }),
                    );
                    mode = 'orders';
                    refresh({ motion: new Map(trip.units.slice(0, done).map((id) => [id, trip.paths.get(id)])) });
                    return;
                }
            }
            if (showsAttacks()) {
                const attack = groupAttacks(own).find((a) => a.province === p.id);
                if (attack) {
                    clearOutline();
                    openAttack(p, attack.units);
                    refresh();
                    return;
                }
            }
        }
        province = p?.id ?? null;
        // Keep the selection when clicking the province the primary unit stands in
        if (p === null || !selectedUnits().length || selectedUnits()[0].province !== p.id) {
            selection = [];
            mode = null;
        }
        refresh();
    }

    /** Escape: leave a narrowed mode, then drop the selection, then the province. */
    function clear() {
        if (mode === 'stack' || mode === 'move' || mode === 'relocate' || mode === 'attack') mode = 'orders';
        else if (selection.length) {
            selection = [];
            mode = null;
        } else {
            view.select(null);
            return;
        }
        refresh();
    }

    /* ---------- Rendering ---------- */

    /** While orders run (runAll): the redraws wait for the one after them. */
    let quiet = false;

    /** Redraw; units in `motion` slide along their way (see map.js renderUnits). */
    function refresh({ motion } = {}) {
        if (quiet) return;
        const map = getMap();
        const c = campaign();
        if (!map || !c) return;
        selection = selectedUnits().map((u) => u.id);
        if (!selection.length) mode = null;
        const units = selectedUnits();
        const primary = units[0] ?? null;
        const own = units.length > 0 && units.every(isOwn);

        const candidates =
            mode === 'stack' && primary
                ? unitsIn(c, primary.province)
                      .filter((u) => u.id !== primary.id && u.faction === primary.faction)
                      .map((u) => u.id)
                : [];
        const encircled = encircledUnits(c, getMap());
        view.renderUnits(c.units, { selectedIds: selection, candidates, training: c.training ?? [], motion, encircled });

        const { balance } = actor();
        const targets = [];
        if (own && showsMoves()) {
            for (const m of groupMoves(units))
                targets.push({
                    province: m.province,
                    kind: 'move',
                    label: t('{n} AP', { n: m.cost }),
                    affordable: tour('move') || m.cost <= balance,
                    from: [...new Set(m.units.map((id) => unitById(id).province))],
                    color: map.factions[primary.faction].color,
                });
        }
        if (own && showsAttacks()) {
            for (const a of groupAttacks(units)) {
                const f = battleForces(c, map, a.units, a.province);
                const label = `⚔ ${Math.round(winChance(f.attackPower, f.defensePower) * 100)}%`;
                targets.push({
                    province: a.province,
                    kind: 'attack',
                    label,
                    affordable: tour('attack') || attackCostFor(c, map, a.units, a.province) <= balance,
                    // (for the arrows shown while the pointer is over it)
                    from: [...new Set(a.units.map((id) => unitById(id).province))],
                    color: map.factions[primary.faction].color,
                });
            }
        }
        if (own && mode === 'relocate') {
            for (const r of groupRelocates(units))
                targets.push({
                    province: r.province,
                    kind: 'relocate',
                    label: t('{n} AP', { n: r.units.length * ACTION_COSTS.relocate }),
                    affordable: r.units.length * ACTION_COSTS.relocate <= balance,
                    from: [...new Set(r.units.map((id) => unitById(id).province))],
                    color: map.factions[primary.faction].color,
                });
        }
        view.showTargets(targets);

        const hints = {
            orders: t('Dashed: move there. Red: attack. Shift+click to add units, ctrl+click to remove.'),
            move: t('Click a dashed province to move there.'),
            relocate: t('Click a dotted province to relocate there by road: up to 3 provinces on medium roads, 5 on highways.'),
            attack: t('Click a red province to attack it.'),
            stack: t('Click the unit to stack with.'),
        };
        renderActionBar(
            actionBar,
            {
                unit: primary,
                label: units.length > 1 ? t('{n} units selected', { n: units.length }) : localName(primary?.name),
                own,
                states: own ? actionStates(units) : {},
                mode,
                hint:
                    primary && !own
                        ? t('This unit belongs to the {faction}.', { faction: t(map.factions[primary.faction].name) })
                        : hints[mode],
            },
            onAction,
        );
        renderInfo(primary);
    }

    /** The card in the top left: the province of the primary unit (or the selected province) and its units. */
    function renderInfo(primary) {
        const map = getMap();
        const p = primary ? map.provinces[primary.province] : province !== null ? map.provinces[province] : null;
        if (!p) {
            info.hidden = true;
            return;
        }
        const swatch = (color) => h('span', { class: 'swatch', style: `background:${color}` });
        const names = (ids) => ids.map((n) => map.provinces[n].name).join(', ');
        const terrain = TERRAINS[p.terrain];
        const rows = [];
        // (maps from before cultures have none)
        const culture = map.cultures?.[p.culture];
        const cultureRow = culture ? [[t('Culture'), [culture.name]]] : [];
        if (p.owner === -1) {
            rows.push([t('Terrain'), [swatch(terrain.color), t('{terrain} (impassable)', { terrain: t(terrain.label) })]], ...cultureRow, [
                t('Borders'),
                [names(p.borders)],
            ]);
        } else {
            const owner = map.factions[p.owner];
            rows.push(
                [t('Owner'), [swatch(owner.color), t(owner.name)]],
                [t('Terrain'), [swatch(terrain.color), t(terrain.label)]],
                ...cultureRow,
                [t('Neighbours'), [names(p.neighbours)]],
            );
        }
        const here = unitsIn(campaign(), p.id);
        // Battalions in training here, by faction (not selectable yet)
        const recruits = new Map();
        for (const x of campaign().training ?? []) if (x.province === p.id) recruits.set(x.faction, (recruits.get(x.faction) ?? 0) + 1);
        info.replaceChildren(
            ...[
                h('p', { class: 'province-coords' }, coordinates(map, p)),
                h('h2', {}, `${p.name}${p.isCapital ? ' ★' : ''}`),
                h('dl', {}, ...rows.flatMap(([dt, dd]) => [h('dt', {}, dt), h('dd', {}, ...dd)])),
                recruiting(p),
                (here.length > 0 || recruits.size > 0) &&
                    h(
                        'ul',
                        { class: 'unit-list' },
                        ...here.map((u) => {
                            const selected = selection.includes(u.id);
                            return h(
                                'li',
                                {},
                                h(
                                    'button',
                                    {
                                        type: 'button',
                                        class: `unit-row${selected ? ' selected' : ''}`,
                                        'aria-pressed': String(selected),
                                        onclick: (e) => selectUnit(u.id, e),
                                    },
                                    swatch(map.factions[u.faction].color),
                                    h('span', { class: 'unit-name' }, localName(u.name)),
                                    h('span', { class: 'unit-stats', title: t(echelonOf(u).name) }, echelonOf(u).mark),
                                ),
                                u.id === primary?.id && unitDetails(u),
                            );
                        }),
                        ...[...recruits].map(([faction, count]) =>
                            h(
                                'li',
                                {},
                                h(
                                    'div',
                                    { class: 'unit-row unit-row-training' },
                                    swatch(map.factions[faction].color),
                                    h(
                                        'span',
                                        { class: 'unit-name' },
                                        tn(
                                            count,
                                            '{n} battalion in training, arriving tomorrow',
                                            '{n} battalions in training, arriving tomorrow',
                                        ),
                                    ),
                                ),
                            ),
                        ),
                    ),
            ].filter(Boolean),
        );
        // The orders of the selected unit, under it
        if (primary) info.append(actionBar);
        info.hidden = false;
    }

    /**
     * In the player's capital or towns: raising a battalion there (those
     * training show on the map). Null elsewhere.
     */
    function recruiting(p) {
        const map = getMap();
        const me = player().id;
        if (p.owner !== me || !recruitProvinces(map).has(p.id)) return null;
        const cost = recruitCost(campaign(), me);
        const v = validateAction(campaign(), map, actor(), { type: 'recruit', province: p.id });
        return h(
            'div',
            { class: 'recruiting' },
            h(
                'button',
                {
                    type: 'button',
                    class: 'action sheet recruit-btn',
                    disabled: !v.ok,
                    title: v.ok
                        ? t('Raise a battalion here: it arrives tomorrow at {n}% strength.', { n: RECRUIT.strength })
                        : translateMessage(v.reason),
                    onclick: () => {
                        if (run({ type: 'recruit', province: p.id }) === false) return;
                        playKey();
                        say(t('A battalion is training in {province}. It arrives tomorrow.', { province: p.name }));
                        refresh();
                    },
                },
                h('span', { class: 'action-icon', 'aria-hidden': 'true' }, '+'),
                h('span', { class: 'action-label' }, t('Recruit')),
                h('span', { class: 'action-cost' }, t('{n} AP', { n: cost })),
            ),
        );
    }

    /** Whether a unit is cut off from supply (encirclement.js). */
    const cutOff = (u) => encircledUnits(campaign(), getMap()).has(u.id);

    function unitDetails(u) {
        const bar = (value, max, label) =>
            h(
                'span',
                {
                    class: 'meter',
                    role: 'meter',
                    'aria-valuemin': '0',
                    'aria-valuemax': String(max),
                    'aria-valuenow': String(value),
                    'aria-label': label,
                },
                h('span', { style: `width:${(100 * value) / max}%` }),
            );
        return h(
            'dl',
            { class: 'unit-details' },
            h('dt', {}, t('Faction')),
            h('dd', {}, t(getMap().factions[u.faction].name)),
            h('dt', {}, t('Echelon')),
            h('dd', {}, `${t(echelonOf(u).name)} (${echelonOf(u).mark}): ${tn(battalionCount(u), '{n} battalion', '{n} battalions')}`),
            u.members && h('dt', {}, t('Stacked')),
            u.members && h('dd', {}, u.members.map((m) => `${localName(m.name)} (${m.strength}%)`).join(', ')),
            h('dt', {}, t('Strength')),
            h('dd', {}, bar(u.strength, UNITS.maxStrength, t('Strength')), ` ${u.strength}%`),
            h('dt', {}, t('Motivation')),
            h('dd', {}, bar(u.motivation, 1, t('Motivation')), ` ${Math.round(u.motivation * 100)}%`),
            cutOff(u) && h('dt', { class: 'encircled' }, t('Encircled')),
            cutOff(u) &&
                h('dd', { class: 'encircled' }, t('Cut off from supply: −{n}% strength each day', { n: ENCIRCLEMENT.strengthLoss })),
            isDrilling(u) && h('dt', {}, t('Recruits')),
            isDrilling(u) && h('dd', {}, t('Drilling: +{n}% strength each day without moving', { n: RECRUIT.drillGain })),
            h('dt', {}, t('Moves today')),
            h('dd', {}, movesLeft(u) ? tn(movesLeft(u), '{n} left', '{n} left|plural') : t('Already moved (back tomorrow)')),
        );
    }

    return {
        selectUnit,
        selectProvince,
        clear,
        refresh,
        canOrder,
        reset: () => {
            selection = [];
            mode = null;
            province = null;
        },
    };
}
