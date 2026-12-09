import { describe, it, expect } from 'vitest';
import { designMedal, uniqueMedal, medalKey, RIBBON_COLOURS } from '../engine/medals.js';

describe('medal designs', () => {
    it('are drawn from their seed, the same every time', () => {
        expect(designMedal('abc')).toEqual(designMedal('abc'));
        expect(designMedal('abc')).not.toEqual(designMedal('abd'));
    });

    it('are well formed, with Soviet-style names and symmetric ribbons', () => {
        for (let i = 0; i < 300; i++) {
            const d = designMedal(`s${i}`);
            expect(['disc', 'star', 'rayed', 'pentagon', 'cog', 'wreath']).toContain(d.shape);
            expect(['gold', 'silver', 'bronze', 'copper']).toContain(d.metal);
            expect(['star', 'hammer', 'cog', 'wheat', 'torch']).toContain(d.emblem);
            expect(d.name).toMatch(/^(Order of the \w+ \w+|Medal «For [\w ]+»)$/);
            expect(d.ribbon).toEqual([...d.ribbon].reverse());
            for (const c of d.ribbon) expect(RIBBON_COLOURS).toHaveProperty(c);
            // No two neighbouring stripes of one colour
            for (let k = 1; k < d.ribbon.length; k++) expect(d.ribbon[k]).not.toBe(d.ribbon[k - 1]);
            // A star never bears a star
            if (d.shape === 'star' || d.shape === 'rayed') expect(d.emblem).not.toBe('star');
        }
    });

    it('vary: many looks and names', () => {
        const designs = Array.from({ length: 200 }, (_, i) => designMedal(`v${i}`));
        expect(new Set(designs.map(medalKey)).size).toBe(200);
        expect(new Set(designs.map((d) => d.name)).size).toBeGreaterThan(100);
        expect(new Set(designs.map((d) => d.shape)).size).toBe(6);
    });

    it('a new one differs from those taken, in look and in name', () => {
        const taken = [];
        for (let i = 0; i < 60; i++) taken.push(uniqueMedal('same seed', taken));
        expect(new Set(taken.map(medalKey)).size).toBe(60);
        expect(new Set(taken.map((d) => d.name)).size).toBe(60);
        // Untaken: the seed's own design
        expect(uniqueMedal('x', [])).toEqual(designMedal('x'));
    });
});
