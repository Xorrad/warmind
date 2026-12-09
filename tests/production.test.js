import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { start } from './helpers/server.js';
import { buildSite, contentSecurityPolicy, pageRules } from '../scripts/build-site.js';

describe('API in production', () => {
    let srv;
    afterEach(() => srv?.close());

    it('answers health checks, including the database', async () => {
        srv = await start();
        const res = await srv.client().get('/api/health');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ ok: true, version: expect.any(String) });
        await srv.close();
        // A database that cannot be opened (its folder would be under a file)
        srv = await start({ DB_PATH: path.resolve('package.json/nope.db') });
        expect((await srv.client().get('/api/health')).status).toBe(503);
    });

    it('marks every API answer as not cacheable', async () => {
        srv = await start();
        const c = srv.client();
        for (const p of ['/api/build', '/api/health', '/api/auth/me', '/api/save', '/api/nope']) {
            expect((await c.get(p)).headers.get('cache-control'), p).toBe('no-store');
        }
    });

    it('in production: secure cookies, no test sessions, no test settings, a secret required', async () => {
        srv = await start({ APP_ENV: 'production', TEST_SESSIONS: '0', SESSION_SECRET: 's'.repeat(64) });
        const c = srv.client();
        expect((await c.get('/api/build')).body).toMatchObject({ env: 'production', testSessions: false });
        // The test clock and settings are ignored
        const challenge = (await c.get('/api/auth/challenge', { 'X-Test-Now': '2000-01-01T00:00:00Z' })).body;
        expect(challenge.bits).toBe(18);
        expect(Math.abs(challenge.issued - Date.now())).toBeLessThan(60_000);
        await srv.close();
        srv = await start({ APP_ENV: 'production', TEST_SESSIONS: '1', SESSION_SECRET: 's'.repeat(64) });
        expect((await srv.client().get('/api/build')).body.testSessions).toBe(true);
        await srv.close();
        srv = await start({ APP_ENV: 'production', SESSION_SECRET: '' });
        expect((await srv.client().get('/api/health')).status).toBe(500);
    });

    it('serves pages without their extension and redirects the old URLs (dev router)', async () => {
        srv = await start();
        // Each body is read: an unread one breaks fetch when PHP closes the connection (on Windows)
        const get = async (p) => {
            const res = await fetch(srv.base + p, { redirect: 'manual' });
            const text = await res.text();
            return { status: res.status, headers: res.headers, text: async () => text };
        };
        const page = await get('/login/?next=%2F');
        expect(page.status).toBe(200);
        expect(await page.text()).toContain('<title>WarMind: Log in</title>');
        for (const [from, to] of [
            ['/login.html?next=%2F%3Fx%3D1', '/login/?next=%2F%3Fx%3D1'],
            ['/login', '/login/'],
            ['/login?mode=register', '/login/?mode=register'],
            ['/index.html', '/'],
            ['/index.html?a=b', '/?a=b'],
        ]) {
            const res = await get(from);
            expect(res.status, from).toBe(301);
            expect(res.headers.get('location'), from).toBe(to);
        }
        expect((await get('/')).status).toBe(200);
        expect((await get('/css/base.css')).status).toBe(200);
        expect((await get('/engine/turn.js')).headers.get('content-type')).toMatch(/javascript/);
        expect((await get('/vendor/d3-delaunay/d3-delaunay.mjs')).headers.get('content-type')).toMatch(/javascript/);
        expect((await get('/nope/')).status).toBe(404);
        expect((await get('/../package.json')).status).toBe(404);
    });
});

describe('built site', () => {
    let out;
    beforeAll(() => {
        out = buildSite(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'warmind-build-')), 'site'));
    });
    afterAll(() => fs.rmSync(path.dirname(out), { recursive: true, force: true }));

    it('holds the pages, the engine, the vendor files and the API', () => {
        for (const f of [
            'index.html',
            'login.html',
            'engine/turn.js',
            'vendor/d3-delaunay/d3-delaunay.mjs',
            'api/index.php',
            'api/lib/save.php',
        ])
            expect(fs.existsSync(path.join(out, f)), f).toBe(true);
        expect(JSON.parse(fs.readFileSync(path.join(out, 'api/build.json'), 'utf8')).version).toMatch(/^\d+\.\d+\.\d+/);
        expect(fs.readFileSync(path.join(out, 'api/lib/.htaccess'), 'utf8')).toMatch(/Require all denied/);
    });

    it('writes an .htaccess with the API route, the page rules and a CSP hashing the import map', () => {
        const htaccess = fs.readFileSync(path.join(out, '.htaccess'), 'utf8');
        expect(htaccess).not.toContain('{{');
        expect(htaccess).toContain('RewriteRule ^api(/.*)?$ api/index.php [L,QSA]');
        expect(htaccess).toContain('RewriteRule ^login/$ login.html [L]');
        const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
        const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1].replace(/\r\n?/g, '\n');
        expect(htaccess).toContain(`'sha256-${crypto.createHash('sha256').update(map).digest('base64')}'`);
        expect(htaccess).toMatch(/frame-ancestors 'none'/);
    });

    it('hashes import maps with normalised line breaks', () => {
        const lf = contentSecurityPolicy('<script type="importmap">{\n}</script>');
        expect(contentSecurityPolicy('<script type="importmap">{\r\n}</script>')).toBe(lf);
        expect(pageRules(['login'])).toContain('RewriteCond %{THE_REQUEST} \\s/login(\\.html)?[\\s?]');
    });

    it('only replaces a previous build', () => {
        const other = fs.mkdtempSync(path.join(os.tmpdir(), 'warmind-other-'));
        fs.writeFileSync(path.join(other, 'keep.txt'), 'mine');
        expect(() => buildSite(other)).toThrow(/not a previous build/);
        expect(fs.existsSync(path.join(other, 'keep.txt'))).toBe(true);
        fs.rmSync(other, { recursive: true });
        expect(buildSite(out)).toBe(out);
    });
});
