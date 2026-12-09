/**
 * @file The settings popup: sound volumes (kept on this device), and the
 * account: start over (reset) or delete it.
 */

import { prefs } from '../prefs.js';
import { playCrossOut } from './sound.js';

/**
 * Wire the settings popup.
 * @param {HTMLDialogElement} dialog
 * @param {object} actions
 * @param {() => Promise<void>} actions.onReset Asks, then wipes the game (and starts a new one).
 * @param {(password: string) => Promise<void>} actions.onDelete Deletes the account; throws with a message to show.
 * @returns {{ open: () => void }}
 */
export function createSettingsDialog(dialog, { onReset, onDelete }) {
    const sliders = {
        music: dialog.querySelector('input[name="music"]'),
        effects: dialog.querySelector('input[name="effects"]'),
    };
    const show = (name) => (dialog.querySelector(`[data-volume="${name}"]`).textContent = `${sliders[name].value} %`);
    for (const [name, slider] of Object.entries(sliders)) {
        slider.addEventListener('input', () => {
            prefs.set({ [name]: Number(slider.value) / 100 });
            show(name);
        });
    }
    // A sample of the new volume, once the slider is let go
    sliders.effects.addEventListener('change', () => playCrossOut());

    const deleteForm = dialog.querySelector('[data-delete-form]');
    const password = deleteForm.elements.password;
    const deleteError = dialog.querySelector('[data-error="password"]');
    const deleteOpen = dialog.querySelector('[data-delete-open]');
    deleteOpen.addEventListener('click', () => {
        deleteForm.hidden = false;
        deleteOpen.hidden = true;
        password.focus();
    });
    password.addEventListener('input', () => {
        deleteError.textContent = '';
        password.removeAttribute('aria-invalid');
    });
    deleteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const button = deleteForm.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
            await onDelete(password.value);
        } catch (err) {
            deleteError.textContent = err.message;
            password.setAttribute('aria-invalid', '');
            password.select();
        } finally {
            button.disabled = false;
        }
    });

    dialog.querySelector('[data-reset]').addEventListener('click', () => onReset());
    dialog.querySelector('[data-settings-close]').addEventListener('click', () => dialog.close());

    return {
        open() {
            const p = prefs.get();
            for (const name of Object.keys(sliders)) {
                sliders[name].value = String(Math.round(p[name] * 100));
                show(name);
            }
            deleteForm.hidden = true;
            deleteOpen.hidden = false;
            password.value = '';
            deleteError.textContent = '';
            dialog.showModal();
        },
    };
}
