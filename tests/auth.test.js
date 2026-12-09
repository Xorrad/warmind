import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { start, solve, register, leadingZeroBits } from './helpers/server.js';

describe('auth API', () => {
    let srv;
    beforeAll(async () => (srv = await start()));
    afterAll(() => srv.close());

    it('validates usernames and passwords', async () => {
        const cases = [
            ['ab', 'long enough pass', /Usernames/],
            ['bad name!', 'long enough pass', /Usernames/],
            ['shorty', 'short', /at least/],
            ['longpass', 'x'.repeat(73), /72 bytes/],
            ['general7', 'my-GENERAL7-pass', /username/],
        ];
        for (const [username, password, error] of cases) {
            const res = await register(srv.client(), username, password);
            expect(res.status, username).toBe(400);
            expect(res.body.error, username).toMatch(error);
        }
    });

    it('registers, keeps the session, logs out and logs back in', async () => {
        const c = srv.client();
        const reg = await register(c, 'general');
        expect(reg.status).toBe(201);
        expect(reg.body.user).toMatchObject({ username: 'general', id: expect.any(Number) });
        expect(reg.body.user).not.toHaveProperty('passwordHash');
        expect(reg.setCookie).toMatch(/HttpOnly/i);
        expect(reg.setCookie).toMatch(/SameSite=Lax/i);

        expect((await c.get('/api/auth/me')).body.user.username).toBe('general');
        expect((await c.post('/api/auth/logout', {})).status).toBe(204);
        expect((await c.get('/api/auth/me')).status).toBe(401);

        const login = await c.post('/api/auth/login', { username: 'GENERAL', password: 'correct horse battery', website: '' });
        expect(login.status).toBe(200);
        expect((await c.get('/api/auth/me')).body.user.username).toBe('general');
    });

    it('stores a bcrypt hash, never the password, and only a hash of the session token', async () => {
        const c = srv.client();
        await register(c, 'hashed');
        const row = srv.db.prepare("SELECT password_hash FROM users WHERE username = 'hashed'").get();
        expect(row.password_hash).toMatch(/^\$2[aby]\$/);
        expect(row.password_hash).not.toContain('correct horse');
        const token = c.cookie.split('=')[1];
        const sids = srv.db
            .prepare('SELECT sid FROM sessions')
            .all()
            .map((r) => r.sid);
        expect(sids).not.toContain(token);
        expect(sids).toContain(crypto.createHash('sha256').update(token).digest('hex'));
    });

    it('logs in users whose hash was made by the Node.js version ($2b$), and upgrades it', async () => {
        // bcrypt (Node) hash of "correct horse battery", cost 4
        const nodeHash = '$2b$04$WX54rj.zp5OpdjOVRFo.CeOlAuhUUkS5AxBvuotOURbIYdvbdzDRG';
        srv.db.prepare("INSERT INTO users (username, username_key, password_hash) VALUES ('veteran', 'veteran', ?)").run(nodeHash);
        const res = await srv.client().post('/api/auth/login', { username: 'veteran', password: 'correct horse battery' });
        expect(res.status).toBe(200);
        expect(srv.db.prepare("SELECT password_hash FROM users WHERE username = 'veteran'").get().password_hash).toMatch(/^\$2y\$04\$/);
    });

    it('gives a new session token at login (no fixation)', async () => {
        const c = srv.client();
        await register(c, 'fixation');
        const before = c.cookie;
        await c.post('/api/auth/logout', {});
        await c.post('/api/auth/login', { username: 'fixation', password: 'correct horse battery' });
        expect(c.cookie).not.toBe(before);
        expect(c.cookie).toMatch(/^warmind_session=[0-9a-f]{64}$/);
    });

    it('remembers the login for 30 days only when asked', async () => {
        await register(srv.client(), 'remembered');
        const login = (remember) =>
            srv.client().post('/api/auth/login', { username: 'remembered', password: 'correct horse battery', remember });
        const days = (setCookie) => (Date.parse(/expires=([^;]+)/i.exec(setCookie)[1]) - Date.now()) / 86_400_000;
        // Remembered: a cookie that outlives the browser, for 30 days
        const kept = await login(true);
        expect(days(kept.setCookie)).toBeGreaterThan(29);
        // Not remembered (the default): a browser-session cookie
        const brief = await login(false);
        expect(brief.setCookie).not.toMatch(/expires=|max-age=/i);
        expect(
            (await srv.client().post('/api/auth/login', { username: 'remembered', password: 'correct horse battery' })).setCookie,
        ).not.toMatch(/expires=/i);
    });

    it('ends a session that is not remembered a day after the last visit', async () => {
        const remembered = srv.client();
        await register(remembered, 'longstay');
        const brief = srv.client();
        await brief.post('/api/auth/login', { username: 'longstay', password: 'correct horse battery', remember: false });
        expect((await brief.get('/api/auth/me')).status).toBe(200);
        srv.now = new Date(Date.now() + 25 * 3600_000);
        try {
            expect((await brief.get('/api/auth/me')).status).toBe(401);
            expect((await remembered.get('/api/auth/me')).status).toBe(200);
        } finally {
            srv.now = null;
        }
    });

    it('is not fooled by the cookie of the Node.js version, and clears it', async () => {
        const c = srv.client();
        await register(c, 'migrated');
        const headers = { Cookie: `warmind.sid=s%3Aold-session.signature; ${c.cookie}` };
        const me = await c.get('/api/auth/me', headers);
        expect(me.status).toBe(200);
        const login = await c.post('/api/auth/login', { username: 'migrated', password: 'correct horse battery' }, headers);
        expect(login.headers.getSetCookie().some((h) => /^warmind\.sid=;.*expires=/i.test(h) || /^warmind\.sid=deleted/i.test(h))).toBe(
            true,
        );
    });

    it('refuses taken (case-insensitive) usernames', async () => {
        await register(srv.client(), 'Taken');
        expect((await register(srv.client(), 'taken')).status).toBe(409);
    });

    it('answers the same for an unknown user and a wrong password', async () => {
        await register(srv.client(), 'known');
        const unknown = await srv.client().post('/api/auth/login', { username: 'nobody', password: 'whatever pass' });
        const wrong = await srv.client().post('/api/auth/login', { username: 'known', password: 'whatever pass' });
        expect(unknown.status).toBe(401);
        expect(wrong.status).toBe(401);
        expect(unknown.body).toEqual(wrong.body);
    });

    it('rejects non-JSON posts and malformed JSON', async () => {
        const c = srv.client();
        expect(
            (await c.post('/api/auth/login', 'username=a&password=b', { 'Content-Type': 'application/x-www-form-urlencoded' })).status,
        ).toBe(415);
        expect((await c.post('/api/auth/login', '{bad json')).status).toBe(400);
    });

    it('deletes an account (with its password) and its save and sessions, never another', async () => {
        const c = srv.client();
        const other = srv.client();
        await register(c, 'leaving');
        await register(other, 'staying');
        const second = srv.client();
        await second.post('/api/auth/login', { username: 'leaving', password: 'correct horse battery', website: '' });
        await c.post('/api/save', { data: { tasks: [], ledger: { balance: 0, settledThrough: null }, campaign: null }, version: 0 });

        expect((await srv.client().post('/api/auth/delete', { password: 'correct horse battery' })).status).toBe(401);
        const wrong = await c.post('/api/auth/delete', { password: 'wrong' });
        expect(wrong.status).toBe(403);
        expect((await c.get('/api/auth/me')).status).toBe(200);

        expect((await c.post('/api/auth/delete', { password: 'correct horse battery' })).status).toBe(204);
        expect((await c.get('/api/auth/me')).status).toBe(401);
        expect((await second.get('/api/auth/me')).status).toBe(401);
        expect(srv.db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'leaving'").get().n).toBe(0);
        expect(srv.db.prepare('SELECT COUNT(*) AS n FROM saves').get().n).toBe(0);
        expect((await other.get('/api/auth/me')).body.user.username).toBe('staying');
        // The name is free again
        expect((await register(srv.client(), 'leaving')).status).toBe(201);
    });

    it('answers 404 for unknown routes and methods', async () => {
        expect((await srv.client().get('/api/nope')).status).toBe(404);
        expect((await srv.client().get('/api/auth/login')).status).toBe(404);
    });
});

describe('anti-bot', () => {
    let srv;
    afterAll(() => srv?.close());

    it('rejects a filled honeypot, and wrong, missing, forged and reused challenges', async () => {
        srv = await start();
        expect((await register(srv.client(), 'botname', 'long enough pass', { website: 'http://spam' })).status).toBe(400);
        await register(srv.client(), 'general');
        expect(
            (await srv.client().post('/api/auth/login', { username: 'general', password: 'correct horse battery', website: 'x' })).status,
        ).toBe(401);

        const c = srv.client();
        const challenge = (await c.get('/api/auth/challenge')).body;
        const body = (extra) => ({ username: 'player1', password: 'long enough pass', challenge, nonce: solve(challenge), ...extra });
        expect((await c.post('/api/auth/register', body({ challenge: undefined }))).status).toBe(400);
        expect((await c.post('/api/auth/register', body({ challenge: { ...challenge, bits: 1 } }))).status).toBe(400);
        expect((await c.post('/api/auth/register', body({ challenge: { ...challenge, salt: 'f'.repeat(32) } }))).status).toBe(400);
        // Edited dates break the signature
        expect((await c.post('/api/auth/register', body({ challenge: { ...challenge, issued: challenge.issued - 1 } }))).status).toBe(400);
        // A nonce that does not solve it
        let bad = 0;
        while (leadingZeroBits(crypto.createHash('sha256').update(`${challenge.salt}:${bad}`).digest()) >= challenge.bits) bad++;
        expect((await c.post('/api/auth/register', body({ nonce: bad }))).status).toBe(400);
        // Valid once, then refused
        expect((await c.post('/api/auth/register', body())).status).toBe(201);
        expect((await srv.client().post('/api/auth/register', body({ username: 'player2' }))).status).toBe(400);
        await srv.close();
        srv = null;
    });

    it('rejects challenges answered too fast or too late', async () => {
        srv = await start({ POW_MIN_AGE_MS: '5000' });
        const c = srv.client();
        const tryWith = async (challenge) =>
            (await c.post('/api/auth/register', { username: 'timing', password: 'long enough pass', challenge, nonce: solve(challenge) }))
                .status;
        expect(await tryWith((await c.get('/api/auth/challenge')).body)).toBe(400);
        // 11 minutes later: expired
        const old = (await c.get('/api/auth/challenge')).body;
        srv.now = new Date(old.issued + 11 * 60_000);
        expect(await tryWith(old)).toBe(400);
        // 3 s ... 10 min: fine
        const ok = (await c.get('/api/auth/challenge')).body;
        srv.now = new Date(ok.issued + 6000);
        expect(await tryWith(ok)).toBe(201);
        await srv.close();
        srv = null;
    });

    it('locks an account after 5 failures', async () => {
        srv = await start();
        await register(srv.client());
        const c = srv.client();
        for (let i = 0; i < 5; i++)
            expect((await c.post('/api/auth/login', { username: 'general', password: 'nope nope nope' })).status).toBe(401);
        const locked = await c.post('/api/auth/login', { username: 'general', password: 'correct horse battery' });
        expect(locked.status).toBe(429);
        expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
        // 16 minutes later, it works again
        srv.now = new Date(Date.now() + 16 * 60_000);
        expect((await c.post('/api/auth/login', { username: 'general', password: 'correct horse battery' })).status).toBe(200);
        await srv.close();
        srv = null;
    });

    it('rate-limits login attempts and sign-ups per IP', async () => {
        srv = await start({ LIMIT_LOGIN: '3', LIMIT_REGISTER: '2' });
        const c = srv.client();
        const statuses = [];
        for (let i = 0; i < 5; i++)
            statuses.push((await c.post('/api/auth/login', { username: `user${i}`, password: 'whatever pass' })).status);
        expect(statuses).toEqual([401, 401, 401, 429, 429]);
        const signups = [];
        for (let i = 0; i < 3; i++) signups.push((await register(srv.client(), `soldier${i}`)).status);
        expect(signups).toEqual([201, 201, 429]);
    });
});
