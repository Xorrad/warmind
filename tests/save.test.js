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

    it('keeps the onboarding tour’s progress', async () => {
        const data = game({ tutorial: { status: 'active', step: 'move' } });
        await c.post('/api/save', { data, version: 0 });
        expect((await c.get('/api/save')).body.data.tutorial).toEqual({ status: 'active', step: 'move' });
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
        expect((await c.post('/api/save', { data: game({ tutorial: 'done' }), version: 0 })).status).toBe(400);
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

    it('starts a new game without starting points from zero points', async () => {
        expect((await save(game({ ledger: { balance: 500, settledThrough: '2026-11-14' } }))).ledger).toEqual({
            balance: 0,
            settledThrough: '2026-11-14',
        });
    });

    const withSetup = (points, balance) =>
        game({
            ledger: { balance, settledThrough: '2026-11-14' },
            campaign: { seed: 'abc123', units: [], nextId: 1, numbers: {}, setup: { size: 'small', factions: 4, points } },
        });

    it("starts a new campaign with its setup's starting points, no more", async () => {
        expect((await save(withSetup(20, 20))).ledger.balance).toBe(20);
        await c.post('/api/save/reset', {});
        expect((await save(withSetup(20, 500))).ledger.balance).toBe(20);
        await c.post('/api/save/reset', {});
        // Never more than the starting points slider allows (engine/config.js SETUP)
        expect((await save(withSetup(500, 500))).ledger.balance).toBe(100);
    });

    it('gives the starting points once, when the campaign starts', async () => {
        // A save without a campaign yet, then the campaign starts
        await save(game({ campaign: null }));
        expect((await save(withSetup(30, 30))).ledger.balance).toBe(30);
        // Spent: the campaign's setup does not give them back
        expect((await save(withSetup(30, 0))).ledger.balance).toBe(0);
        expect((await save(withSetup(30, 30))).ledger.balance).toBe(0);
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

    it('adds what a newly completed project pays, once, up to 5 per severity point of its tasks', async () => {
        await save(game());
        // The project's task: severity 3, so the medal may bring up to 15
        const tasks = [{ ...game().tasks[0], projectId: 'p', completedAt: '2026-11-14T10:00:00.000Z' }];
        const medal = (points) => ({ id: 'medal-p', projectId: 'p', title: 'Thesis', tasks: 1, points, awardedOn: '2026-11-15' });
        const claim = (balance, points) =>
            save(game({ tasks, medals: [medal(points)], ledger: { balance, settledThrough: '2026-11-14' } }));
        expect((await claim(15, 15)).ledger.balance).toBe(15);
        // Already counted: nothing more
        expect((await claim(30, 15)).ledger.balance).toBe(15);
    });

    it('never adds more than the project’s tasks allow, nor more than the medal claims', async () => {
        await save(game());
        const tasks = [{ ...game().tasks[0], projectId: 'p', completedAt: '2026-11-14T10:00:00.000Z' }];
        const medal = (id, points) => ({ id, projectId: 'p', title: 'Thesis', tasks: 1, points, awardedOn: '2026-11-15' });
        const saved = await save(game({ tasks, medals: [medal('m1', 500)], ledger: { balance: 500, settledThrough: '2026-11-14' } }));
        expect(saved.ledger.balance).toBe(15);
        const other = await save(
            game({ tasks, medals: [medal('m1', 500), medal('m2', 4)], ledger: { balance: 100, settledThrough: '2026-11-14' } }),
        );
        expect(other.ledger.balance).toBe(19);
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

    it('brings project dates back from the future, and drops medals won in the future', async () => {
        const future = '2027-01-01T00:00:00.000Z';
        const project = { id: 'p', title: 'Thesis', createdAt: future, completedAt: future };
        const medal = (awardedOn) => ({ id: `m-${awardedOn}`, projectId: 'p', title: 'Thesis', tier: 'gold', tasks: 6, awardedOn });
        const kept = await save(game({ projects: [project], medals: [medal('2026-11-15'), medal('2026-11-16')] }));
        expect(kept.projects[0]).toMatchObject({ createdAt: '2026-11-15T12:00:00.000Z', completedAt: '2026-11-15T12:00:00.000Z' });
        expect(kept.medals.map((m) => m.awardedOn)).toEqual(['2026-11-15']);
        // Lists or nothing
        const { version } = (await c.get('/api/save')).body;
        expect((await c.post('/api/save', { data: game({ projects: {} }), version })).status).toBe(400);
    });

    it('keeps the ceasefires of settled days as they were, but lets them end early', async () => {
        const cf = (from, to, shifted = []) => ({ from, to, shifted });
        // Today is the 15th, settled through the 14th: one from today is the player's
        const first = await save(game({ ceasefires: [cf('2026-11-15', '2026-11-20', ['t1'])] }));
        expect(first.ceasefires).toEqual([cf('2026-11-15', '2026-11-20', ['t1'])]);
        // One over past days is refused; so is one too long
        const past = await save(game({ ceasefires: [cf('2026-11-15', '2026-11-20', ['t1']), cf('2026-11-01', '2026-11-03')] }));
        expect(past.ceasefires).toEqual([cf('2026-11-15', '2026-11-20', ['t1'])]);
        expect((await save(game({ ceasefires: [cf('2026-11-15', '2026-12-31')] }))).ceasefires).toEqual([]);

        // Days later, with its first days settled: it can only end early, not before them nor later
        await save(game({ ceasefires: [cf('2026-11-15', '2026-11-20', ['t1'])] }));
        srv.now = new Date('2026-11-18T09:00:00Z');
        const settled = { ledger: { balance: 0, settledThrough: '2026-11-17' } };
        await save(game({ ...settled, ceasefires: [cf('2026-11-15', '2026-11-20', ['t1'])] }));
        const removed = await save(game({ ...settled, ceasefires: [] }));
        expect(removed.ceasefires).toEqual([cf('2026-11-15', '2026-11-17', ['t1'])]);
        const longer = await save(game({ ...settled, ceasefires: [cf('2026-11-15', '2026-11-25', ['t1'])] }));
        expect(longer.ceasefires).toEqual([cf('2026-11-15', '2026-11-17', ['t1'])]);
        // Lists or nothing
        const { version } = (await c.get('/api/save')).body;
        expect((await c.post('/api/save', { data: game({ ceasefires: {} }), version })).status).toBe(400);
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
        // A new campaign after a reset starts with its starting points
        await c.post('/api/save/reset', {});
        const data = game({ campaign: { seed: 's', units: [], nextId: 1, numbers: {}, setup: { points: 20 } } });
        await c.post('/api/save', { data: { ...data, ledger: { balance: 20, settledThrough: null } }, version: 0 });
        expect((await c.get('/api/save')).body.data.ledger.balance).toBe(20);
    });
});
