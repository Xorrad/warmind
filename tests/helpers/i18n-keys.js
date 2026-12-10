/**
 * @file The texts the interface asks to translate, found in its sources:
 * the English given to t(), tParts(), translate() (t's other name in the
 * map) and tn() in client/js, and the data-i18n texts and attributes of
 * the pages. Used by the tests to check that every language has them all.
 */

import { readFileSync, readdirSync } from 'node:fs';
import * as espree from 'espree';

const ROOT = new URL('../../client/', import.meta.url);

/** The JavaScript files of the client (not the dictionaries). */
function sources(dir = new URL('js/', ROOT)) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.isDirectory()) return entry.name === 'locales' ? [] : sources(new URL(`${entry.name}/`, dir));
        return entry.name.endsWith('.js') ? [new URL(entry.name, dir)] : [];
    });
}

/** The strings an argument can be: a string, or either side of a choice. */
function strings(node) {
    if (!node) return [];
    if (node.type === 'Literal' && typeof node.value === 'string') return [node.value];
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return [node.quasis[0].value.cooked];
    if (node.type === 'ConditionalExpression') return [...strings(node.consequent), ...strings(node.alternate)];
    return [];
}

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') return;
    visit(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === 'parent') continue;
        if (Array.isArray(value)) for (const child of value) walk(child, visit);
        else if (value && typeof value === 'object') walk(value, visit);
    }
}

/** @returns {Map<string, string>} Each key, with a file it is used in. */
export function scriptKeys() {
    const keys = new Map();
    for (const url of sources()) {
        const code = readFileSync(url, 'utf8');
        const ast = espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
        walk(ast, (node) => {
            if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
            const name = node.callee.name;
            const found =
                name === 't' || name === 'translate' || name === 'tParts'
                    ? strings(node.arguments[0])
                    : name === 'tn'
                      ? [...strings(node.arguments[1]), ...strings(node.arguments[2])]
                      : [];
            for (const key of found) if (!keys.has(key)) keys.set(key, url.pathname.split('/client/')[1]);
        });
    }
    return keys;
}

const squeeze = (s) => s.replace(/\s+/g, ' ').trim();

/** @returns {Map<string, string>} The keys of the pages (data-i18n), with the page. */
export function pageKeys() {
    const keys = new Map();
    for (const page of ['index.html', 'login.html']) {
        const html = readFileSync(new URL(page, ROOT), 'utf8');
        // An element marked data-i18n: its own key, or its text (no markup inside)
        for (const m of html.matchAll(/<(\w+)\b([^>]*)\bdata-i18n(?:="([^"]*)")?(?=[\s>])([^>]*)>([^<]*)</g)) {
            keys.set(m[3] || squeeze(m[5]), page);
        }
        // The attributes named in data-i18n-attr
        for (const m of html.matchAll(/<\w+\b([^>]*\bdata-i18n-attr="([^"]+)"[^>]*)>/g)) {
            for (const attr of m[2].split(/\s+/)) {
                const value = new RegExp(`(?:^|\\s)${attr}="([^"]*)"`).exec(m[1])?.[1];
                if (value) keys.set(squeeze(value), page);
            }
        }
        const title = /<title>([^<]+)<\/title>/.exec(html)?.[1];
        if (title) keys.set(title, page);
    }
    return keys;
}
