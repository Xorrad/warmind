import { describe, it, expect } from 'vitest';
import { clock, screenLines } from '../client/js/ui/radio.js';

describe('clock', () => {
    it('shows minutes and seconds', () => {
        expect(clock(0)).toBe('0:00');
        expect(clock(187.9)).toBe('3:07');
        expect(clock(NaN)).toBe('0:00');
        expect(clock(-4)).toBe('0:00');
    });
});

describe('screenLines', () => {
    const state = { tracks: 4, started: true, paused: false, title: 'CLAIR DE LUNE', at: 65, of: 300 };

    it('shows the track and its time', () => {
        expect(screenLines(state)).toEqual(['CLAIR DE LUNE', '▶ 1:05 / 5:00']);
        expect(screenLines({ ...state, of: 0 })[1]).toBe('▶ 1:05');
    });

    it('says when paused, between tracks, before the start, without music', () => {
        expect(screenLines({ ...state, paused: true })).toEqual(['CLAIR DE LUNE', '❚❚ 1:05']);
        expect(screenLines({ ...state, title: null })[0]).toBe('TUNING…');
        expect(screenLines({ ...state, started: false })[1]).toContain('PRESS PLAY');
        expect(screenLines({ ...state, tracks: 0 })[0]).toBe('NO SIGNAL');
    });
});
