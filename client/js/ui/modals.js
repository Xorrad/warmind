/**
 * @file Popups: add/edit task, add/rename project, confirmations, and what
 * all popups share (closing on a click outside them).
 */

import { TASKS } from '/engine/config.js';
import { validateTask } from '/engine/tasks.js';
import { validateProject, moveError, isOpen, canJoin, isLocked } from '/engine/projects.js';
import { uniqueMedal, designMedal } from '/engine/medals.js';
import { PROJECTS } from '/engine/config.js';
import { medalSvg, medalName as shownName } from './medals.js';
import { now } from '../clock.js';
import { t, translateMessage } from '../i18n.js';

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
 * Enter in a field saves the form. (Left to the browser, Enter would press
 * the form's first button: Cancel.)
 * @param {HTMLFormElement} form
 */
function enterSaves(form) {
    form.addEventListener('keydown', (e) => {
        const field = e.target instanceof HTMLInputElement && !['button', 'submit', 'checkbox', 'radio'].includes(e.target.type);
        if (e.key !== 'Enter' || !field || e.isComposing) return;
        e.preventDefault();
        form.requestSubmit(form.querySelector('button[value="save"]'));
    });
}

/**
 * Wire the add/edit task dialog.
 * @param {HTMLDialogElement} dialog
 * @param {(fields: import('/engine/tasks.js').TaskFields, id: string|null) => void} onSave
 * @param {() => import('/engine/projects.js').Project[]} getProjects
 * @returns {{ open: (task?: import('/engine/tasks.js').Task|null, kind?: 'once'|'daily', projectId?: string|null) => void }}
 */
export function createTaskDialog(dialog, onSave, getProjects = () => []) {
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const heading = dialog.querySelector('[data-heading]');
    const dueRow = dialog.querySelector('[data-due-row]');
    const projectRow = dialog.querySelector('[data-project-row]');
    const projectHint = dialog.querySelector('[data-project-hint]');
    enterSaves(form);
    let editingId = null;
    /** The task being edited, if any. */
    let editing = null;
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
        // Projects hold tasks with a due date only
        projectRow.hidden = daily || !fields.projectId.options.length;
    };

    /**
     * The project choices: none, the open projects, and the task's own
     * project even if completed (then it cannot leave it). A task already
     * done cannot join one.
     */
    function fillProjects(selected) {
        const projects = getProjects();
        const own = editing?.projectId ? projects.find((p) => p.id === editing.projectId) : null;
        const choices = projects.filter((p) => isOpen(p) || p === own);
        fields.projectId.replaceChildren(
            new Option(t('None (todo list)'), ''),
            ...choices.map((p) => new Option(isOpen(p) ? p.title : t('{project} (completed)', { project: p.title }), p.id)),
        );
        fields.projectId.value = selected ?? '';
        // (a daily task being made one-off may still join one)
        const doneAlready = editing && !editing.recurring && !editing.projectId && !canJoin(editing);
        const doneBefore = editing && isLocked(editing, now());
        const locked = (own && !isOpen(own)) || doneAlready || doneBefore;
        fields.projectId.disabled = Boolean(locked);
        projectHint.textContent =
            own && !isOpen(own)
                ? t('The project is completed: the task stays with it.')
                : doneBefore
                  ? t('Done on an earlier day: the task stays with its project.')
                  : locked
                    ? t('Only tasks still to do can join a project.')
                    : choices.length
                      ? t('A project completes the day after its last task is done.')
                      : '';
        // No project at all: the field is not worth showing
        if (!choices.length) fields.projectId.replaceChildren();
    }
    for (const radio of fields.kind) radio.addEventListener('change', syncKind);

    function showErrors(errors) {
        for (const out of dialog.querySelectorAll('[data-error]')) {
            const name = out.dataset.error;
            out.textContent = translateMessage(errors[name] ?? '');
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
    for (const name of ['title', 'dueAt', 'severity', 'projectId']) {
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
            if (!unchanged && Date.parse(values.dueAt) <= now().getTime())
                errors.dueAt = t('That date has already passed: pick a later one.');
        }
        if (!values.recurring && fields.dueAt.validity.badInput) errors.dueAt = t('Fill in the whole date and time.');
        // The project (the same rules as the game's)
        const asTask = editing
            ? { ...editing, recurring: values.recurring }
            : { recurring: values.recurring, completedAt: null, projectId: null };
        const projectError = moveError(asTask, values.projectId, getProjects(), now());
        if (projectError) errors.projectId = projectError;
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
            // (a locked choice keeps the task where it is)
            projectId: recurring ? null : fields.projectId.disabled ? (editing?.projectId ?? null) : fields.projectId.value || null,
        };
        const errors = formErrors(values);
        showErrors(errors);
        if (Object.keys(errors).length) return;
        onSave(values, editingId);
        dialog.close();
    });

    return {
        open(task = null, kind = 'once', projectId = null) {
            editingId = task?.id ?? null;
            editing = task;
            editingDue = task?.dueAt ?? null;
            heading.textContent = task ? t('Edit task') : kind === 'daily' ? t('New daily task') : t('New task');
            const defaultDue = now();
            defaultDue.setDate(defaultDue.getDate() + 1);
            defaultDue.setHours(23, 59, 0, 0);
            fields.title.value = task?.title ?? '';
            fields.kind.value = task ? (task.recurring ? 'daily' : 'once') : kind;
            fields.dueAt.value = toLocalInput(task?.dueAt ? new Date(task.dueAt) : defaultDue);
            fields.severity.value = String(task?.severity ?? 3);
            fillProjects(task ? (task.projectId ?? null) : projectId);
            syncKind();
            syncSeverity();
            showErrors({});
            dialog.showModal();
            fields.title.focus();
        },
    };
}

/** A fresh seed for a medal design. */
const medalSeed = () =>
    globalThis.crypto?.randomUUID?.().slice(0, 13) ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/**
 * Wire the add/rename project dialog, with the project's medal: designed
 * when the dialog opens for a new project, redesigned on request (unlike
 * every other medal) until the project is completed. Its name is the
 * design's own, unless the player gives one (kept through redesigns).
 * @param {HTMLDialogElement} dialog
 * @param {(fields: { title: string, medal: import('/engine/medals.js').MedalDesign }, id: string|null) => void} onSave
 * @param {() => import('/engine/medals.js').MedalDesign[]} takenDesigns The medals of the
 *   projects and of the medals won.
 * @returns {{ open: (project?: import('/engine/projects.js').Project|null) => void }}
 */
export function createProjectDialog(dialog, onSave, takenDesigns = () => []) {
    const form = dialog.querySelector('form');
    const { title } = form.elements;
    const heading = dialog.querySelector('[data-heading]');
    const error = dialog.querySelector('[data-error="title"]');
    const preview = dialog.querySelector('[data-medal-preview]');
    const medalName = form.elements.medalName;
    medalName.maxLength = PROJECTS.medalNameMaxLength;
    enterSaves(form);
    let editingId = null;
    /** The design shown, and those it must differ from (all but its own project's). */
    let design = null;
    let others = [];
    /** The design's own name (the name given, if any, is in the field). */
    const ownName = () => designMedal(design.seed).name;
    const nameOf = () => medalName.value.trim() || ownName();
    // (the design's own name, in the player's language)
    const shown = () => medalName.value.trim() || shownName(designMedal(design.seed));
    const showMedal = () => {
        preview.replaceChildren(medalSvg(design, shown()));
        medalName.placeholder = shownName(designMedal(design.seed));
    };
    medalName.addEventListener('input', () => preview.firstElementChild?.setAttribute('aria-label', shown()));
    dialog.querySelector('[data-medal-reroll]').addEventListener('click', () => {
        design = uniqueMedal(medalSeed(), [...others, design]);
        showMedal();
    });
    const show = (message) => {
        error.textContent = translateMessage(message ?? '');
        title.toggleAttribute('aria-invalid', Boolean(message));
    };
    if (!error.id) error.id = 'project-error-title';
    title.setAttribute('aria-describedby', error.id);
    title.addEventListener('input', () => show(null));
    form.addEventListener('submit', (e) => {
        if (e.submitter?.value === 'cancel') return;
        e.preventDefault();
        const errors = validateProject({ title: title.value });
        show(errors.title);
        if (errors.title) return title.focus();
        onSave({ title: title.value, medal: { ...design, name: nameOf() } }, editingId);
        dialog.close();
    });
    return {
        open(project = null) {
            editingId = project?.id ?? null;
            heading.textContent = project ? t('Edit project') : t('New project');
            title.value = project?.title ?? '';
            const taken = takenDesigns();
            others = project ? taken.filter((d) => d !== project.medal) : taken;
            design = project?.medal ?? uniqueMedal(medalSeed(), others);
            // (a name of its own shows in the field; the design's, as its placeholder)
            medalName.value = design.name !== ownName() ? design.name : '';
            showMedal();
            show(null);
            dialog.showModal();
            title.focus();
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
    return ({ title: heading, message: text, confirm = t('Confirm'), danger = false }) => {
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
