import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { start, register } from './helpers/server.js';
import { generateMap } from '../engine/mapgen.js';
import { deployUnits } from '../engine/units.js';
import { settleGame } from '../engine/turn.js';

/** Largest save accepted (php/lib/save.php). */
const MAX_SAVE_BYTES = 1024 * 1024;

const game = (extra = {}) => ({
    tasks: [
        {
            id: 't1',
            title: 'Essay',
            severity: 3,
            recurring: false,
            dueAt: '2026-11-20T22:59:00.000Z',
            createdAt: '2026-11-15T10:00:00.000Z',
            completedAt: null,
            doneOn: [],
        },
    ],
    ledger: { balance: 0, settledThrough: '2026-11-14' },
    campaign: { seed: 'abc123', units: [], nextId: 1, numbers: {} },
    timeZone: 'UTC',
    ...extra,
});

describe('save API', () => {
    let srv;
    let c;
    beforeEach(async () => {
        srv = await start();
        srv.now = new Date('2026-11-15T12:00:00Z');
        c = srv.client();
        await register(c);
    });
    afterEach(() => srv.close());

    it('needs a login', async () => {
        const anon = srv.client();
        expect((await anon.get('/api/save')).status).toBe(401);
        expect((await anon.post('/api/save', { data: game(), version: 0 })).status).toBe(401);
    });

    it('starts empty, then stores and returns the game with a growing version', async () => {
        expect((await c.get('/api/save')).body).toEqual({ data: null, version: 0, updatedAt: null });
        const first = await c.post('/api/save', { data: game(), version: 0 });
        expect(first.status).toBe(200);
        expect(first.body.version).toBe(1);
        const second = await c.post('/api/save', { data: game({ tasks: [] }), version: 1 });
        expect(second.body.version).toBe(2);
        const loaded = (await c.get('/api/save')).body;
        expect(loaded).toMatchObject({ version: 2, data: { tasks: [] } });
        expect(loaded.updatedAt).toEqual(expect.any(String));
    });

    it('gives the game back exactly as sent (empty objects and lists, numbers)', async () => {
        const data = game({ campaign: { seed: 's', units: [], nextId: 1, numbers: {}, extra: { list: [], nested: {} } } });
        data.ledger.balance = 0;
        await c.post('/api/save', { data, version: 0 });
        expect((await c.get('/api/save')).body.data).toEqual(data);
        await c.post('/api/save', { data: { ...data, ledger: { balance: 0.5, settledThrough: '2026-11-14' } }, version: 1 });
        expect((await c.get('/api/save')).body.data.ledger.balance).toBe(0);
    });

    it('refuses a save based on an outdated version and returns the current one', async () => {
        await c.post('/api/save', { data: game(), version: 0 });
        await c.post('/api/save', { data: game({ tasks: [] }), version: 1 });
        // A second device still on version 1
        const stale = await c.post('/api/save', { data: game(), version: 1 });
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ version: 2, data: { tasks: [] } });
        // Two "first saves": only one wins
        const other = srv.client();
        await register(other, 'second');
        const a = await other.post('/api/save', { data: game(), version: 0 });
        const b = await other.post('/api/save', { data: game(), version: 0 });
        expect([a.status, b.status]).toEqual([200, 409]);
    });

    it('keeps each user’s game separate', async () => {
        await c.post('/api/save', { data: game(), version: 0 });
        const other = srv.client();
        await register(other, 'second');
        expect((await other.get('/api/save')).body.data).toBeNull();
    });

    it('validates the body: version, shape, size and content type', async () => {
        expect((await c.post('/api/save', { data: game(), version: -1 })).status).toBe(400);
        expect((await c.post('/api/save', { data: game(), version: '1' })).status).toBe(400);
        expect((await c.post('/api/save', { data: [], version: 0 })).status).toBe(400);
        expect((await c.post('/api/save', { data: game({ tasks: null }), version: 0 })).status).toBe(400);
        expect((await c.post('/api/save', { data: game({ ledger: {} }), version: 0 })).status).toBe(400);
        expect((await c.post('/api/save', { data: game({ ledger: { balance: 1, settledThrough: 'soon' } }), version: 0 })).status).toBe(
            400,
        );
        expect((await c.post('/api/save', { data: game({ campaign: { units: [] } }), version: 0 })).status).toBe(400);
        expect((await c.post('/api/save', { data: game({ campaign: null }), version: 0 })).status).toBe(200);
        const huge = game({ tasks: [{ title: 'x'.repeat(MAX_SAVE_BYTES) }] });
        expect((await c.post('/api/save', { data: huge, version: 1 })).status).toBe(413);
        expect((await c.post('/api/save', 'data=1', { 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    });

    it('deletes the save with the account', async () => {
        await c.post('/api/save', { data: game(), version: 0 });
        srv.db.exec('PRAGMA foreign_keys = ON; DELETE FROM users');
        expect(srv.db.prepare('SELECT COUNT(*) AS n FROM saves').get().n).toBe(0);
    });
});

describe('what a save may claim', () => {
    let srv;
    let c;
    /** Save `data` over the current save; returns what the server kept. */
    async function save(data) {
        const { version } = (await c.get('/api/save')).body;
        expect((await c.post('/api/save', { data, version })).status).toBe(200);
        return (await c.get('/api/save')).body.data;
    }

    beforeEach(async () => {
        srv = await start();
        srv.now = new Date('2026-11-15T12:00:00Z');
        c = srv.client();
        await register(c);
    });
    afterEach(() => srv.close());

    it('starts a new game from zero points', async () => {
        expect((await save(game({ ledger: { balance: 500, settledThrough: '2026-11-14' } }))).ledger).toEqual({
            balance: 0,
            settledThrough: '2026-11-14',
        });
    });

    it('adds points only with newly settled days, up to 60 a day', async () => {
        await save(game());
        // Same day settled: no new points; spending is fine
        expect((await save(game({ ledger: { balance: 99, settledThrough: '2026-11-14' } }))).ledger.balance).toBe(0);
        srv.now = new Date('2026-11-17T09:00:00Z');
        // Two days later: up to 120
        expect((await save(game({ ledger: { balance: 30, settledThrough: '2026-11-16' } }))).ledger).toEqual({
            balance: 30,
            settledThrough: '2026-11-16',
        });
        srv.now = new Date('2026-11-18T09:00:00Z');
        expect((await save(game({ ledger: { balance: 1000, settledThrough: '2026-11-17' } }))).ledger.balance).toBe(90);
        expect((await save(game({ ledger: { balance: 12, settledThrough: '2026-11-17' } }))).ledger.balance).toBe(12);
    });

    it('never moves the settled day back, nor past the player’s today', async () => {
        await save(game());
        expect((await save(game({ ledger: { balance: 0, settledThrough: '2026-01-01' } }))).ledger.settledThrough).toBe('2026-11-14');
        expect((await save(game({ ledger: { balance: 0, settledThrough: null } }))).ledger.settledThrough).toBe('2026-11-14');
        expect((await save(game({ ledger: { balance: 999, settledThrough: '2030-01-01' } }))).ledger).toEqual({
            balance: 60,
            settledThrough: '2026-11-15',
        });
    });

    it('uses the player’s time zone for today', async () => {
        // 12:00 UTC on the 15th is already the 16th in Kiribati (UTC+14)
        const kiribati = await save(game({ timeZone: 'Pacific/Kiritimati', ledger: { balance: 0, settledThrough: '2026-12-01' } }));
        expect(kiribati.ledger.settledThrough).toBe('2026-11-16');
        // An unknown zone counts as UTC
        const other = srv.client();
        await register(other, 'nowhere');
        c = other;
        expect(
            (await save(game({ timeZone: 'Mars/Olympus', ledger: { balance: 0, settledThrough: '2026-12-01' } }))).ledger.settledThrough,
        ).toBe('2026-11-15');
    });

    it('brings task dates back from the future', async () => {
        const future = '2027-01-01T00:00:00.000Z';
        const [t] = (await save(game({ tasks: [{ ...game().tasks[0], createdAt: future, completedAt: future }] }))).tasks;
        expect(t.createdAt).toBe('2026-11-15T12:00:00.000Z');
        expect(t.completedAt).toBe('2026-11-15T12:00:00.000Z');
        // A few minutes of clock difference are fine
        const soon = '2026-11-15T12:01:00.000Z';
        expect((await save(game({ tasks: [{ ...game().tasks[0], completedAt: soon }] }))).tasks[0].completedAt).toBe(soon);
    });

    it('accepts the days the browser settles with the engine', async () => {
        const map = generateMap({ seed: 'browser-turn' });
        const campaign = deployUnits(map);
        let state = { tasks: [], ledger: { balance: 0, settledThrough: null }, campaign };
        // First load: the day count starts, without back-pay
        state = settleGame(state, { now: srv.now, map }).state;
        expect(state.ledger).toEqual({ balance: 0, settledThrough: '2026-11-14' });
        await save({ ...state, timeZone: 'UTC' });
        // Two days later
        srv.now = new Date('2026-11-17T09:00:00Z');
        const { state: after, settlement } = settleGame(state, { now: srv.now, map });
        expect(settlement.granted.map((g) => g.day)).toEqual(['2026-11-15', '2026-11-16']);
        expect(after.ledger.balance).toBeGreaterThan(0);
        const kept = await save({ ...after, timeZone: 'UTC' });
        expect(kept.ledger).toEqual(after.ledger);
        expect(kept.campaign).toEqual(after.campaign);
    });

    it('resets: the save is forgotten and the next one starts from version 0 and zero points', async () => {
        await c.post('/api/save', { data: game(), version: 0 });
        expect((await srv.client().post('/api/save/reset', {})).status).toBe(401);
        expect((await c.post('/api/save/reset', {})).status).toBe(204);
        expect((await c.get('/api/save')).body).toEqual({ data: null, version: 0, updatedAt: null });
        const fresh = await c.post('/api/save', { data: game({ ledger: { balance: 50, settledThrough: null } }), version: 0 });
        expect(fresh.body.version).toBe(1);
        expect((await c.get('/api/save')).body.data.ledger.balance).toBe(0);
    });
});
