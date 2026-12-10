import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import * as espree from 'espree';
import { t, tn, tParts, translateMessage, localName, setLanguage, language, DICTIONARIES, LANGUAGES } from '../client/js/i18n.js';
import { MEDAL_NAMES } from '../client/js/locales/medal-names.js';
import { MEDAL_WORDS, designMedal, medalNameParts } from '../engine/medals.js';
import { VISIONS } from '../client/js/colors.js';
import { TERRAINS, SETUP, FACTIONS, UNITS } from '../engine/config.js';
import { scriptKeys, pageKeys } from './helpers/i18n-keys.js';

const TRANSLATED = Object.keys(LANGUAGES).filter((lang) => lang !== 'en');
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Texts the interface translates that come from tables (t(label)), not written in a t() call. */
const tableKeys = [
    ...Object.values(TERRAINS).map((x) => x.label),
    ...Object.values(SETUP.sizes).map((x) => x.label),
    ...Object.values(SETUP.difficulties).map((x) => x.label),
    ...Object.values(SETUP.placements).flatMap((x) => [x.label, x.hint]),
    ...FACTIONS.map((f) => f.name),
    ...UNITS.echelons.map((e) => e.name),
    ...Object.values(VISIONS).flatMap((v) => [v.label, v.hint]),
    // The unit orders (ui/actions.js) and the kinds of settlement (the map's tooltip)
    ...['Move', 'Attack', 'Strengthen', 'Stack', 'Split'],
    ...['capital', 'town', 'village'],
    // The forms of the places' names (localName())
    ...['{base} Sea', 'Gulf of {base}', '{base} Range', '{base} Mountains', 'Sea {n}', 'Province {n}'],
];

/**
 * The messages of the engine (its refusals and form errors) and of the
 * server, as they can come out: a value in place of each ${…}.
 */
function messages() {
    const out = new Set();
    const sentence = (s) => /^[A-Z"$].*[.]$/.test(s);
    for (const file of ['actions.js', 'tasks.js', 'projects.js', 'ceasefire.js', 'recruit.js', 'roads.js']) {
        const code = readFileSync(new URL(`../engine/${file}`, import.meta.url), 'utf8');
        const visit = (node, parent) => {
            if (!node || typeof node.type !== 'string') return;
            // (errors thrown are for programmers, not players)
            if (node.type === 'NewExpression') return;
            if (node.type === 'Literal' && typeof node.value === 'string' && sentence(node.value)) out.add(node.value);
            if (node.type === 'TemplateLiteral' && parent?.type !== 'TaggedTemplateExpression') {
                const text = node.quasis.map((q) => q.value.cooked).join('Avenor');
                if (sentence(text)) out.add(text);
            }
            for (const [key, value] of Object.entries(node)) {
                if (Array.isArray(value)) for (const child of value) visit(child, node);
                else if (value && typeof value === 'object' && key !== 'parent') visit(value, node);
            }
        };
        visit(espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module' }), null);
    }
    const php = (dir) =>
        readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
            e.isDirectory() ? php(new URL(`${e.name}/`, dir)) : e.name.endsWith('.php') ? [readFileSync(new URL(e.name, dir), 'utf8')] : [],
        );
    for (const code of php(new URL('../php/', import.meta.url))) {
        // (those in lower case are for programmers: a field of the request is wrong)
        for (const m of code.matchAll(/'error' => '([A-Z][^']+)'( \.)?/g)) out.add(m[2] ? `${m[1]}3 min.` : m[1]);
    }
    return [...out];
}

afterEach(() => setLanguage('en', { reload: false }));

describe('the dictionaries', () => {
    it('have the same texts in every language', () => {
        const [first, ...others] = TRANSLATED;
        for (const lang of others) expect(Object.keys(DICTIONARIES[lang]).sort()).toEqual(Object.keys(DICTIONARIES[first]).sort());
    });

    it('translate every text of the pages and the scripts', () => {
        const keys = [...pageKeys().keys(), ...scriptKeys().keys(), ...tableKeys];
        expect(keys.length).toBeGreaterThan(300);
        for (const lang of TRANSLATED) {
            const missing = keys.filter((key) => !Object.hasOwn(DICTIONARIES[lang], key));
            expect(missing, `missing in ${lang}`).toEqual([]);
        }
    });

    it('keep the values of each text', () => {
        for (const lang of TRANSLATED) {
            for (const [key, text] of Object.entries(DICTIONARIES[lang])) {
                expect(placeholders(text), `${lang}: ${key}`).toEqual(placeholders(key.replace(/\|[^|]*$/, '')));
            }
        }
    });

    it('translate the messages of the engine and the server', () => {
        const all = messages();
        expect(all).toContain('Needs Avenor AP, you have Avenor.');
        expect(all).toContain('Too many attempts. Try again in 3 min.');
        for (const lang of TRANSLATED) {
            setLanguage(lang, { reload: false });
            const untranslated = all.filter((m) => translateMessage(m) === m);
            expect(untranslated, `untranslated in ${lang}`).toEqual([]);
        }
    });
});

describe('translating', () => {
    it('is English by default, with the values filled in', () => {
        expect(language()).toBe('en');
        expect(t('Needs {cost} AP, you have {balance}.', { cost: 4, balance: 2 })).toBe('Needs 4 AP, you have 2.');
        expect(t('A text with no translation')).toBe('A text with no translation');
        // A key's context is not shown
        expect(tn(3, '{n}-day streak', '{n}-day streak|plural')).toBe('3-day streak');
    });

    it('follows the language chosen', () => {
        setLanguage('de', { reload: false });
        expect(t('Settings')).toBe('Einstellungen');
        expect(t('Needs {cost} AP, you have {balance}.', { cost: 4, balance: 2 })).toBe('Benötigt 4 AP, du hast 2.');
        setLanguage('fr', { reload: false });
        expect(t('Settings')).toBe('Paramètres');
        // An unknown language changes nothing
        setLanguage('xx', { reload: false });
        expect(language()).toBe('fr');
    });

    it('picks the singular or plural by the language’s rules', () => {
        expect(tn(1, '{n} task', '{n} tasks')).toBe('1 task');
        expect(tn(0, '{n} task', '{n} tasks')).toBe('0 tasks');
        setLanguage('fr', { reload: false });
        // (in French, 0 is singular)
        expect(tn(0, '{n} task', '{n} tasks')).toBe('0 tâche');
        expect(tn(2, '{n} task', '{n} tasks')).toBe('2 tâches');
        expect(tn(4, '{n}-day streak', '{n}-day streak|plural')).toBe('Série de 4 jours');
    });

    it('puts elements where the language wants them', () => {
        const link = { element: 'Avenor' };
        expect(tParts('{faction} captured {province}', { faction: 'Free Army', province: link })).toEqual([
            'Free Army',
            ' captured ',
            link,
        ]);
        setLanguage('de', { reload: false });
        expect(tParts('{province} held against the {faction}', { faction: 'Nationalgarde', province: link })).toEqual([
            link,
            ' gegen die Fraktion ',
            'Nationalgarde',
            ' gehalten',
        ]);
    });

    it('translates whole messages, values included', () => {
        expect(translateMessage('Wrong password.')).toBe('Wrong password.');
        setLanguage('de', { reload: false });
        expect(translateMessage('Wrong password.')).toBe('Falsches Passwort.');
        expect(translateMessage('Needs 12 AP, you have 3.')).toBe('Benötigt 12 AP, du hast 3.');
        expect(translateMessage('Torla Sea is impassable.')).toBe('Torla-Meer ist unpassierbar.');
        expect(translateMessage('Something else entirely.')).toBe('Something else entirely.');
    });
});

describe('generated names', () => {
    it('stay as they are in English, and for any other name', () => {
        expect(localName('3rd Regiment')).toBe('3rd Regiment');
        setLanguage('fr', { reload: false });
        expect(localName('Avenor')).toBe('Avenor');
        expect(localName('My own unit')).toBe('My own unit');
    });

    it('name units with the language’s ordinals', () => {
        setLanguage('de', { reload: false });
        expect(localName('3rd Regiment')).toBe('3. Regiment');
        expect(localName('21st Army')).toBe('21. Armee');
        setLanguage('fr', { reload: false });
        expect(localName('1st Battalion')).toBe('1er Bataillon');
        expect(localName('1st Brigade')).toBe('1re Brigade');
        expect(localName('12th Corps')).toBe('12e Corps');
    });

    it('name seas, ranges and unnamed provinces', () => {
        setLanguage('de', { reload: false });
        expect(localName('Torla Sea')).toBe('Torla-Meer');
        expect(localName('Gulf of Torla')).toBe('Golf von Torla');
        setLanguage('fr', { reload: false });
        expect(localName('Gulf of Torla')).toBe('Golfe de Torla');
        // (de before a vowel)
        expect(localName('Avenor Sea')).toBe('Mer d’Avenor');
        expect(localName('Province 12')).toBe('Province 12');
    });

    it('translate the names in messages', () => {
        setLanguage('de', { reload: false });
        expect(translateMessage('3rd Regiment has already moved today.')).toBe('3. Regiment hat sich heute schon bewegt.');
    });

    it('have every word of the medals’ names in every language', () => {
        for (const lang of TRANSLATED) {
            const names = MEDAL_NAMES[lang];
            for (const word of MEDAL_WORDS.adjectives) expect(names.adjectives[word], `${lang}: ${word}`).toBeDefined();
            for (const word of MEDAL_WORDS.nouns) expect(names.nouns[word], `${lang}: ${word}`).toBeDefined();
            for (const word of MEDAL_WORDS.causes) expect(names.causes[word], `${lang}: ${word}`).toBeDefined();
        }
    });

    it('name medals from the words of their English name', () => {
        // The parts make the name the design has
        for (let i = 0; i < 50; i++) {
            const parts = medalNameParts(`s${i}`);
            const name = designMedal(`s${i}`).name;
            expect(name).toBe(parts.kind === 'medal' ? `Medal «For ${parts.cause}»` : `Order of the ${parts.adjective} ${parts.noun}`);
        }
        expect(MEDAL_NAMES.de.name({ kind: 'order', adjective: 'Red', noun: 'Star' })).toBe('Orden vom Roten Stern');
        expect(MEDAL_NAMES.de.name({ kind: 'order', adjective: 'Iron', noun: 'Sickle' })).toBe('Orden der Eisernen Sichel');
        expect(MEDAL_NAMES.fr.name({ kind: 'order', adjective: 'Glorious', noun: 'Star' })).toBe('Ordre de l’Étoile glorieuse');
        expect(MEDAL_NAMES.fr.name({ kind: 'order', adjective: 'Glorious', noun: 'Hammer' })).toBe('Ordre du Marteau glorieux');
        expect(MEDAL_NAMES.fr.name({ kind: 'medal', cause: 'Diligence' })).toBe('Médaille « Pour l’assiduité »');
    });
});
