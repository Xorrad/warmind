/**
 * @file The ceasefire popup (engine/ceasefire.js): declare one for the days
 * the player is away, or end the one on (or cancel the one planned). Also
 * the top bar's date screen, which opens it and shows the ceasefire while on.
 */

import { CEASEFIRE } from '/engine/config.js';
import { ceasefireError, daysLeftIn, lengthOf, pendingCeasefire } from '/engine/ceasefire.js';
import { dayKey, shiftDay } from '/engine/tasks.js';
import { t, tn, locale, translateMessage } from '../i18n.js';

/** "24 Dec" for a day (YYYY-MM-DD). */
const shortDate = (day) => new Date(`${day}T12:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
/** "Thursday 24 December" for a day (YYYY-MM-DD). */
const longDate = (day) => new Date(`${day}T12:00`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });

/**
 * Show the ceasefire on the date screen while it is on.
 * @param {HTMLElement} screen The [data-ceasefire-open] button.
 * @param {import('/engine/ceasefire.js').Ceasefire[]} ceasefires
 * @param {Date} now
 * @param {HTMLElement} [button] The white flag button of the top bar.
 */
export function renderCeasefireScreen(screen, ceasefires, now, button) {
    const pending = pendingCeasefire(ceasefires, now);
    const on = Boolean(pending?.active);
    if (button) {
        button.classList.toggle('on', on);
        button.title = on
            ? t('Ceasefire until {date}', { date: longDate(pending.ceasefire.to) })
            : pending
              ? t('A ceasefire is planned from {from} to {to}.', {
                    from: longDate(pending.ceasefire.from),
                    to: longDate(pending.ceasefire.to),
                })
              : t('Going away? Stop the war while you rest.');
    }
    screen.closest('.campaign-date').classList.toggle('ceasefire', on);
    screen.querySelector('[data-turn-line]').hidden = on;
    const line = screen.querySelector('[data-ceasefire-line]');
    line.hidden = !on;
    if (on) line.textContent = t('Ceasefire to {date}', { date: shortDate(pending.ceasefire.to) });
    screen.title = on ? t('Ceasefire until {date}', { date: longDate(pending.ceasefire.to) }) : t('Ceasefire');
}

/**
 * Wire the ceasefire popup.
 * @param {HTMLDialogElement} dialog
 * @param {{ get: () => import('/engine/ceasefire.js').Ceasefire[], now: () => Date,
 *   onDeclare: (dates: { from: string, to: string }) => void, onEnd: () => void }} options
 * @returns {{ open: () => void }}
 */
export function createCeasefireDialog(dialog, { get, now, onDeclare, onEnd }) {
    const form = dialog.querySelector('form');
    const status = dialog.querySelector('[data-ceasefire-status]');
    const summary = dialog.querySelector('[data-ceasefire-summary]');
    const end = dialog.querySelector('[data-ceasefire-end]');
    const fields = dialog.querySelector('[data-ceasefire-form]');
    const declare = dialog.querySelector('[data-ceasefire-declare]');
    const hint = dialog.querySelector('[data-ceasefire-hint]');
    const error = dialog.querySelector('[data-ceasefire-error]');
    const from = form.elements.from;
    const to = form.elements.to;

    const dates = () => ({ from: from.value, to: to.value });

    /** The days it would last and those left in the year, or why it cannot be. */
    function check() {
        const today = dayKey(now());
        to.min = from.value || today;
        to.max = from.value ? shiftDay(from.value, CEASEFIRE.maxDays - 1) : '';
        const problem = ceasefireError(get(), dates(), now());
        error.textContent = problem && from.value && to.value ? translateMessage(problem) : '';
        const year = Number((from.value || today).slice(0, 4));
        const left = daysLeftIn(get(), year);
        const length = from.value && to.value && to.value >= from.value ? lengthOf(dates()) : 0;
        hint.textContent = [
            length ? tn(length, '{n} day of ceasefire.', '{n} days of ceasefire.') : '',
            tn(left, '{n} ceasefire day left in {year}.', '{n} ceasefire days left in {year}.', { year }),
        ]
            .filter(Boolean)
            .join(' ');
        declare.disabled = Boolean(problem);
    }

    function render() {
        const pending = pendingCeasefire(get(), now());
        status.hidden = !pending;
        fields.hidden = Boolean(pending);
        declare.hidden = Boolean(pending);
        if (pending) {
            const { from: first, to: last } = pending.ceasefire;
            summary.textContent = pending.active
                ? t('The ceasefire is on until {date}.', { date: longDate(last) })
                : t('A ceasefire is planned from {from} to {to}.', { from: longDate(first), to: longDate(last) });
            end.textContent = pending.active ? t('End the ceasefire today') : t('Cancel the ceasefire');
            return;
        }
        const today = dayKey(now());
        from.min = today;
        from.max = shiftDay(today, CEASEFIRE.noticeDays);
        if (!from.value || from.value < today) {
            from.value = today;
            to.value = shiftDay(today, 6);
        }
        check();
    }

    from.addEventListener('change', () => {
        // The last day follows when the first moves past it
        if (from.value && (!to.value || to.value < from.value)) to.value = from.value;
        check();
    });
    to.addEventListener('change', check);
    end.addEventListener('click', () => {
        onEnd();
        render();
    });
    dialog.addEventListener('close', () => {
        if (dialog.returnValue !== 'declare') return;
        if (ceasefireError(get(), dates(), now())) return;
        onDeclare(dates());
        from.value = '';
    });

    return {
        open() {
            dialog.returnValue = '';
            render();
            dialog.showModal();
        },
    };
}
