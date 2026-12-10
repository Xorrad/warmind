/**
 * @file The interface language: English, German or French, kept on this
 * device (for the login page too), first picked from the browser's.
 *
 * Texts are written in English in the code and the pages, and the English
 * is the key: t('Settings') gives "Einstellungen" in German. A text with
 * no translation stays in English. Values go in braces: t('Needs {cost}
 * AP', { cost }). A key may end with |something to tell apart two uses
 * of the same English ("{n}-day streak|plural"): it is not shown. Messages
 * written elsewhere (the game engine, the server)
 * are translated whole by translateMessage(), which also recognises the
 * ones with numbers or names in them.
 *
 * In a page, an element marked data-i18n has its text translated (the
 * text is the key), and data-i18n-attr="title aria-label" names the
 * attributes to translate. The language is applied when the page loads:
 * changing it reloads the page.
 */

import de from './locales/de.js';
import fr from './locales/fr.js';

/** @typedef {'en' | 'de' | 'fr'} Language */

/** The languages offered, each in its own name, with the locale for dates and numbers. */
export const LANGUAGES = {
    en: { label: 'English', locale: 'en-GB' },
    de: { label: 'Deutsch', locale: 'de-DE' },
    fr: { label: 'Français', locale: 'fr-FR' },
};

/** @type {Record<Language, Record<string, string>>} */
export const DICTIONARIES = { en: {}, de, fr };

const KEY = 'warmind.language';

/** The browser's first language we have, or English. */
function preferred() {
    for (const tag of globalThis.navigator?.languages ?? []) {
        const base = tag.slice(0, 2).toLowerCase();
        if (Object.hasOwn(LANGUAGES, base)) return base;
    }
    return 'en';
}

function stored() {
    try {
        const saved = globalThis.localStorage?.getItem(KEY);
        return Object.hasOwn(LANGUAGES, saved) ? saved : null;
    } catch {
        return null;
    }
}

/** @type {Language} */
let current = stored() ?? preferred();

/** @returns {Language} The language in use. */
export const language = () => current;

/** @returns {string} Its locale, for dates and numbers ("de-DE"). */
export const locale = () => LANGUAGES[current].locale;

/**
 * Use another language from now on (kept on this device); the page
 * reloads to show it everywhere.
 * @param {Language} lang
 * @param {{ reload?: boolean }} [options]
 */
export function setLanguage(lang, { reload = true } = {}) {
    if (!Object.hasOwn(LANGUAGES, lang)) return;
    current = lang;
    try {
        globalThis.localStorage?.setItem(KEY, lang);
    } catch {
        // Private mode or storage full: for this visit only
    }
    if (reload) globalThis.location?.reload();
}

/** The English of a key: without its |context. */
const english = (key) => key.replace(/\|[^|]*$/, '');

const fill = (text, params) => (params ? text.replace(/\{(\w+)\}/g, (all, name) => (name in params ? String(params[name]) : all)) : text);

/**
 * A text in the current language.
 * @param {string} text The English text (the key), with {name} for values.
 * @param {Record<string, unknown>} [params] The values.
 * @returns {string}
 */
export function t(text, params) {
    return fill(DICTIONARIES[current][text] ?? english(text), params);
}

/**
 * A text with elements in it (a link, a strong number): the pieces in the
 * order the language puts them, strings and the values given, to append to
 * an element. t('{province} captured', { province: link }) → [link, ' captured'].
 * @param {string} text
 * @param {Record<string, unknown>} params
 * @returns {unknown[]}
 */
export function tParts(text, params) {
    return (DICTIONARIES[current][text] ?? english(text))
        .split(/(\{\w+\})/)
        .map((part) => {
            const name = /^\{(\w+)\}$/.exec(part)?.[1];
            return name && name in params ? params[name] : part;
        })
        .filter((part) => part !== '');
}

/**
 * A text that depends on a number: the English singular and plural; the
 * translation follows the language's own rules (in French, 0 is singular).
 * {n} stands for the number.
 * @param {number} n
 * @param {string} one "{n} task"
 * @param {string} other "{n} tasks"
 * @param {Record<string, unknown>} [params] Other values.
 * @returns {string}
 */
export function tn(n, one, other, params) {
    const singular = current === 'en' ? n === 1 : new Intl.PluralRules(locale()).select(n) === 'one';
    return t(singular ? one : other, { n, ...params });
}

/** Templates of the current language with values in them, as patterns: [regex, names, key]. */
let patterns = null;
let patternsOf = null;

/**
 * A whole message written elsewhere (an engine or server error): its
 * translation, also when it has values in it ("Needs 12 AP, you have 3."
 * matches "Needs {cost} AP, you have {balance}.").
 * @param {string} message
 * @returns {string}
 */
export function translateMessage(message) {
    if (typeof message !== 'string' || current === 'en') return message;
    const dict = DICTIONARIES[current];
    if (Object.hasOwn(dict, message)) return dict[message];
    if (patternsOf !== current) {
        patternsOf = current;
        patterns = Object.keys(dict)
            .filter((key) => /\{\w+\}/.test(key))
            .map((key) => {
                const names = [];
                const source = key
                    .split(/(\{\w+\})/)
                    .map((part) => {
                        const name = /^\{(\w+)\}$/.exec(part)?.[1];
                        if (!name) return part.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
                        names.push(name);
                        return '(.+?)';
                    })
                    .join('');
                return [new RegExp(`^${source}$`), names, key];
            })
            // (the most specific first: the longest text around the values)
            .sort((a, b) => b[2].replace(/\{\w+\}/g, '').length - a[2].replace(/\{\w+\}/g, '').length);
    }
    for (const [regex, names, key] of patterns) {
        const match = regex.exec(message);
        // (the names in it too: "3rd Regiment has already moved today.")
        if (match) return t(key, Object.fromEntries(names.map((name, i) => [name, localName(match[i + 1])])));
    }
    return message;
}

/* ---------- Generated names ---------- */

/** Unit echelons whose French name is feminine (la 1re Brigade). */
const FEMININE = new Set(['Brigade', 'Division', 'Army']);

/** "3rd" in the current language, for a unit of this echelon. */
function ordinal(n, echelon) {
    if (current === 'de') return `${n}.`;
    if (current === 'fr') return n === 1 ? (FEMININE.has(echelon) ? '1re' : '1er') : `${n}e`;
    const tens = n % 100;
    return `${n}${tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;
}

/** The forms of the names the map gives seas, ranges and unnamed provinces (engine/cultures.js, mapgen.js). */
const PLACE_NAMES = ['{base} Sea', 'Gulf of {base}', '{base} Range', '{base} Mountains', 'Sea {n}', 'Province {n}'].map((key) => [
    new RegExp(`^${key.replace(/\{(\w+)\}/, '(?<$1>.+)')}$`),
    key,
]);

/**
 * A name the game made up in English, in the current language: units
 * ("3rd Regiment": "3. Regiment", "3e Régiment") and seas, ranges and
 * provinces without a name ("Gulf of Torla": "Golfe de Torla"). Any other
 * name (a province's, a player's) is given back as it is.
 * @param {string} name
 * @returns {string}
 */
export function localName(name) {
    if (typeof name !== 'string' || current === 'en') return name;
    const unit = /^(\d+)(?:st|nd|rd|th) (Battalion|Regiment|Brigade|Division|Corps|Army)$/.exec(name);
    if (unit) return `${ordinal(Number(unit[1]), unit[2])} ${t(unit[2])}`;
    for (const [regex, key] of PLACE_NAMES) {
        const match = regex.exec(name);
        if (!match) continue;
        const text = t(key, match.groups);
        // (French: "de" before a vowel is "d’")
        return current === 'fr' ? text.replace(/(^|\s)de (?=[AEIOUYÀÂÉÈÊÎÏÔÛaeiouy])/g, '$1d’') : text;
    }
    return name;
}

const squeeze = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * Translate a page's marked texts (see the file comment), and set its
 * language.
 * @param {ParentNode} [root]
 */
export function translatePage(root = document) {
    if (root === document) document.documentElement.lang = current;
    if (current === 'en') return;
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n || squeeze(el.textContent));
    for (const el of root.querySelectorAll('[data-i18n-attr]')) {
        for (const name of el.dataset.i18nAttr.split(/\s+/).filter(Boolean)) {
            const value = el.getAttribute(name);
            if (value) el.setAttribute(name, t(squeeze(value)));
        }
    }
    if (root === document && document.title) document.title = t(document.title);
}
