/**
 * @file "While you were away" popup: what the settled days brought.
 */

import { medalSvg, medalName } from './medals.js';
import { h } from './dom.js';
import { t, tn, tParts, locale, localName } from '../i18n.js';
import { ENCIRCLEMENT } from '/engine/config.js';

/**
 * @param {HTMLDialogElement} dialog
 */
export function createDispatchDialog(dialog) {
    const body = dialog.querySelector('[data-dispatch-body]');
    dialog.querySelector('[data-dispatch-close]').addEventListener('click', () => dialog.close());
    /** Province picked in the report, focused once the popup is closed. */
    let picked = null;
    let onClose = null;
    dialog.addEventListener('close', () => {
        const id = picked;
        picked = null;
        onClose?.(id);
    });

    /**
     * @param {{ day: string, points: number, ceasefire?: boolean }[]} granted
     * @param {(import('/engine/combat.js').BattleReport & { day: string })[]} reports
     * @param {import('/engine/mapgen.js').GameMap} map Map before the enemy turns (names, colours).
     * @param {import('/engine/projects.js').Medal[]} medals Of the projects completed.
     * @param {(focusId: number|null) => void} [closed] Called when the popup closes, with the
     *   province picked in the report (or null).
     * @param {import('/engine/units.js').Unit[]} [recruits] The player's battalions arrived from training.
     * @param {import('/engine/encirclement.js').Starved[]} [starved] The player's units that lost
     *   strength encircled (once a day each).
     */
    function show(granted, reports, map, medals, closed, recruits = [], starved = []) {
        onClose = closed ?? null;
        const player = map.factions.find((f) => f.isPlayer);
        const swatch = (faction) => h('span', { class: 'swatch', style: `background:${map.factions[faction].color}` });
        const name = (id) => map.provinces[id].name;
        /** A province name that closes the report and shows the province on the map. */
        const place = (id) =>
            h(
                'button',
                {
                    type: 'button',
                    class: 'place',
                    title: t('Show {province} on the map', { province: name(id) }),
                    onclick: () => {
                        picked = id;
                        dialog.close();
                    },
                },
                name(id),
            );
        const date = (day) => new Date(`${day}T12:00`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });

        const sections = [];
        // The days, then the projects completed (their points come with their medal)
        const paid = medals.filter((m) => m.points);
        const total = granted.reduce((s, g) => s + g.points, 0) + paid.reduce((s, m) => s + m.points, 0);
        sections.push(
            h(
                'section',
                {},
                h('h3', {}, t('Action points')),
                h(
                    'ul',
                    {},
                    ...granted.map((g) =>
                        g.ceasefire
                            ? h('li', { class: 'ceasefire-day' }, `${date(g.day)}: `, t('ceasefire'))
                            : h(
                                  'li',
                                  {},
                                  `${date(g.day)}: `,
                                  h('strong', { class: g.points ? 'pos' : 'neg' }, t('+{n} AP', { n: g.points })),
                              ),
                    ),
                    ...paid.map((m) =>
                        h(
                            'li',
                            {},
                            ...tParts('Project "{title}" completed: {points}', {
                                title: m.title,
                                points: h('strong', { class: 'pos' }, t('+{n} AP', { n: m.points })),
                            }),
                        ),
                    ),
                ),
                granted.length + paid.length > 1 && h('p', { class: 'dispatch-total' }, t('Total: +{n} AP', { n: total })),
            ),
        );

        // Projects completed: their medals
        if (medals.length) {
            sections.push(
                h(
                    'section',
                    { class: 'dispatch-medals' },
                    h('h3', {}, medals.length > 1 ? t('Medals') : t('Medal')),
                    h(
                        'ul',
                        {},
                        ...medals.map((m) =>
                            h(
                                'li',
                                {},
                                medalSvg(m.design),
                                h(
                                    'span',
                                    {},
                                    ...tParts('{medal} for completing "{title}" ({tasks})', {
                                        medal: h('strong', {}, medalName(m.design)),
                                        title: m.title,
                                        tasks: tn(m.tasks, '{n} task', '{n} tasks'),
                                    }),
                                ),
                            ),
                        ),
                    ),
                ),
            );
        }

        // Battalions arrived from training
        if (recruits.length) {
            sections.push(
                h(
                    'section',
                    { class: 'dispatch-recruits' },
                    h('h3', {}, t('Reinforcements')),
                    h(
                        'ul',
                        {},
                        ...recruits.map((u) =>
                            h(
                                'li',
                                {},
                                ...tParts('{unit} joined in {province}', {
                                    unit: h('strong', {}, localName(u.name)),
                                    province: place(u.province),
                                }),
                            ),
                        ),
                    ),
                ),
            );
        }

        // Units cut off from supply: their losses, unit by unit
        if (starved.length) {
            const byUnit = new Map();
            for (const s of starved) byUnit.set(s.id, { ...s, days: (byUnit.get(s.id)?.days ?? 0) + 1 });
            sections.push(
                h(
                    'section',
                    { class: 'dispatch-encircled' },
                    h('h3', {}, t('Encircled')),
                    h(
                        'ul',
                        {},
                        ...[...byUnit.values()].map((s) =>
                            h(
                                'li',
                                {},
                                ...tParts(s.destroyed ? '{unit} starved in {province}' : '{unit} lost {n}% strength in {province}', {
                                    unit: h('strong', {}, localName(s.name)),
                                    province: place(s.province),
                                    n: String(s.days * ENCIRCLEMENT.strengthLoss),
                                }),
                            ),
                        ),
                    ),
                ),
            );
        }

        // Attacks on the player's land, then what the player lost
        const onUs = reports.filter((r) => r.defenderFaction === player.id);
        const lostUnits = reports.flatMap((r) => [...r.attackers, ...r.defenders]).filter((o) => o.faction === player.id && !o.after);
        sections.push(
            h(
                'section',
                {},
                h('h3', {}, t('Your front')),
                onUs.length
                    ? h(
                          'ul',
                          {},
                          ...onUs.map((r) =>
                              h(
                                  'li',
                                  { class: r.captured ? 'neg' : 'pos' },
                                  swatch(r.attackerFaction),
                                  ...(r.captured
                                      ? tParts(r.unopposed ? '{faction} took undefended {province}' : '{faction} captured {province}', {
                                            faction: t(map.factions[r.attackerFaction].name),
                                            province: place(r.province),
                                        })
                                      : tParts('{province} held against the {faction}', {
                                            faction: t(map.factions[r.attackerFaction].name),
                                            province: place(r.province),
                                        })),
                              ),
                          ),
                      )
                    : h('p', { class: 'dispatch-quiet' }, t('No attack on your land.')),
                lostUnits.length > 0 &&
                    h('p', { class: 'neg' }, t('Units lost: {units}.', { units: lostUnits.map((o) => localName(o.name)).join(', ') })),
            ),
        );

        // Elsewhere: provinces taken, per attacker and victim
        const elsewhere = new Map();
        for (const r of reports) {
            if (r.defenderFaction === player.id || !r.captured) continue;
            const key = `${r.attackerFaction}:${r.defenderFaction}`;
            elsewhere.set(key, [...(elsewhere.get(key) ?? []), r.province]);
        }
        if (elsewhere.size) {
            sections.push(
                h(
                    'section',
                    {},
                    h('h3', {}, t('Elsewhere')),
                    h(
                        'ul',
                        {},
                        ...[...elsewhere].map(([key, provinces]) => {
                            const [attacker, defender] = key.split(':').map(Number);
                            return h(
                                'li',
                                {},
                                swatch(attacker),
                                tn(
                                    provinces.length,
                                    '{attacker} took {n} province from the {defender}',
                                    '{attacker} took {n} provinces from the {defender}',
                                    {
                                        attacker: t(map.factions[attacker].name),
                                        defender: t(map.factions[defender].name),
                                    },
                                ),
                                h('small', {}, ' (', ...provinces.flatMap((id, i) => (i ? [', ', place(id)] : [place(id)])), ')'),
                            );
                        }),
                    ),
                ),
            );
        }
        body.replaceChildren(...sections);
        dialog.showModal();
        dialog.querySelector('[data-dispatch-close]').focus();
    }

    return { show };
}
