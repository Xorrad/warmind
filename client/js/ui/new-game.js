/**
 * @file The new game menu: map seed, size and factions, difficulty, where
 * the starting units stand, with a preview of the map.
 *
 * The preview is the generated map itself (provinces in their faction's
 * colour, seas, ranges, capitals), drawn plainly: rivers, roads and towns
 * take longer and wait for the real map.
 */

import { SETUP, FACTIONS, TERRAINS } from '/engine/config.js';
import { generateMap } from '/engine/mapgen.js';
import { newMapOptions, normalizeSetup } from '/engine/setup.js';
import { h } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
};
const path = (polygon) => `M${polygon.map((p) => p.join(',')).join('L')}Z`;

/** A random seed, as the dice gives. */
export const randomSeed = () => Math.random().toString(36).slice(2, 8);

/** Radio buttons of one option, from its table in SETUP. */
function radios(name, table, hint) {
    return Object.entries(table).map(([value, item]) =>
        h('label', { title: hint?.(item) ?? null }, h('input', { type: 'radio', name, value }), ` ${item.label}`),
    );
}

/**
 * Draw a map in the preview: provinces in their faction's colour, seas and
 * ranges, capitals as stars.
 * @param {SVGSVGElement} target
 * @param {import('/engine/mapgen.js').GameMap} map
 */
function drawPreview(target, map) {
    target.replaceChildren();
    target.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
    const stroke = Math.max(map.width, map.height) / 500;
    for (const p of map.provinces) {
        const faction = map.factions[p.owner];
        const fill = faction ? faction.color : (TERRAINS[p.terrain]?.color ?? '#999');
        const attrs = { d: path(p.polygon), fill, class: `preview-${p.terrain === 'sea' || p.terrain === 'range' ? p.terrain : 'land'}` };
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
        target.append(svg('path', { d: path(star), class: 'preview-capital', 'stroke-width': stroke }));
    }
}

/**
 * Wire the new game menu.
 * @param {HTMLDialogElement} dialog
 * @param {(seed: string, setup: import('/engine/setup.js').Setup) => void} onStart
 * @returns {{ open: (options?: { seed?: string, setup?: Partial<import('/engine/setup.js').Setup>, required?: boolean }) => void }}
 *   `required`: no game to go back to, the menu cannot be closed.
 */
export function createNewGameDialog(dialog, onStart) {
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const preview = /** @type {SVGSVGElement} */ (dialog.querySelector('[data-ng-preview]'));
    const caption = dialog.querySelector('[data-ng-caption]');
    const factionsOut = dialog.querySelector('[data-ng-factions]');
    const placementHint = dialog.querySelector('[data-ng-placement-hint]');
    const cancel = dialog.querySelector('[data-ng-cancel]');
    const seedError = dialog.querySelector('[data-error="seed"]');

    // (each group's choices right after its legend, before its hint)
    const choices = (selector, list) => dialog.querySelector(`${selector} legend`).after(h('div', { class: 'choices' }, ...list));
    choices('[data-ng-sizes]', radios('size', SETUP.sizes));
    choices(
        '[data-ng-difficulties]',
        radios('difficulty', SETUP.difficulties, (d) => `Enemies start with ${SETUP.startingPoints * d.multiplier} AP (×${d.multiplier})`),
    );
    choices(
        '[data-ng-placements]',
        radios('placement', SETUP.placements, (p) => p.hint),
    );
    fields.factions.min = String(SETUP.factions.min);
    fields.factions.max = String(Math.min(SETUP.factions.max, FACTIONS.length));

    let required = false;
    // Not while a campaign must be started
    dialog.addEventListener('cancel', (e) => required && e.preventDefault());

    const seedOf = () => fields.seed.value.trim();
    const setupOf = () =>
        normalizeSetup({
            size: fields.size.value,
            factions: fields.factions.value,
            difficulty: fields.difficulty.value,
            placement: fields.placement.value,
        });

    /** Draw the preview of the current choices (once the typing pauses). */
    let timer = null;
    let shown = '';
    function refresh(delay = 250) {
        factionsOut.textContent = fields.factions.value;
        placementHint.textContent = SETUP.placements[fields.placement.value]?.hint ?? '';
        const seed = seedOf();
        const setup = setupOf();
        const key = JSON.stringify([seed, setup.size, setup.factions]);
        if (!seed || key === shown) return;
        clearTimeout(timer);
        preview.classList.add('stale');
        timer = setTimeout(() => {
            const map = generateMap(newMapOptions(seed, setup));
            drawPreview(preview, map);
            shown = key;
            preview.classList.remove('stale');
            const land = map.provinces.filter((p) => p.owner >= 0).length;
            caption.textContent = `${land} provinces · ${map.factions.length} factions · you are the ${map.factions[0].name}`;
        }, delay);
    }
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
            seedError.textContent = 'Pick a seed, or roll one.';
            fields.seed.setAttribute('aria-invalid', '');
            fields.seed.focus();
            return;
        }
        required = false;
        dialog.close();
        onStart(seed, setupOf());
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
            fields.difficulty.value = s.difficulty;
            fields.placement.value = s.placement;
            seedError.textContent = '';
            if (!dialog.open) dialog.showModal();
            refresh(0);
        },
    };
}
