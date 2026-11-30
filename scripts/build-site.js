/**
 * @file Build the website folder that the host serves (Apache + PHP):
 *
 *   <out>/                       client/ (pages, css, js, assets)
 *   <out>/engine/                engine/ (the browser imports the game engine)
 *   <out>/vendor/d3-delaunay/    node_modules/d3-delaunay/dist
 *   <out>/api/index.php, lib/    php/ (the API), lib/ closed to the web
 *   <out>/api/build.json         version, commit, build date
 *   <out>/.htaccess              web/htaccess with the page rules and the CSP
 *
 *   node scripts/build-site.js [out]      (default: dist)
 *
 * The output folder is replaced, but only if it is a previous build (it
 * holds the .warmind-build marker) or empty.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '.warmind-build';

/** Short commit hash: BUILD_COMMIT, or the git checkout's, or null. */
function commit() {
    if (process.env.BUILD_COMMIT) return process.env.BUILD_COMMIT.slice(0, 7);
    try {
        return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
            .toString()
            .trim();
    } catch {
        return null;
    }
}

/**
 * Content-Security-Policy: everything from this origin only. The import
 * maps (inline scripts) are allowed by their hash, computed on the text
 * the browser sees (line breaks normalised, as the HTML parser does).
 * @param {string} html index.html
 */
export function contentSecurityPolicy(html) {
    const hashes = [...html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g)].map(
        (m) => `'sha256-${crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64')}'`,
    );
    return [
        "default-src 'self'",
        `script-src 'self' ${hashes.join(' ')}`.trim(),
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join('; ');
}

/**
 * Rewrite rules for the clean URLs of the pages other than index.html.
 * @param {string[]} pages Names without .html.
 */
export function pageRules(pages) {
    return pages
        .map((p) =>
            [
                `RewriteCond %{THE_REQUEST} \\s/${p}(\\.html)?[\\s?]`,
                `RewriteRule ^ /${p}/ [R=301,L]`,
                `RewriteRule ^${p}/$ ${p}.html [L]`,
            ].join('\n'),
        )
        .join('\n');
}

/**
 * @param {string} out Output folder.
 * @returns {string} The output folder, absolute.
 */
export function buildSite(out = path.join(root, 'dist')) {
    out = path.resolve(out);
    if (fs.existsSync(out)) {
        const empty = fs.readdirSync(out).length === 0;
        if (!empty && !fs.existsSync(path.join(out, MARKER))) throw new Error(`${out} is not a previous build: not replacing it.`);
        fs.rmSync(out, { recursive: true, force: true });
    }

    const copy = (from, to) => fs.cpSync(path.join(root, from), path.join(out, to), { recursive: true });
    copy('client', '.');
    copy('engine', 'engine');
    copy('node_modules/d3-delaunay/dist', 'vendor/d3-delaunay');
    fs.mkdirSync(path.join(out, 'api'));
    copy('php/index.php', 'api/index.php');
    copy('php/lib', 'api/lib');
    fs.writeFileSync(path.join(out, 'api/lib/.htaccess'), 'Require all denied\n');

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const build = { version: pkg.version, commit: commit(), builtAt: new Date().toISOString() };
    fs.writeFileSync(path.join(out, 'api/build.json'), `${JSON.stringify(build, null, 4)}\n`);

    const pages = fs
        .readdirSync(path.join(root, 'client'))
        .filter((f) => f.endsWith('.html') && f !== 'index.html')
        .map((f) => f.slice(0, -'.html'.length));
    const html = fs.readFileSync(path.join(root, 'client/index.html'), 'utf8');
    const htaccess = fs
        .readFileSync(path.join(root, 'web/htaccess'), 'utf8')
        .replace('{{PAGE_RULES}}', pageRules(pages))
        .replace('{{CSP}}', contentSecurityPolicy(html));
    fs.writeFileSync(path.join(out, '.htaccess'), htaccess);
    fs.writeFileSync(path.join(out, MARKER), `${JSON.stringify(build)}\n`);
    return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const out = buildSite(process.argv[2]);
    console.log(`Built ${out}`);
}
