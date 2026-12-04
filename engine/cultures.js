/**
 * @file Cultures (version 3 maps): a culture per province, in irregular
 * regions independent of the factions, and names in the local culture.
 *
 * A map picks CULTURES.perMap cultures; each starts from a land province as
 * far as can be from the others' and spreads over the land, more slowly
 * across mountains and hills (CULTURES.spread) and unevenly (a random
 * roughness per province), so regions are irregular and their borders tend
 * to follow high ground. Seas and ranges take the culture most of the land
 * along them has. Everything uses its own random streams: the rest of the
 * map is the same as without cultures.
 */

import { CULTURES, NAME_PARTS } from './config.js';
import { createRng } from './rng.js';

/**
 * @typedef {{ id: number, name: string, color: string }} Culture
 */

/**
 * The name syllables of a culture of the map (or the old shared ones).
 * @param {{ cultures?: Culture[] }} map
 * @param {number} [culture] Index in map.cultures.
 */
export function namePartsOf(map, culture) {
    const c = map.cultures?.[culture];
    return c ? CULTURES.list.find((l) => l.name === c.name) : NAME_PARTS;
}

/**
 * A new name in a culture, not in `used` (which it is added to).
 * @param {import('./rng.js').Rng} rng
 * @param {Set<string>} used
 * @param {{ start: string[], middle: string[], end: string[], country?: string[] }} parts
 * @param {'place'|'village'|'country'} [kind] A province, town or range
 *   (start + middle + end), a village (start + end), or a country.
 * @returns {string} '' when none is left.
 */
export function cultureName(rng, used, parts, kind = 'place') {
    // (the cultures' syllables are joined smoothly; the old shared ones as
    // they always were, so maps without cultures keep their names)
    const smooth = parts !== NAME_PARTS;
    for (let tries = 0; tries < 30; tries++) {
        const start = rng.pick(parts.start);
        const middle = kind === 'village' ? '' : rng.pick(parts.middle);
        const end = kind === 'country' ? rng.pick(parts.country ?? ['ia', 'ania', 'ovia', 'land', 'mark', 'aria']) : rng.pick(parts.end);
        const name = smooth ? join(join(start, middle), end) : start + middle + end;
        if (name && !used.has(name)) {
            used.add(name);
            return name;
        }
    }
    return '';
}

const VOWEL = /[aeiouy]/i;

/**
 * Two syllables joined: a vowel meeting a vowel loses the first one
 * ("Fiora" + "ezza": "Fiorezza"), unless that would leave two vowels
 * meeting anyway, or a part would repeat ("Dobov" + "ovia", "Grod" +
 * "grad"): then null (the name is drawn again).
 * @returns {string|null}
 */
function join(a, b) {
    if (a === null || !b) return a;
    if (b.length >= 2 && a.toLowerCase().includes(b.slice(0, 2))) return null;
    if (!VOWEL.test(a.at(-1)) || !VOWEL.test(b[0])) return a + b;
    const cut = a.slice(0, -1);
    return VOWEL.test(cut.at(-1)) ? null : cut + b;
}

/**
 * Give the provinces of a generated map their culture and their names in
 * it (changes them in place): land, then seas and ranges.
 * @param {string} seed
 * @param {object[]} provinces The map's provinces, final ids.
 * @param {{ name: string }[]} factions
 * @returns {Culture[]} The map's cultures.
 */
export function applyCultures(seed, provinces, factions) {
    const rng = createRng(`${seed}:cultures`);
    const land = provinces.filter((p) => p.owner >= 0);
    const picked = rng.shuffle(CULTURES.list).slice(0, Math.min(CULTURES.perMap, CULTURES.list.length, land.length));
    const cultures = picked.map((c, id) => ({ id, name: c.name, color: CULTURES.palette[id % CULTURES.palette.length] }));

    // Starts: as far apart as can be
    const dist = (a, b) => Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
    const starts = [rng.pick(land)];
    while (starts.length < cultures.length) {
        const far = land.reduce(
            (best, p) => {
                const d = Math.min(...starts.map((s) => dist(s, p)));
                return d > best.d ? { p, d } : best;
            },
            { p: null, d: -1 },
        ).p;
        starts.push(far);
    }

    // Spread: the cheapest way from a start, through land; a culture
    // spreads the slower the more it holds already, so none takes most of
    // the map
    const rough = new Map(land.map((p) => [p.id, rng.range(0.5, 1.5)]));
    const share = land.length / cultures.length;
    const spread = (from) => {
        const held = new Array(cultures.length).fill(0);
        const cost = new Map(land.map((p) => [p.id, Infinity]));
        const culture = new Map();
        const queue = from.map((p, i) => ({ id: p.id, c: 0, culture: i }));
        for (const q of queue) cost.set(q.id, 0);
        while (queue.length) {
            let k = 0;
            for (let i = 1; i < queue.length; i++) if (queue[i].c < queue[k].c) k = i;
            const { id, c, culture: cu } = queue.splice(k, 1)[0];
            if (culture.has(id)) continue;
            culture.set(id, cu);
            held[cu]++;
            const p = provinces[id];
            for (const n of p.neighbours) {
                const q = provinces[n];
                if (!rough.has(n) || culture.has(n)) continue;
                const step =
                    dist(p, q) *
                    ((rough.get(id) + rough.get(n)) / 2) *
                    (CULTURES.spread[q.terrain] ?? 1) *
                    (1 + CULTURES.crowding * (held[cu] / share));
                if (c + step < cost.get(n)) {
                    cost.set(n, c + step);
                    queue.push({ id: n, c: c + step, culture: cu });
                }
            }
        }
        // (land cut off from every start: the nearest start's)
        for (const p of land)
            if (!culture.has(p.id))
                culture.set(
                    p.id,
                    from.reduce((b, s, i) => (dist(s, p) < dist(from[b], p) ? i : b), 0),
                );
        return culture;
    };
    // Starts squeezed against a coast or the frontier make small regions:
    // each start moves to the middle of its region, and the regions grow
    // again (CULTURES.relax times)
    let culture = spread(starts);
    for (let pass = 0; pass < CULTURES.relax; pass++) {
        const moved = starts.map((start, i) => {
            const own = land.filter((p) => culture.get(p.id) === i);
            if (!own.length) return start;
            const mid = {
                center: [own.reduce((t, p) => t + p.center[0], 0) / own.length, own.reduce((t, p) => t + p.center[1], 0) / own.length],
            };
            return own.reduce((best, p) => (dist(p, mid) < dist(best, mid) ? p : best));
        });
        starts.splice(0, starts.length, ...moved);
        culture = spread(starts);
    }
    for (const p of land) p.culture = culture.get(p.id);
    // Seas and ranges: the culture of most of the land along them
    for (const p of provinces) {
        if (p.owner >= 0) continue;
        const count = new Array(cultures.length).fill(0);
        for (const b of p.borders ?? []) if (provinces[b].culture !== undefined) count[provinces[b].culture]++;
        p.culture = count.indexOf(Math.max(...count));
    }

    // Names
    const names = createRng(`${seed}:names`);
    const used = new Set(factions.map((f) => f.name));
    const parts = (p) => picked[p.culture];
    for (const p of land) p.name = cultureName(names, used, parts(p)) || `Province ${p.id + 1}`;
    for (const p of provinces) {
        if (p.terrain === 'sea') {
            const base = cultureName(names, used, parts(p));
            p.name = names.chance(0.5) ? `${base} Sea` : `Gulf of ${base}`;
        } else if (p.terrain === 'range') {
            const base = cultureName(names, used, parts(p));
            p.name = `${base} ${names.chance(0.5) ? 'Range' : 'Mountains'}`;
        }
    }
    return cultures;
}
