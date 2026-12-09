/**
 * @file The settings popup: sound volumes and colour vision (kept on this
 * device), and the account: start over (reset) or delete it.
 */

import { prefs } from '../prefs.js';
import { VISIONS } from '../colors.js';
import { h } from './dom.js';

/**
 * Wire the settings popup.
 * @param {HTMLDialogElement} dialog
 * @param {object} actions
 * @param {() => Promise<void>} actions.onReset Asks, then wipes the game (and starts a new one).
 * @param {(password: string) => Promise<void>} actions.onDelete Deletes the account; throws with a message to show.
 * @param {() => void} actions.onVision The colour vision changed (in prefs): recolour.
 * @param {ReturnType<import('./music.js').createMusicPlayer>} [music] Its track, under the music volume.
 * @returns {{ open: () => void }}
 */
export function createSettingsDialog(dialog, { onReset, onDelete, onVision }, music) {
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

    // Music while the page is hidden
    const background = dialog.querySelector('input[name="musicInBackground"]');
    background.addEventListener('change', () => prefs.set({ musicInBackground: background.checked }));

    // What the music is playing
    const musicHint = dialog.querySelector('[data-music-hint]');
    const showMusic = () => {
        const track = music?.current();
        musicHint.textContent = !music?.tracks().length
            ? 'No music yet.'
            : track
              ? `Now playing: ${track.title}${track.credit ? ` (${track.credit})` : ''}.`
              : 'Music plays after your first click, with a pause between tracks.';
    };
    music?.onChange(showMusic);
    showMusic();

    // Colour vision: the map follows at once
    const visionHint = dialog.querySelector('[data-vision-hint]');
    dialog
        .querySelector('[data-vision] legend')
        .after(
            h(
                'div',
                { class: 'choices' },
                ...Object.entries(VISIONS).map(([value, v]) =>
                    h('label', { title: v.hint }, h('input', { type: 'radio', name: 'vision', value }), ` ${v.label}`),
                ),
            ),
        );
    const visions = [...dialog.querySelectorAll('input[name="vision"]')];
    const showVision = (vision) => {
        for (const input of visions) input.checked = input.value === vision;
        visionHint.textContent = VISIONS[vision].hint;
    };
    for (const input of visions) {
        input.addEventListener('change', () => {
            prefs.set({ vision: input.value });
            showVision(input.value);
            onVision();
        });
    }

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
            background.checked = p.musicInBackground;
            showVision(p.vision);
            deleteForm.hidden = true;
            deleteOpen.hidden = false;
            password.value = '';
            deleteError.textContent = '';
            dialog.showModal();
        },
    };
}
