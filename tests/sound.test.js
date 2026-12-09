import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { CLIPS } from '../client/js/ui/sound.js';

const folder = new URL('../client/assets/sounds/', import.meta.url);
const files = fs.readdirSync(folder).filter((f) => f.endsWith('.mp3'));
const credits = fs.readFileSync(new URL('CREDITS.md', folder), 'utf8');
const names = CLIPS;

describe('sound clips', () => {
    it('are all there, and every file is used', () => {
        expect(names.map((n) => `${n}.mp3`).sort()).toEqual([...files].sort());
    });

    it('are credited', () => {
        for (const name of names) {
            // (by name, or within a range like `gun-1` … `gun-3`)
            const [, base] = name.match(/^(.*?)(-\d+)?$/);
            expect(credits.includes(`\`${name}\``) || credits.includes(`\`${base}-1\` …`)).toBe(true);
        }
    });

    it('are small (short cues)', () => {
        for (const f of files) expect(fs.statSync(new URL(f, folder)).size).toBeLessThan(64 * 1024);
    });
});
