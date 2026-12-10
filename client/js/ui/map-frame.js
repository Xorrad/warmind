/**
 * @file The sheet the map is printed on: size, zoom and pan, magnifying
 * glass, compass rose and scale ruler.
 *
 * The map element fills the map area, with the same margin on every side;
 * its torn edges (paper.js) are the edges of the printed map. Zooming
 * changes the SVG viewBox inside that sheet. Zoomed out as far as it goes
 * (the base view), the whole country is in view, with foreign land around
 * it: nothing to drag to until zoomed in.
 * Wheel zooms around the pointer, dragging pans, two fingers pinch; buttons
 * zoom too. The magnifying glass shows the map under the pointer, larger.
 */

import { h } from './dom.js';
import { t } from '../i18n.js';

/** Furthest zoom in (×, from the base view). */
export const MAX_ZOOM = 5;
/** Magnification of the glass (× the current view). */
const LENS_ZOOM = 2;
/** Diameter of the glass, in px. */
const LENS_SIZE = 180;
/** Free space kept around the sheet, in px. */
const MARGIN = 16;
/** The map spans about 1430 km from west to east (20° of longitude around 50° N, see coordinates() in game.js). */
const KM_ACROSS = 1430;
/** Foreign land kept in view around the map, as a share of the fade at the sheet's edges. */
const MARGIN_SHARE = 1.2;
/**
 * The map is drawn this much larger than the sheet on every side (share of
 * its size). While dragging or zooming, that drawing is only slid and
 * scaled (a CSS transform: cheap); it is redrawn when the gesture ends, or
 * when the slide would run past the extra or zoom too far.
 */
const OVERSCAN = 0.35;
/**
 * Scales of the slid drawing beyond which it is redrawn during a gesture
 * (too blurry, or too small). Wide: a redraw takes a while, and the map is
 * redrawn sharp once the gesture is over anyway.
 */
const MAX_STRETCH = 2.4;
const MIN_STRETCH = 0.6;
/** Wheel zooming counts as one gesture until it pauses this long (ms). */
const WHEEL_SETTLE = 160;
/** Zoom levels from which town and village names show. */
const TOWN_NAMES_ZOOM = 1.8;
const VILLAGE_NAMES_ZOOM = 3;
/** Pointer moves below this many px are clicks, not drags. */
const DRAG_THRESHOLD = 4;

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @typedef {{ x?: number, y?: number, width: number, height: number }} Bounds
 * Where the view may go: the map, plus the blank paper around it (x, y
 * default to 0).
 */

/**
 * The base view: a view of the bounds with the sheet's proportions,
 * centred. 'cover': the bounds fill the sheet, one side is cropped;
 * 'contain': all of the bounds are in view, with room to spare on one side.
 * @param {Bounds} bounds
 * @param {number} aspect Width / height of the sheet.
 * @param {'cover'|'contain'} [fit]
 */
export function baseView(bounds, aspect, fit = 'cover') {
    const w = (fit === 'cover' ? Math.min : Math.max)(bounds.width, bounds.height * aspect);
    const height = w / aspect;
    return { x: (bounds.x ?? 0) + (bounds.width - w) / 2, y: (bounds.y ?? 0) + (bounds.height - height) / 2, w, h: height };
}

/**
 * The view (viewBox) after zooming by `factor` around a point of the map,
 * kept inside the map and between the base view and ×MAX_ZOOM.
 * @param {{ x: number, y: number, w: number, h: number }} view
 * @param {number} factor >1 zooms in.
 * @param {[number, number]} at Point of the map that stays under the pointer.
 * @param {Bounds} bounds
 * @param {{ w: number, h: number }} base The base view.
 */
export function zoomView(view, factor, [ax, ay], bounds, base) {
    const w = Math.min(base.w, Math.max(base.w / MAX_ZOOM, view.w / factor));
    const height = (w * base.h) / base.w;
    const x = ax - ((ax - view.x) * w) / view.w;
    const y = ay - ((ay - view.y) * height) / view.h;
    return clampView({ x, y, w, h: height }, bounds);
}

/**
 * Keep a view inside the bounds (centred on an axis where it is larger).
 * @param {{ x: number, y: number, w: number, h: number }} view
 * @param {Bounds} bounds
 */
export function clampView(view, bounds) {
    const axis = (start, length, from, size) =>
        length >= size ? from + (size - length) / 2 : Math.min(from + size - length, Math.max(from, start));
    return {
        ...view,
        x: axis(view.x, view.w, bounds.x ?? 0, bounds.width),
        y: axis(view.y, view.h, bounds.y ?? 0, bounds.height),
    };
}

/**
 * A ruler length that reads well: a round number of km about 80 to 160 px long.
 * @param {number} pxPerKm
 * @returns {number} km
 */
export function rulerKm(pxPerKm) {
    const steps = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    return steps.find((km) => km * pxPerKm >= 80) ?? steps.at(-1);
}

/**
 * Wire the frame around a map SVG.
 * @param {HTMLElement} container The map element (also the sheet).
 * @param {SVGSVGElement} svg
 * @param {string} contentId Id of the group holding the whole map (shown in the glass).
 */
export function createMapFrame(container, svg, contentId) {
    const area = container.parentElement;
    /** @type {{ width: number, height: number }|null} */
    let size = null;
    /** @type {Bounds|null} The map and its blank margin. */
    let bounds = null;
    /** Width of the foreign lands around the map (map units). */
    let ring = 0;
    /** Extent of the country (map units): the view stays on it. */
    let country = null;
    /** Extent of the foreign lands around the map: the view never goes past them. */
    let coverage = null;
    /** A view kept on the country (and its margin), and within the foreign lands. */
    const keep = (v) => clampView(clampView(v, bounds), coverage);
    let base = { x: 0, y: 0, w: 1, h: 1 };
    let view = base;

    // Paper printed over the map (texture, coffee ring, burns; clicks go through)
    const paper = h('div', { class: 'map-paper', 'aria-hidden': 'true' });
    const compass = compassRose();
    const ruler = h('div', { class: 'map-ruler', 'aria-hidden': 'true' });
    const button = (cls, label, content) => h('button', { type: 'button', class: cls, title: label, 'aria-label': label }, content);
    const zoomIn = button('map-zoom-in', t('Zoom in'), '+');
    const zoomOut = button('map-zoom-out', t('Zoom out'), '−');
    const zoomFit = button('map-zoom-fit', t('Zoom out fully'), '⤢');
    const lensToggle = button('map-lens-toggle', t('Magnifying glass'), magnifierIcon());
    lensToggle.setAttribute('aria-pressed', 'false');
    const zoomBar = h('div', { class: 'map-zoom', role: 'group', 'aria-label': t('Zoom') }, lensToggle, zoomIn, zoomOut, zoomFit);
    const furniture = h('div', { class: 'map-furniture' }, compass, ruler);

    // The glass: a round window on a second view of the same map (<use>)
    const lensView = document.createElementNS(SVG_NS, 'svg');
    lensView.setAttribute('preserveAspectRatio', 'none');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#${contentId}`);
    lensView.append(use);
    const lens = h('div', { class: 'map-lens', 'aria-hidden': 'true', hidden: true }, h('div', { class: 'map-lens-glass' }, lensView));
    // The compass and ruler are drawn on the map: under the paper texture,
    // with a slight wobble of hand-drawn ink (#map-ink filter)
    container.append(inkFilter(), furniture, paper, lens, zoomBar);
    // The SVG sits in a window the size of the sheet (which carries the torn
    // edge and the fade), drawn larger than it (OVERSCAN) so it can slide
    const print = h('div', { class: 'map-print' });
    container.insertBefore(print, svg);
    // The drawing slides in a wrapper of its own: moving the <svg> itself
    // (its transform) would make the browser lay out all its text again
    // and repaint the whole map on every frame of a drag
    const slider = h('div', { class: 'map-slider' });
    print.append(slider);
    slider.append(svg);

    /** Size the sheet: the whole area, minus the same margin on every side. */
    function fit() {
        if (!size) return;
        const style = getComputedStyle(area);
        const aw = Math.floor(area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2 * MARGIN);
        const ah = Math.floor(area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - 2 * MARGIN);
        if (aw <= 0 || ah <= 0) return;
        container.style.width = `${aw}px`;
        container.style.height = `${ah}px`;
        // Keep the zoom and the centre of the view through a resize
        const zoom = bounds ? base.w / view.w : 1;
        const centre = bounds
            ? [view.x + view.w / 2, view.y + view.h / 2]
            : [country.x + country.width / 2, country.y + country.height / 2];
        // The view stays on the national provinces, plus a strip of the
        // foreign lands around them as wide as the fade at the edges of the
        // sheet (CSS --fade), so the fade falls on foreign land. Zoomed out,
        // all of that is in view ('contain'), with more foreign land on the
        // longer side: nothing to drag to; panning starts when zoomed in.
        // (Foreign provinces cover the rectangle around the country and the
        // ring around that, so the fade at the sheet's edges always has
        // provinces under it.)
        const fade = parseFloat(getComputedStyle(print).getPropertyValue('--fade')) || 0;
        const padded = (m) => ({ x: country.x - m, y: country.y - m, width: country.width + 2 * m, height: country.height + 2 * m });
        const unitsPerPx = baseView(padded(0), aw / ah, 'contain').w / aw;
        const margin = Math.min(ring, MARGIN_SHARE * fade * unitsPerPx);
        bounds = padded(margin);
        // Never past the foreign lands (where they fade into the paper): on
        // a very wide or tall sheet, the zoomed-out view shrinks to fit them
        coverage = { x: -ring, y: -ring, width: size.width + 2 * ring, height: size.height + 2 * ring };
        base = baseView(bounds, aw / ah, 'contain');
        const shrink = Math.min(1, coverage.width / base.w, coverage.height / base.h);
        base = keep({ ...base, w: base.w * shrink, h: base.h * shrink });
        const w = base.w / zoom;
        const height = (w * base.h) / base.w;
        view = keep({ x: centre[0] - w / 2, y: centre[1] - height / 2, w, h: height });
        update();
    }
    new ResizeObserver(fit).observe(area);

    /**
     * Show the current view. Pointer and wheel events can come several
     * times per frame: at most once per frame, the map is redrawn
     * (`update`), or only its drawing slid and scaled (`slide`, during a
     * gesture; `settle` redraws it once the gesture is over).
     */
    let frame = 0;
    let redraw = false;
    function schedule(full) {
        redraw ||= full;
        if (!bounds || frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const again = redraw;
            redraw = false;
            if (again) draw();
            else slide();
        });
    }
    const update = () => schedule(true);
    const slideTo = () => schedule(false);
    const settle = () => schedule(true);
    /** Redraw after a gesture only if the drawing was scaled, or the view is near its edge. */
    const settleIfNeeded = () => {
        if (!drawn) return settle();
        const scaled = Math.abs(drawn.w / view.w - 1) > 1e-6;
        const [ox, oy] = [drawn.w * OVERSCAN * 0.5, drawn.h * OVERSCAN * 0.5];
        const roomy =
            view.x >= drawn.x - ox &&
            view.y >= drawn.y - oy &&
            view.x + view.w <= drawn.x + drawn.w + ox &&
            view.y + view.h <= drawn.y + drawn.h + oy;
        if (scaled || !roomy) settle();
    };

    /** The view drawn into the SVG (with OVERSCAN around it). */
    let drawn = null;

    function draw() {
        if (!bounds) return;
        const [cw, ch] = [container.clientWidth, container.clientHeight];
        const [ox, oy] = [view.w * OVERSCAN, view.h * OVERSCAN];
        svg.setAttribute('viewBox', `${view.x - ox} ${view.y - oy} ${view.w + 2 * ox} ${view.h + 2 * oy}`);
        Object.assign(slider.style, {
            left: `${-cw * OVERSCAN}px`,
            top: `${-ch * OVERSCAN}px`,
            width: `${cw * (1 + 2 * OVERSCAN)}px`,
            height: `${ch * (1 + 2 * OVERSCAN)}px`,
            transform: '',
        });
        drawn = { ...view, cw, ch };
        chrome();
    }

    /** Slide and scale the drawing to the current view (no redraw), or redraw when it no longer covers it well. */
    function slide() {
        if (!drawn || drawn.cw !== container.clientWidth || drawn.ch !== container.clientHeight) return draw();
        const s = drawn.w / view.w;
        const [ox, oy] = [drawn.w * OVERSCAN, drawn.h * OVERSCAN];
        const covered =
            view.x >= drawn.x - ox &&
            view.y >= drawn.y - oy &&
            view.x + view.w <= drawn.x + drawn.w + ox &&
            view.y + view.h <= drawn.y + drawn.h + oy;
        if (!covered || s > MAX_STRETCH || s < MIN_STRETCH) return draw();
        // A point at u px in the drawing is at (drawn.x - ox + u·k − view.x)·cw/view.w px in the sheet
        const { cw, ch } = drawn;
        const tx = (drawn.x - ox - view.x) * (cw / view.w) + cw * OVERSCAN;
        const ty = (drawn.y - oy - view.y) * (ch / view.h) + ch * OVERSCAN;
        // (a plain move by whole pixels when not zooming: the browser can
        // then reuse the drawing as it is, without drawing it again)
        slider.style.transform =
            s === 1 ? `translate(${Math.round(tx)}px, ${Math.round(ty)}px)` : `translate(${tx}px, ${ty}px) scale(${s})`;
        chrome();
    }

    /** Everything around the map that follows the view: drag cursor, zoom buttons, ruler. */
    function chrome() {
        const zoom = base.w / view.w;
        // Draggable whenever some of the map is out of view
        container.classList.toggle('pannable', view.w < bounds.width - 0.5 || view.h < bounds.height - 0.5);
        // Place names shown from a zoom level up (CSS)
        container.classList.toggle('zoom-towns', zoom >= TOWN_NAMES_ZOOM);
        container.classList.toggle('zoom-villages', zoom >= VILLAGE_NAMES_ZOOM);
        zoomIn.disabled = zoom >= MAX_ZOOM - 0.001;
        zoomOut.disabled = zoomFit.disabled = zoom <= 1.001;
        renderRuler();
    }

    function renderRuler() {
        const pxPerKm = (container.clientWidth / view.w) * (size.width / KM_ACROSS);
        if (!pxPerKm) return;
        const km = rulerKm(pxPerKm);
        const length = km * pxPerKm;
        // Rebuilt only when it changes (zoom, resize), not while panning
        const key = `${km}|${length.toFixed(0)}`;
        if (ruler.dataset.key === key) return;
        ruler.dataset.key = key;
        ruler.replaceChildren(
            h('div', { class: 'ruler-bar', style: `width:${length.toFixed(0)}px` }, ...[0, 1, 2, 3].map(() => h('span'))),
            h(
                'div',
                { class: 'ruler-labels', style: `width:${length.toFixed(0)}px` },
                h('span', {}, '0'),
                h('span', {}, String(km / 2)),
                h('span', {}, `${km} km`),
            ),
        );
    }

    /** Map point under a screen point. */
    function toMap(clientX, clientY) {
        const r = container.getBoundingClientRect();
        return [view.x + ((clientX - r.left) / r.width) * view.w, view.y + ((clientY - r.top) / r.height) * view.h];
    }

    function zoomBy(factor, at = [view.x + view.w / 2, view.y + view.h / 2], gesture = false) {
        if (!bounds) return;
        view = keep(zoomView(view, factor, at, bounds, base));
        if (gesture) slideTo();
        else update();
        moveLens();
    }

    /* ---------- Magnifying glass ---------- */

    let lensOn = false;
    let lensAt = null;
    /**
     * Show or hide the glass, touching the page only when that changes
     * (setting `hidden` again, even to the same value, makes the browser
     * redo the map's layout and repaint it: on every pointer move, that is
     * what made dragging stutter).
     */
    const showLens = (visible) => {
        if (lens.hidden === visible) lens.hidden = !visible;
    };
    function moveLens(e) {
        if (e) lensAt = [e.clientX, e.clientY];
        if (!lensOn || !lensAt || !size) {
            showLens(false);
            return;
        }
        const r = container.getBoundingClientRect();
        const [cx, cy] = lensAt;
        if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) {
            showLens(false);
            return;
        }
        // The glass shows LENS_SIZE px of screen as LENS_SIZE / LENS_ZOOM px
        const [mx, my] = toMap(cx, cy);
        const span = ((LENS_SIZE / r.width) * view.w) / LENS_ZOOM;
        lensView.setAttribute('viewBox', `${mx - span / 2} ${my - span / 2} ${span} ${span}`);
        lens.style.left = `${cx - r.left - LENS_SIZE / 2}px`;
        lens.style.top = `${cy - r.top - LENS_SIZE / 2}px`;
        showLens(true);
    }
    lensToggle.addEventListener('click', () => {
        lensOn = !lensOn;
        lensToggle.setAttribute('aria-pressed', String(lensOn));
        container.classList.toggle('magnifying', lensOn);
        moveLens();
    });
    svg.addEventListener('pointermove', moveLens);
    svg.addEventListener('pointerleave', () => showLens(false));

    /**
     * While the map moves under the pointer (drag, pinch, wheel), its shapes
     * take no pointer events (CSS, .moving): otherwise the browser updates
     * which one is hovered at every frame, repaints them, and draws the map
     * again, which is what made it stutter.
     */
    const moving = (on) => container.classList.toggle('moving', on);

    // Wheel: zoom around the pointer
    let wheelTimer = 0;
    svg.addEventListener(
        'wheel',
        (e) => {
            if (!size) return;
            e.preventDefault();
            const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
            lensAt = [e.clientX, e.clientY];
            zoomBy(Math.exp(-delta * 0.0018), toMap(e.clientX, e.clientY), true);
            // Redrawn sharp once the wheel pauses
            clearTimeout(wheelTimer);
            moving(true);
            wheelTimer = setTimeout(() => {
                moving(false);
                settle();
            }, WHEEL_SETTLE);
        },
        { passive: false },
    );

    // Drag to pan, pinch to zoom. A drag must not also click a province.
    const pointers = new Map();
    let drag = null;
    let pinch = null;
    let dragged = false;
    svg.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        dragged = false;
        if (pointers.size === 1) drag = { start: [e.clientX, e.clientY], view, moving: false, id: e.pointerId };
        if (pointers.size === 2) {
            const [a, b] = [...pointers.values()];
            pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), view };
            drag = null;
            moving(true);
        }
    });
    svg.addEventListener('pointermove', (e) => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pinch && pointers.size === 2) {
            const [a, b] = [...pointers.values()];
            const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
            view = pinch.view;
            const mid = toMap((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
            view = keep(zoomView(pinch.view, distance / pinch.distance, mid, bounds, base));
            dragged = true;
            slideTo();
            return;
        }
        if (!drag || !bounds) return;
        const dx = e.clientX - drag.start[0];
        const dy = e.clientY - drag.start[1];
        if (!drag.moving && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        if (!drag.moving) {
            drag.moving = true;
            svg.setPointerCapture(e.pointerId);
            container.classList.add('panning');
            moving(true);
        }
        dragged = true;
        const r = container.getBoundingClientRect();
        view = keep({ ...drag.view, x: drag.view.x - (dx / r.width) * drag.view.w, y: drag.view.y - (dy / r.height) * drag.view.h });
        slideTo();
        moveLens(e);
    });
    const release = (e) => {
        // The end of a drag or pinch: redraw the map sharp at its new view
        // (a drag only moved it: no need, unless it is near the end of the
        // extra drawn around it)
        if (dragged && (drag?.moving || pinch)) (pinch ? settle : settleIfNeeded)();
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinch = null;
        if (drag?.id === e.pointerId) drag = null;
        container.classList.remove('panning');
        if (pointers.size === 0) moving(false);
    };
    svg.addEventListener('pointerup', release);
    svg.addEventListener('pointercancel', release);
    // A click that ends a drag or pinch is swallowed before the map sees it
    svg.addEventListener(
        'click',
        (e) => {
            if (!dragged) return;
            dragged = false;
            e.stopImmediatePropagation();
        },
        true,
    );

    zoomIn.addEventListener('click', () => zoomBy(1.6));
    zoomOut.addEventListener('click', () => zoomBy(1 / 1.6));
    zoomFit.addEventListener('click', () => {
        view = base;
        update();
    });

    return {
        /**
         * A new map: zoomed out fully.
         * @param {{ width: number, height: number }} map
         * @param {number} [foreignRing] Width of the foreign lands drawn around it.
         */
        setMap(map, foreignRing = 0, countryBox = null) {
            size = { width: map.width, height: map.height };
            ring = foreignRing;
            country = countryBox ?? { x: 0, y: 0, ...size };
            bounds = null; // zoomed out fully
            fit();
        },
        /** Bring a point of the map into view (centred), keeping the zoom. */
        reveal([x, y]) {
            if (!bounds) return;
            const margin = 0.15;
            const inside =
                x > view.x + view.w * margin &&
                x < view.x + view.w * (1 - margin) &&
                y > view.y + view.h * margin &&
                y < view.y + view.h * (1 - margin);
            if (inside) return;
            view = keep({ ...view, x: x - view.w / 2, y: y - view.h / 2 });
            update();
        },
    };
}

/**
 * An SVG filter (#map-ink) that makes lines look drawn with a pen: a small
 * random wobble and a touch of ink spread.
 */
function inkFilter() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'map-ink-defs');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML =
        '<filter id="map-ink" x="-5%" y="-5%" width="110%" height="110%">' +
        '<feTurbulence type="fractalNoise" baseFrequency="0.6" numOctaves="2" seed="5" result="n"/>' +
        '<feDisplacementMap in="SourceGraphic" in2="n" scale="1.8" xChannelSelector="R" yChannelSelector="G" result="d"/>' +
        '<feGaussianBlur in="d" stdDeviation="0.3"/>' +
        '</filter>';
    return svg;
}

/** A small magnifying glass drawn in ink, for the toggle button. */
function magnifierIcon() {
    const icon = document.createElementNS(SVG_NS, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
        '<circle cx="6.5" cy="6.5" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
        '<path d="M9.6 9.6L14 14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';
    return icon;
}

/** A compass rose in ink, north point in red. */
function compassRose() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'map-compass');
    svg.setAttribute('viewBox', '-50 -58 100 112');
    svg.setAttribute('aria-hidden', 'true');
    // Long points (N, E, S, W), each split light/dark like an engraving,
    // short points at 45°, two rings
    const point = (angle, long, dark, light) => {
        const r = long ? 40 : 24;
        const w = long ? 8 : 6;
        const a = (angle * Math.PI) / 180;
        const tip = [Math.sin(a) * r, -Math.cos(a) * r];
        const left = [Math.sin(a - Math.PI / 2) * w, -Math.cos(a - Math.PI / 2) * w];
        const right = [Math.sin(a + Math.PI / 2) * w, -Math.cos(a + Math.PI / 2) * w];
        const f = (p) => p.map((n) => n.toFixed(2)).join(',');
        return `<path d="M0,0L${f(left)}L${f(tip)}Z" fill="${light}"/><path d="M0,0L${f(right)}L${f(tip)}Z" fill="${dark}"/>`;
    };
    // Faded inks, as printed on the map
    const ink = '#3a2c1e';
    const paper = '#e9dcbc';
    const red = '#8e3426';
    svg.innerHTML = [
        '<circle r="30" fill="none" stroke="#2a2017" stroke-width="0.8"/>',
        '<circle r="33" fill="none" stroke="#2a2017" stroke-width="0.5" stroke-dasharray="1.5 2"/>',
        ...[45, 135, 225, 315].map((a) => point(a, false, ink, paper)),
        ...[90, 180, 270].map((a) => point(a, true, ink, paper)),
        point(0, true, red, '#b8624f'),
        `<circle r="2.6" fill="${paper}" stroke="${ink}" stroke-width="0.8"/>`,
        `<text y="-45" text-anchor="middle" class="compass-n">N</text>`,
    ].join('');
    // Outlines of the points, so the light halves read on light paper
    for (const p of svg.querySelectorAll('path')) {
        p.setAttribute('stroke', ink);
        p.setAttribute('stroke-width', '0.6');
        p.setAttribute('stroke-linejoin', 'round');
    }
    return svg;
}
