import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { readPlaylist, shuffled, mediaInfo } from '../client/js/ui/music.js';
import { createRng } from '../engine/rng.js';

describe('readPlaylist', () => {
    it('keeps the well-formed tracks', () => {
        expect(
            readPlaylist([
                { file: 'march.ogg', title: ' The march ', credit: 'A band, public domain' },
                { file: 'waltz.mp3' },
                { file: 'quiet.ogg', title: '', credit: ' ' },
            ]),
        ).toEqual([
            { file: 'march.ogg', title: 'The march', credit: 'A band, public domain' },
            { file: 'waltz.mp3', title: 'waltz.mp3' },
            { file: 'quiet.ogg', title: 'quiet.ogg' },
        ]);
    });

    it('drops anything else: no list, paths, hidden files, missing names', () => {
        for (const data of [null, {}, 'x', 3]) expect(readPlaylist(data)).toEqual([]);
        expect(readPlaylist([{ file: '../secret.ogg' }, { file: 'a/b.ogg' }, { file: '.hidden' }, { title: 'no file' }, null, 4])).toEqual(
            [],
        );
    });
});

describe('shuffled', () => {
    it('plays every track once', () => {
        const rng = createRng('music');
        for (const count of [0, 1, 2, 7]) {
            expect([...shuffled(count, rng.next)].sort((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, i) => i));
        }
    });

    it('does not start with the track just played', () => {
        const rng = createRng('again');
        for (let i = 0; i < 200; i++) expect(shuffled(3, rng.next, 1)[0]).not.toBe(1);
        expect(shuffled(1, Math.random, 0)).toEqual([0]);
    });
});

describe('the playlist', () => {
    const folder = new URL('../client/assets/music/', import.meta.url);
    const tracks = readPlaylist(JSON.parse(fs.readFileSync(new URL('playlist.json', folder), 'utf8')));
    const credits = fs.readFileSync(new URL('CREDITS.md', folder), 'utf8');

    it('lists every music file, each credited, and nothing missing', () => {
        const files = fs.readdirSync(folder).filter((f) => /\.(mp3|ogg)$/.test(f));
        expect(tracks.map((t) => t.file).sort()).toEqual(files.sort());
        for (const t of tracks) {
            expect(t.credit).toBeTruthy();
            expect(credits).toContain(`\`${t.file}\``);
        }
    });

    it('stays small (background tracks, under 2 MB each)', () => {
        for (const t of tracks) expect(fs.statSync(new URL(t.file, folder)).size).toBeLessThan(2 * 1024 * 1024);
    });
});

describe('mediaInfo', () => {
    it('splits the piece from its composer', () => {
        expect(mediaInfo({ title: 'Clair de lune (Debussy)' })).toEqual({
            title: 'Clair de lune',
            artist: 'Debussy',
            album: 'WarMind radio',
        });
        expect(mediaInfo({ title: 'Nocturne in E-flat major, Op. 9 No. 2 (Chopin)' }).title).toBe('Nocturne in E-flat major, Op. 9 No. 2');
        expect(mediaInfo({ title: 'A march' })).toEqual({ title: 'A march', artist: '', album: 'WarMind radio' });
    });
});
