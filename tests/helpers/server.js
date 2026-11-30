/**
 * Shared helpers for API tests: run the PHP API (with PHP's built-in
 * server and php/dev-router.php) on a free port with a fresh database, and
 * talk to it like a browser (keeping the cookie).
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Number of leading zero bits of a buffer. */
export function leadingZeroBits(buf) {
    let bits = 0;
    for (const byte of buf) {
        if (byte === 0) {
            bits += 8;
            continue;
        }
        return bits + Math.clz32(byte) - 24;
    }
    return bits;
}

function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = s.address();
            s.close(() => resolve(port));
        });
        s.on('error', reject);
    });
}

/**
 * Start the API; returns a tiny client factory keeping cookies.
 * @param {Record<string, string>} [env] Settings (see php/lib/config.php),
 *   over the test defaults: cheap hashing, easy challenges.
 */
export async function start(env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warmind-test-'));
    const port = await freePort();
    const php = spawn('php', ['-S', `127.0.0.1:${port}`, path.join(root, 'php/dev-router.php')], {
        cwd: root,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
            ...process.env,
            WARMIND_ENV: path.join(dir, 'none.env'),
            DB_PATH: path.join(dir, 'warmind.db'),
            WARMIND_TEST: '1',
            SESSION_SECRET: 'test-secret',
            BCRYPT_ROUNDS: '4',
            POW_BITS: '8',
            POW_MIN_AGE_MS: '0',
            LIMIT_LOGIN: '1000',
            LIMIT_REGISTER: '1000',
            LIMIT_CHALLENGE: '1000',
            ...env,
        },
    });
    let stderr = '';
    php.stderr.on('data', (d) => (stderr += d));
    const base = `http://127.0.0.1:${port}`;
    // Wait for it to answer
    for (let i = 0; ; i++) {
        try {
            await fetch(`${base}/api/build`);
            break;
        } catch (err) {
            if (i > 100 || php.exitCode !== null) throw new Error(`PHP did not start: ${stderr}`, { cause: err });
            await new Promise((r) => setTimeout(r, 50));
        }
    }

    const srv = {
        port,
        base,
        /** The server's clock (sent as X-Test-Now), or null for the real time. */
        now: null,
        /** The database, opened from the test (after a first request created it). */
        get db() {
            this._db ??= new DatabaseSync(path.join(dir, 'warmind.db'));
            return this._db;
        },
        client() {
            let cookie = '';
            const request = async (method, p, body, headers = {}) => {
                const res = await fetch(base + p, {
                    method,
                    redirect: 'manual',
                    headers: {
                        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                        ...(cookie ? { Cookie: cookie } : {}),
                        ...(srv.now ? { 'X-Test-Now': srv.now.toISOString() } : {}),
                        ...headers,
                    },
                    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
                });
                const set = res.headers.get('set-cookie');
                // The session cookie (others, like deleting old ones, are ignored)
                const session = res.headers.getSetCookie().find((h) => h.startsWith('warmind_session='));
                if (session) cookie = session.split(';')[0];
                const text = await res.text();
                let parsed;
                try {
                    parsed = text ? JSON.parse(text) : null;
                } catch {
                    parsed = text;
                }
                return { status: res.status, body: parsed, headers: res.headers, setCookie: set };
            };
            return {
                get: (p, h) => request('GET', p, undefined, h),
                post: (p, b, h) => request('POST', p, b, h),
                get cookie() {
                    return cookie;
                },
            };
        },
        async close() {
            srv._db?.close();
            php.kill();
            await new Promise((r) => (php.exitCode !== null ? r() : php.once('exit', r)));
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
    return srv;
}

/** Solve a challenge like the browser does. */
export function solve(challenge) {
    for (let nonce = 0; ; nonce++) {
        const hash = crypto.createHash('sha256').update(`${challenge.salt}:${nonce}`).digest();
        if (leadingZeroBits(hash) >= challenge.bits) return nonce;
    }
}

export async function register(c, username = 'general', password = 'correct horse battery', extra = {}) {
    const challenge = (await c.get('/api/auth/challenge')).body;
    return c.post('/api/auth/register', { username, password, challenge, nonce: solve(challenge), website: '', ...extra });
}
