/**
 * @file The new game menu: map seed, size and factions, the player's
 * starting points, difficulty, where
 * the starting units stand, whether the onboarding tour runs, with a preview of the map, on which the player
 * picks their faction (a click; a hover names it).
 *
 * The preview is the generated map itself (provinces in their faction's
 * colour, ranges, capitals; no seas), drawn plainly: rivers, roads and towns
 * take longer and wait for the real map.
 */

import { SETUP, FACTIONS, TERRAINS } from '/engine/config.js';
import { generateMap } from '/engine/mapgen.js';
import { newMapOptions, normalizeSetup } from '/engine/setup.js';
import { h } from './dom.js';
import { applyVision } from '../colors.js';
import { prefs } from '../prefs.js';
import { t, tn, tParts } from '../i18n.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
};
const path = (polygon) => `M${polygon.map((p) => p.join(',')).join('L')}Z`;

/** A colour square, as in the faction tooltip. */
function swatch(color) {
    const node = h('span', { class: 'preview-tip-swatch' });
    node.style.background = color;
    return node;
}

/** A random seed, as the dice gives. */
export const randomSeed = () => Math.random().toString(36).slice(2, 8);

/** Radio buttons of one option, from its table in SETUP. */
function radios(name, table, hint) {
    return Object.entries(table).map(([value, item]) =>
        h('label', { title: hint?.(item) ?? null }, h('input', { type: 'radio', name, value }), ` ${t(item.label)}`),
    );
}

/**
 * Draw a map in the preview: provinces in their faction's colour (with
 * `data-faction`) and ranges, capitals as stars; seas are left out.
 * @param {SVGSVGElement} target
 * @param {import('/engine/mapgen.js').GameMap} map
 */
function drawPreview(target, map) {
    target.replaceChildren();
    target.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
    const stroke = Math.max(map.width, map.height) / 500;
    for (const p of map.provinces) {
        if (p.terrain === 'sea') continue;
        const faction = map.factions[p.owner];
        const fill = faction ? faction.color : (TERRAINS[p.terrain]?.color ?? '#999');
        const attrs = { d: path(p.polygon), fill, class: `preview-${p.terrain === 'range' ? 'range' : 'land'}` };
        if (faction) attrs['data-faction'] = String(p.owner);
        if (p.terrain !== 'range') Object.assign(attrs, { stroke: 'rgba(40, 24, 8, 0.35)', 'stroke-width': stroke });
        target.append(svg('path', attrs));
    }
    for (const f of map.factions) {
        const [x, y] = map.provinces[f.capital].center;
        const r = stroke * 7;
        const star = Array.from({ length: 10 }, (_, i) => {
            const a = (Math.PI / 5) * i - Math.PI / 2;
            const d = i % 2 ? r * 0.45 : r;
            return [Math.round((x + d * Math.cos(a)) * 10) / 10, Math.round((y + d * Math.sin(a)) * 10) / 10];
        });
        target.append(svg('path', { d: path(star), class: 'preview-capital', 'data-capital': String(f.id), 'stroke-width': stroke }));
    }
}

/**
 * Wire the new game menu.
 * @param {HTMLDialogElement} dialog
 * @param {(seed: string, setup: import('/engine/setup.js').Setup, options: { tutorial: boolean }) => void} onStart
 *   options.tutorial: run the onboarding tour once the campaign is on the map.
 * @returns {{ open: (options?: { seed?: string, setup?: Partial<import('/engine/setup.js').Setup>, required?: boolean }) => void }}
 *   `required`: no game to go back to, the menu cannot be closed.
 */
export function createNewGameDialog(dialog, onStart) {
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const preview = /** @type {SVGSVGElement} */ (dialog.querySelector('[data-ng-preview]'));
    const caption = dialog.querySelector('[data-ng-caption]');
    const selected = dialog.querySelector('[data-ng-faction]');
    const factionsOut = dialog.querySelector('[data-ng-factions]');
    const pointsOut = dialog.querySelector('[data-ng-points]');
    const placementHint = dialog.querySelector('[data-ng-placement-hint]');
    const cancel = dialog.querySelector('[data-ng-cancel]');
    const tip = dialog.querySelector('[data-ng-tip]');
    const seedError = dialog.querySelector('[data-error="seed"]');

    // (each group's choices right after its legend, before its hint)
    const choices = (selector, list) => dialog.querySelector(`${selector} legend`).after(h('div', { class: 'choices' }, ...list));
    choices('[data-ng-sizes]', radios('size', SETUP.sizes));
    choices(
        '[data-ng-difficulties]',
        radios('difficulty', SETUP.difficulties, (d) =>
            t('Enemies start with {n} AP (×{multiplier})', { n: SETUP.startingPoints * d.multiplier, multiplier: d.multiplier }),
        ),
    );
    choices(
        '[data-ng-placements]',
        radios('placement', SETUP.placements, (p) => t(p.hint)),
    );
    fields.factions.min = String(SETUP.factions.min);
    fields.factions.max = String(Math.min(SETUP.factions.max, FACTIONS.length));
    for (const key of ['min', 'max', 'step']) fields.points[key] = String(SETUP.points[key]);

    let required = false;
    // Only the table behind the menu, as on the log in page
    dialog.addEventListener('close', () => document.body.classList.remove('setting-up'));
    // Not while a campaign must be started
    dialog.addEventListener('cancel', (e) => required && e.preventDefault());

    const seedOf = () => fields.seed.value.trim();
    const setupOf = () =>
        normalizeSetup({
            size: fields.size.value,
            factions: fields.factions.value,
            points: fields.points.value,
            difficulty: fields.difficulty.value,
            placement: fields.placement.value,
            player: fields.player.value,
        });

    /** The map in the preview (null while none is drawn). */
    let previewMap = null;
    /** Show which faction is the player's, and which one is hovered (-1: none). */
    function mark(hovered = -1) {
        const player = Number(fields.player.value);
        for (const node of preview.querySelectorAll('[data-faction]')) {
            const f = Number(node.dataset.faction);
            node.classList.toggle('is-player', f === player);
            node.classList.toggle('is-hover', f === hovered);
        }
        for (const node of preview.querySelectorAll('[data-capital]')) {
            node.classList.toggle('is-player', Number(node.dataset.capital) === player);
        }
        preview.classList.toggle('picking', hovered >= 0);
        if (previewMap) {
            const land = previewMap.provinces.filter((p) => p.owner >= 0).length;
            const faction = previewMap.factions[player] ?? previewMap.factions[0];
            caption.textContent = `${tn(land, '{n} province', '{n} provinces')} · ${tn(previewMap.factions.length, '{n} faction', '{n} factions')}`;
            selected.replaceChildren(
                ...tParts('Selected faction: {faction}', { faction: h('strong', {}, t(faction.name)) }).flatMap((part) =>
                    typeof part === 'string' ? [part] : [swatch(faction.color), part],
                ),
            );
        }
    }

    /** Draw the preview of the current choices (once the typing pauses). */
    let timer = null;
    let shown = '';
    function refresh(delay = 250) {
        factionsOut.textContent = fields.factions.value;
        pointsOut.textContent = `${fields.points.value} AP`;
        placementHint.textContent = t(SETUP.placements[fields.placement.value]?.hint ?? '');
        const seed = seedOf();
        const setup = setupOf();
        // (fewer factions: the player's may be gone)
        fields.player.value = String(setup.player);
        const key = JSON.stringify([seed, setup.size, setup.factions]);
        if (!seed || key === shown) return mark();
        clearTimeout(timer);
        preview.classList.add('stale');
        timer = setTimeout(() => {
            previewMap = applyVision(generateMap(newMapOptions(seed, setup)), prefs.get().vision);
            drawPreview(preview, previewMap);
            shown = key;
            preview.classList.remove('stale');
            mark();
        }, delay);
    }

    // Picking the player's faction on the preview
    const factionAt = (e) => {
        const node = e.target.closest?.('[data-faction]');
        return node && !preview.classList.contains('stale') ? Number(node.dataset.faction) : -1;
    };
    let hovered = -1;
    preview.addEventListener('pointermove', (e) => {
        const f = factionAt(e);
        if (f !== hovered) {
            hovered = f;
            mark(f);
        }
        if (f < 0 || !previewMap) {
            tip.hidden = true;
            return;
        }
        const faction = previewMap.factions[f];
        const yours = f === Number(fields.player.value);
        tip.replaceChildren(swatch(faction.color), ` ${t(faction.name)}`, yours ? h('small', {}, ` ${t('(you)')}`) : '');
        tip.hidden = false;
        const frame = preview.parentElement.getBoundingClientRect();
        const x = e.clientX - frame.left;
        const y = e.clientY - frame.top;
        // (on the left of the pointer in the right half, so it stays inside)
        const left = x > frame.width / 2 ? x - tip.offsetWidth - 12 : x + 14;
        tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(y + 14)}px)`;
    });
    preview.addEventListener('pointerleave', () => {
        hovered = -1;
        tip.hidden = true;
        mark();
    });
    preview.addEventListener('click', (e) => {
        const f = factionAt(e);
        if (f < 0) return;
        fields.player.value = String(f);
        tip.querySelector('small')?.remove();
        tip.append(h('small', {}, ' (you)'));
        mark(f);
    });
    form.addEventListener('input', () => {
        seedError.textContent = '';
        fields.seed.removeAttribute('aria-invalid');
        refresh();
    });
    dialog.querySelector('[data-ng-random]').addEventListener('click', () => {
        fields.seed.value = randomSeed();
        refresh(0);
    });

    form.addEventListener('submit', (e) => {
        if (e.submitter?.value === 'cancel') return;
        e.preventDefault();
        const seed = seedOf();
        if (!seed) {
            seedError.textContent = t('Pick a seed, or roll one.');
            fields.seed.setAttribute('aria-invalid', '');
            fields.seed.focus();
            return;
        }
        required = false;
        dialog.close();
        onStart(seed, setupOf(), { tutorial: fields.tutorial.checked });
    });

    return {
        open({ seed = randomSeed(), setup = {}, required: mustStart = false } = {}) {
            required = mustStart;
            dialog.dataset.required = String(mustStart);
            cancel.hidden = mustStart;
            const s = normalizeSetup(setup);
            fields.seed.value = seed;
            fields.size.value = s.size;
            fields.factions.value = String(s.factions);
            fields.points.value = String(s.points);
            fields.difficulty.value = s.difficulty;
            fields.placement.value = s.placement;
            fields.player.value = String(s.player);
            // (the tour is on by default, every time)
            fields.tutorial.checked = true;
            tip.hidden = true;
            seedError.textContent = '';
            document.body.classList.add('setting-up');
            if (!dialog.open) dialog.showModal();
            refresh(0);
        },
    };
}
