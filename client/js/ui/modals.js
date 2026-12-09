/**
 * @file Popups: add/edit task, confirmations, and what all popups share
 * (closing on a click outside them).
 */

import { TASKS } from '/engine/config.js';
import { validateTask } from '/engine/tasks.js';
import { now } from '../clock.js';

/** Value for a datetime-local input, in local time. */
function toLocalInput(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Add days or months to a date, keeping the time of day. Adding a month to
 * the 31st lands on the last day of a shorter month instead of spilling over.
 * @param {Date} date
 * @param {{ days?: number, months?: number }} delta
 * @returns {Date}
 */
export function addToDate(date, { days = 0, months = 0 }) {
    const d = new Date(date);
    if (months) {
        const day = d.getDate();
        d.setDate(1);
        d.setMonth(d.getMonth() + months);
        const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        d.setDate(Math.min(day, lastDay));
    }
    d.setDate(d.getDate() + days);
    return d;
}

/**
 * Wire the add/edit task dialog.
 * @param {HTMLDialogElement} dialog
 * @param {(fields: import('/engine/tasks.js').TaskFields, id: string|null) => void} onSave
 * @returns {{ open: (task?: import('/engine/tasks.js').Task|null, kind?: 'once'|'daily') => void }}
 */
export function createTaskDialog(dialog, onSave) {
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const heading = dialog.querySelector('[data-heading]');
    const dueRow = dialog.querySelector('[data-due-row]');
    let editingId = null;
    /** Due date of the task being edited, if any. */
    let editingDue = null;

    // Due date shortcuts push the current due date back (they stack); with
    // no date set they count from tonight 23:59
    for (const button of dialog.querySelectorAll('[data-add-days], [data-add-months]')) {
        button.addEventListener('click', () => {
            let from = fields.dueAt.value ? new Date(fields.dueAt.value) : null;
            if (!from || Number.isNaN(from.getTime())) {
                from = now();
                from.setHours(23, 59, 0, 0);
            }
            const delta = { days: Number(button.dataset.addDays ?? 0), months: Number(button.dataset.addMonths ?? 0) };
            fields.dueAt.value = toLocalInput(addToDate(from, delta));
        });
    }

    const severityOut = dialog.querySelector('[data-severity-value]');
    const syncSeverity = () => (severityOut.textContent = `${fields.severity.value} / ${TASKS.severity.max}`);
    fields.severity.addEventListener('input', syncSeverity);

    const syncKind = () => {
        const daily = fields.kind.value === 'daily';
        dueRow.hidden = daily;
        fields.dueAt.required = !daily;
    };
    for (const radio of fields.kind) radio.addEventListener('change', syncKind);

    function showErrors(errors) {
        for (const out of dialog.querySelectorAll('[data-error]')) {
            const name = out.dataset.error;
            out.textContent = errors[name] ?? '';
            const input = fields[name];
            if (input instanceof HTMLInputElement) {
                input.toggleAttribute('aria-invalid', Boolean(errors[name]));
                if (!out.id) out.id = `task-error-${name}`;
                input.setAttribute('aria-describedby', out.id);
            }
        }
        const first = Object.keys(errors)[0];
        if (first) fields[first]?.focus?.();
    }

    // An error goes away as soon as its field is changed
    for (const name of ['title', 'dueAt', 'severity']) {
        fields[name].addEventListener('input', () => {
            const out = dialog.querySelector(`[data-error="${name}"]`);
            out.textContent = '';
            fields[name].removeAttribute('aria-invalid');
        });
    }
    // The date shortcuts fill the field without an input event
    for (const button of dialog.querySelectorAll('[data-add-days], [data-add-months]')) {
        button.addEventListener('click', () => fields.dueAt.dispatchEvent(new Event('input')));
    }

    /** Checks of the form itself, on top of the task's own rules (validateTask). */
    function formErrors(values) {
        const errors = validateTask(values);
        if (!values.recurring && !errors.dueAt) {
            // A new due date must be ahead; an old task may keep its own
            const unchanged = editingDue !== null && Date.parse(values.dueAt) === Date.parse(editingDue);
            if (!unchanged && Date.parse(values.dueAt) <= now().getTime()) errors.dueAt = 'That date has already passed: pick a later one.';
        }
        if (!values.recurring && fields.dueAt.validity.badInput) errors.dueAt = 'Fill in the whole date and time.';
        return errors;
    }

    form.addEventListener('submit', (e) => {
        if (e.submitter?.value === 'cancel') return; // let the dialog close
        e.preventDefault();
        const recurring = fields.kind.value === 'daily';
        const values = {
            title: fields.title.value,
            severity: Number(fields.severity.value),
            recurring,
            dueAt: recurring || !fields.dueAt.value ? null : new Date(fields.dueAt.value).toISOString(),
        };
        const errors = formErrors(values);
        showErrors(errors);
        if (Object.keys(errors).length) return;
        onSave(values, editingId);
        dialog.close();
    });

    return {
        open(task = null, kind = 'once') {
            editingId = task?.id ?? null;
            editingDue = task?.dueAt ?? null;
            heading.textContent = task ? 'Edit task' : kind === 'daily' ? 'New daily task' : 'New task';
            const defaultDue = now();
            defaultDue.setDate(defaultDue.getDate() + 1);
            defaultDue.setHours(23, 59, 0, 0);
            fields.title.value = task?.title ?? '';
            fields.kind.value = task ? (task.recurring ? 'daily' : 'once') : kind;
            fields.dueAt.value = toLocalInput(task?.dueAt ? new Date(task.dueAt) : defaultDue);
            fields.severity.value = String(task?.severity ?? 3);
            syncKind();
            syncSeverity();
            showErrors({});
            dialog.showModal();
            fields.title.focus();
        },
    };
}

/**
 * Wire the confirmation popup (used instead of window.confirm()).
 * @param {HTMLDialogElement} dialog
 * @returns {(options: { title: string, message: string, confirm?: string, danger?: boolean }) => Promise<boolean>}
 *   Opens the popup; resolves to true when confirmed, false when cancelled,
 *   dismissed with Escape or by clicking outside.
 */
export function createConfirmDialog(dialog) {
    const title = dialog.querySelector('[data-confirm-title]');
    const message = dialog.querySelector('[data-confirm-message]');
    const ok = dialog.querySelector('[data-confirm-ok]');
    const cancel = dialog.querySelector('[data-confirm-cancel]');
    let resolve = null;
    dialog.addEventListener('close', () => {
        resolve?.(dialog.returnValue === 'confirm');
        resolve = null;
    });
    return ({ title: heading, message: text, confirm = 'Confirm', danger = false }) => {
        // A popup still open answers "no" before the new question
        if (dialog.open) dialog.close();
        title.textContent = heading;
        message.textContent = text;
        ok.textContent = confirm;
        ok.classList.toggle('danger', danger);
        dialog.returnValue = '';
        dialog.showModal();
        // Cancel by default: a stray Enter must not delete anything
        cancel.focus();
        return new Promise((r) => (resolve = r));
    };
}

/**
 * Close a popup when the backdrop (anywhere outside it) is clicked. Both the
 * press and the release must be outside, so selecting text in the popup and
 * releasing outside does not close it.
 * @param {HTMLDialogElement} dialog
 */
export function closeOnBackdrop(dialog) {
    const outside = (e) => {
        if (e.target !== dialog) return false;
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => (pressedOutside = outside(e)));
    dialog.addEventListener('click', (e) => {
        // (a popup that must be answered, data-required="true", stays)
        if (pressedOutside && outside(e) && dialog.dataset.required !== 'true') dialog.close();
        pressedOutside = false;
    });
}
