/**
 * @file The settings popup: sound volumes, language and colour vision
 * (kept on this device), demo mode, and the account: start over (reset) or
 * delete it.
 */

import { prefs } from '../prefs.js';
import { VISIONS } from '../colors.js';
import { h } from './dom.js';
import { t, LANGUAGES, language, setLanguage } from '../i18n.js';

/**
 * Wire the settings popup.
 * @param {HTMLDialogElement} dialog
 * @param {object} actions
 * @param {() => Promise<void>} actions.onReset Asks, then wipes the game (and starts a new one).
 * @param {(password: string) => Promise<void>} actions.onDelete Deletes the account; throws with a message to show.
 * @param {() => void} actions.onVision The colour vision changed (in prefs): recolour.
 * @param {boolean} actions.demoMode Whether demo mode is on (this page is the demo).
 * @param {(on: boolean) => void} actions.onDemo Turn demo mode on or off (the page reloads).
 * @param {() => void} actions.onDemoReset Start the demo over (the page reloads, in demo mode).
 * @param {ReturnType<import('./music.js').createMusicPlayer>} [music] Its track, under the music volume.
 * @returns {{ open: () => void }}
 */
export function createSettingsDialog(dialog, { onReset, onDelete, onVision, demoMode, onDemo, onDemoReset }, music) {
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
            ? t('No music yet.')
            : track
              ? t('Now playing: {track}.', { track: `${track.title}${track.credit ? ` (${track.credit})` : ''}` })
              : t('Music is paused: press play on the radio to start it, with a pause between tracks.');
    };
    music?.onChange(showMusic);
    showMusic();

    // Language: each in its own name; the page reloads in it
    dialog
        .querySelector('[data-language] legend')
        .after(
            h(
                'div',
                { class: 'choices' },
                ...Object.entries(LANGUAGES).map(([value, l]) =>
                    h('label', { lang: value }, h('input', { type: 'radio', name: 'language', value }), ` ${l.label}`),
                ),
            ),
        );
    const languages = [...dialog.querySelectorAll('input[name="language"]')];
    for (const input of languages) input.addEventListener('change', () => setLanguage(input.value));

    // Colour vision: the map follows at once
    const visionHint = dialog.querySelector('[data-vision-hint]');
    dialog
        .querySelector('[data-vision] legend')
        .after(
            h(
                'div',
                { class: 'choices' },
                ...Object.entries(VISIONS).map(([value, v]) =>
                    h('label', { title: t(v.hint) }, h('input', { type: 'radio', name: 'vision', value }), ` ${t(v.label)}`),
                ),
            ),
        );
    const visions = [...dialog.querySelectorAll('input[name="vision"]')];
    const showVision = (vision) => {
        for (const input of visions) input.checked = input.value === vision;
        visionHint.textContent = t(VISIONS[vision].hint);
    };
    for (const input of visions) {
        input.addEventListener('change', () => {
            prefs.set({ vision: input.value });
            showVision(input.value);
            onVision();
        });
    }

    // Demo mode: the page reloads into the demo, or back to the real game
    const demo = dialog.querySelector('input[name="demoMode"]');
    demo.addEventListener('change', () => onDemo(demo.checked));
    dialog.querySelector('[data-demo-reset]').addEventListener('click', () => onDemoReset());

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
            for (const input of languages) input.checked = input.value === language();
            demo.checked = demoMode;
            deleteForm.hidden = true;
            deleteOpen.hidden = false;
            password.value = '';
            deleteError.textContent = '';
            dialog.showModal();
        },
    };
}
