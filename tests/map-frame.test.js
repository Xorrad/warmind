import { describe, it, expect } from 'vitest';
import { zoomView, clampView, baseView, rulerKm, MAX_ZOOM } from '../client/js/ui/map-frame.js';

const size = { width: 1600, height: 1000 };
const whole = { x: 0, y: 0, w: 1600, h: 1000 };
// A sheet with the map's own proportions: the base view is the whole map
const base = whole;

describe('zoomView', () => {
    it('keeps the point under the pointer in place', () => {
        const at = [400, 250];
        const v = zoomView(whole, 2, at, size, base);
        expect(v.w).toBe(800);
        expect(v.h).toBe(500);
        // The point is at the same fraction of the view before and after
        expect((at[0] - v.x) / v.w).toBeCloseTo(at[0] / whole.w);
        expect((at[1] - v.y) / v.h).toBeCloseTo(at[1] / whole.h);
    });

    it('never zooms out past the whole map, nor in past MAX_ZOOM', () => {
        expect(zoomView(whole, 0.5, [800, 500], size, base)).toEqual(whole);
        const deep = zoomView(whole, 100, [800, 500], size, base);
        expect(deep.w).toBeCloseTo(size.width / MAX_ZOOM);
        expect(deep.h / deep.w).toBeCloseTo(size.height / size.width);
    });

    it('stays inside the map when zooming near an edge', () => {
        const v = zoomView(whole, 3, [1590, 990], size, base);
        expect(v.x + v.w).toBeLessThanOrEqual(size.width + 1e-9);
        expect(v.y + v.h).toBeLessThanOrEqual(size.height + 1e-9);
    });
});

describe('baseView', () => {
    it('covers a narrower sheet: full height, centred, sides cropped', () => {
        const v = baseView(size, 1.25);
        expect(v).toEqual({ x: 175, y: 0, w: 1250, h: 1000 });
    });

    it('covers a wider sheet: full width, centred, top and bottom cropped', () => {
        const v = baseView(size, 2);
        expect(v).toEqual({ x: 0, y: 100, w: 1600, h: 800 });
    });

    it('zooming out never goes past it, and keeps its proportions', () => {
        const b = baseView(size, 1.25);
        const v = zoomView({ ...b, w: 500, h: 400 }, 0.01, [800, 500], size, b);
        expect(v.w).toBeCloseTo(b.w);
        expect(v.h).toBeCloseTo(b.h);
        expect(zoomView(b, 100, [800, 500], size, b).w).toBeCloseTo(b.w / MAX_ZOOM);
    });
});

describe('baseView contain', () => {
    it('keeps all of the bounds in view, centred', () => {
        expect(baseView(size, 2, 'contain')).toEqual({ x: -200, y: 0, w: 2000, h: 1000 });
        expect(baseView(size, 1.25, 'contain')).toEqual({ x: 0, y: -140, w: 1600, h: 1280 });
    });

    it('a view larger than the bounds is centred by clampView', () => {
        expect(clampView({ x: 50, y: 0, w: 2000, h: 1000 }, size)).toEqual({ x: -200, y: 0, w: 2000, h: 1000 });
    });
});

describe('clampView', () => {
    it('allows the blank margin around the map', () => {
        const padded = { x: -40, y: -40, width: 1680, height: 1080 };
        expect(clampView({ x: -100, y: 900, w: 400, h: 250 }, padded)).toEqual({ x: -40, y: 790, w: 400, h: 250 });
        expect(baseView(padded, 1.25)).toEqual({ x: 125, y: -40, w: 1350, h: 1080 });
    });

    it('pulls a view back inside the map', () => {
        expect(clampView({ x: -50, y: 900, w: 400, h: 250 }, size)).toEqual({ x: 0, y: 750, w: 400, h: 250 });
    });
});

describe('rulerKm', () => {
    it('picks a round length of at least 80 px', () => {
        expect(rulerKm(1)).toBe(100);
        expect(rulerKm(0.5)).toBe(200);
        expect(rulerKm(4)).toBe(20);
        for (const pxPerKm of [0.2, 0.7, 1.3, 3, 9]) expect(rulerKm(pxPerKm) * pxPerKm).toBeGreaterThanOrEqual(80);
    });
});
