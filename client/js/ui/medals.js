/**
 * @file Drawing a medal (its design comes from engine/medals.js): a
 * pentagonal ribbon mount with its stripes, a ring, then the body in its
 * metal, its enamel, the emblem embossed in the middle and maybe a banner.
 * Drawn in a 40 × 58 box; CSS gives it its size.
 */

import { RIBBON_COLOURS, designMedal, medalNameParts } from '/engine/medals.js';
import { language } from '../i18n.js';
import { MEDAL_NAMES } from '../locales/medal-names.js';

/**
 * A medal's name as shown: the name it was given by its design, in the
 * player's language (made of the same words); one the player chose, as is.
 * @param {import('/engine/medals.js').MedalDesign} design
 * @returns {string}
 */
export function medalName(design) {
    const names = MEDAL_NAMES[language()];
    if (!names || !design?.seed || design.name !== designMedal(design.seed).name) return design?.name ?? '';
    return names.name(medalNameParts(design.seed));
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Each metal: its face, its dark edge (and embossing), its shine. */
const METALS = {
    gold: { face: '#d8ae47', edge: '#7a5710', shine: '#f6dd92' },
    silver: { face: '#c5cacf', edge: '#5b6167', shine: '#f1f3f5' },
    bronze: { face: '#b5773f', edge: '#5c3612', shine: '#e2b07f' },
    copper: { face: '#c86f48', edge: '#692c15', shine: '#f0a988' },
};
const RED = '#b3191e';
/** Centre of the body. */
const CX = 20;
const CY = 40.5;

/** Unique ids for the ribbon clip paths (several medals on a page). */
let clips = 0;

function el(name, attrs = {}, ...children) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    node.append(...children);
    return node;
}

/** Points of a star (or rays, or cog teeth): `n` points between radii R and r. */
function star(cx, cy, R, r, n = 5, turn = -90) {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
        const rad = i % 2 ? r : R;
        const a = ((turn + (i * 180) / n) * Math.PI) / 180;
        pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`);
    }
    return pts.join(' ');
}

/** A cog: `n` square teeth. */
function cog(cx, cy, R, r, n) {
    const pts = [];
    const step = (2 * Math.PI) / n;
    for (let i = 0; i < n; i++) {
        const a = i * step;
        for (const [da, rad] of [
            [-0.3, r],
            [-0.22, R],
            [0.22, R],
            [0.3, r],
        ]) {
            pts.push(`${(cx + rad * Math.cos(a + da * step * 1.6)).toFixed(2)},${(cy + rad * Math.sin(a + da * step * 1.6)).toFixed(2)}`);
        }
    }
    return pts.join(' ');
}

/** A regular pentagon, point up. */
function pentagon(cx, cy, R) {
    return star(cx, cy, R, R * Math.cos(Math.PI / 5), 5);
}

/** The emblem, in a box from -5 to 5, embossed in `ink`. */
function emblem(kind, ink, enamel) {
    // (the star is always red enamel; the cog's hole shows the body's enamel)
    const line = { fill: 'none', stroke: ink, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    switch (kind) {
        case 'star':
            return [el('polygon', { points: star(0, 0, 5, 2.1), fill: RED, stroke: ink, 'stroke-width': 0.4 })];
        case 'hammer':
            return [
                el('path', { ...line, d: 'M-3.6 1.4 A4.1 4.1 0 1 0 1.4 -3.9', 'stroke-width': 1.1 }),
                el('path', { ...line, d: 'M-3.2 3.8 L2.2 -1.6', 'stroke-width': 1 }),
                el('path', { ...line, d: 'M0.6 -4.2 L4.2 -0.6', 'stroke-width': 1.9 }),
            ];
        case 'cog':
            return [el('polygon', { points: cog(0, 0, 4.8, 3.6, 8), fill: ink }), el('circle', { cx: 0, cy: 0, r: 1.6, fill: enamel })];
        case 'wheat': {
            const grains = [];
            for (let i = 0; i < 4; i++) {
                const y = -3.4 + i * 1.8;
                grains.push(
                    el('ellipse', { cx: -1.2, cy: y, rx: 0.8, ry: 1.5, fill: ink, transform: `rotate(-28 -1.2 ${y})` }),
                    el('ellipse', { cx: 1.2, cy: y, rx: 0.8, ry: 1.5, fill: ink, transform: `rotate(28 1.2 ${y})` }),
                );
            }
            return [el('path', { ...line, d: 'M0 4.8 L0 -4.8', 'stroke-width': 0.7 }), ...grains];
        }
        case 'torch':
        default:
            return [
                el('path', { d: 'M-1.1 4.8 L1.1 4.8 L1.9 -0.4 L-1.9 -0.4 Z', fill: ink }),
                el('path', { d: 'M0 -5 C2.6 -3 2.1 -1 0 -0.6 C-2.1 -1 -2.6 -3 0 -5 Z', fill: '#e07b1f', stroke: ink, 'stroke-width': 0.3 }),
            ];
    }
}

/** The body of the medal, and the size and colour its emblem takes. */
function body(design, m) {
    const edge = { stroke: m.edge, 'stroke-width': 0.8, 'stroke-linejoin': 'round' };
    const centre = (r) => el('circle', { cx: CX, cy: CY, r, fill: m.face, ...edge });
    switch (design.shape) {
        case 'star':
            return {
                parts: [
                    el('polygon', { points: star(CX, CY, 16.5, 7), fill: design.enamel, ...edge }),
                    el('polygon', { points: star(CX, CY, 13.6, 5.8), fill: 'none', stroke: m.shine, 'stroke-width': 0.6, opacity: 0.7 }),
                    centre(5.4),
                ],
                scale: 0.85,
            };
        case 'rayed':
            return {
                parts: [
                    el('polygon', { points: star(CX, CY, 16.5, 12.5, 16, -90), fill: m.face, ...edge }),
                    el('polygon', { points: star(CX, CY, 12, 5.2), fill: design.enamel, ...edge }),
                    centre(4.6),
                ],
                scale: 0.72,
            };
        case 'pentagon':
            return {
                parts: [
                    el('polygon', { points: pentagon(CX, CY, 15.5), fill: m.face, ...edge }),
                    el('polygon', { points: pentagon(CX, CY, 12.3), fill: design.enamel, ...edge }),
                    centre(6),
                ],
                scale: 0.95,
            };
        case 'cog':
            return {
                parts: [
                    el('polygon', { points: cog(CX, CY, 15.8, 13, 12), fill: m.face, ...edge }),
                    el('circle', { cx: CX, cy: CY, r: 10.2, fill: design.enamel, ...edge }),
                    centre(6),
                ],
                scale: 0.95,
            };
        case 'wreath': {
            const leaves = [];
            for (const side of [-1, 1]) {
                for (let i = 0; i < 6; i++) {
                    const a = ((90 + side * (35 + i * 22)) * Math.PI) / 180;
                    const x = CX + 13.4 * Math.cos(a);
                    const y = CY + 13.4 * Math.sin(a);
                    // (along the ring, tilted outwards a little, like laurel)
                    const deg = (a * 180) / Math.PI + side * 18;
                    leaves.push(
                        el('ellipse', {
                            cx: x,
                            cy: y,
                            rx: 1.4,
                            ry: 3,
                            fill: m.face,
                            ...edge,
                            'stroke-width': 0.5,
                            transform: `rotate(${deg.toFixed(1)} ${x.toFixed(2)} ${y.toFixed(2)})`,
                        }),
                    );
                }
            }
            return {
                parts: [
                    ...leaves,
                    el('circle', { cx: CX, cy: CY, r: 11, fill: m.face, ...edge }),
                    el('circle', { cx: CX, cy: CY, r: 9, fill: 'none', stroke: design.enamel, 'stroke-width': 1.6 }),
                ],
                scale: 1.25,
            };
        }
        case 'disc':
        default:
            return {
                parts: [
                    el('circle', { cx: CX, cy: CY, r: 14.5, fill: m.face, ...edge }),
                    el('circle', {
                        cx: CX,
                        cy: CY,
                        r: 12,
                        fill: 'none',
                        stroke: m.edge,
                        'stroke-width': 0.5,
                        'stroke-dasharray': '0.6 1.1',
                    }),
                    el('path', {
                        d: `M${CX - 10} ${CY - 6} A11.5 11.5 0 0 1 ${CX - 3} ${CY - 11}`,
                        fill: 'none',
                        stroke: m.shine,
                        'stroke-width': 1,
                        'stroke-linecap': 'round',
                    }),
                ],
                scale: 1.45,
            };
    }
}

/**
 * The SVG of a medal.
 * @param {import('/engine/medals.js').MedalDesign} design
 * @param {string} [label] Its accessible name; none hides it from assistive technology.
 * @returns {SVGSVGElement}
 */
export function medalSvg(design, label) {
    const m = METALS[design.metal] ?? METALS.gold;
    const id = `medal-ribbon-${++clips}`;
    // The ribbon: equal stripes in a pentagonal mount
    const mount = 'M5 1 H35 V14 L20 22 L5 14 Z';
    const width = 30 / design.ribbon.length;
    const stripes = design.ribbon.map((c, i) =>
        el('rect', { x: 5 + i * width, y: 0, width: width + 0.05, height: 23, fill: RIBBON_COLOURS[c] ?? c }),
    );
    const { parts, scale } = body(design, m);
    const ink = m.edge;
    return el(
        'svg',
        {
            class: `medal medal-${design.metal}`,
            viewBox: '0 0 40 58',
            ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }),
        },
        label ? el('title', {}, label) : '',
        el('defs', {}, el('clipPath', { id }, el('path', { d: mount }))),
        el('g', { 'clip-path': `url(#${id})` }, ...stripes),
        el('path', { d: mount, fill: 'none', stroke: m.edge, 'stroke-width': 0.9, 'stroke-linejoin': 'round' }),
        el('circle', { cx: 20, cy: 23.6, r: 1.9, fill: 'none', stroke: m.edge, 'stroke-width': 1.1 }),
        ...parts,
        el('g', { transform: `translate(${CX} ${CY}) scale(${scale})` }, ...emblem(design.emblem, ink, design.enamel)),
        design.banner
            ? el('path', {
                  d: 'M7 47.5 L33 47.5 L31.4 50 L33 52.5 L7 52.5 L8.6 50 Z',
                  fill: design.enamel === RED ? '#7d1014' : RED,
                  stroke: m.edge,
                  'stroke-width': 0.5,
              })
            : '',
    );
}
