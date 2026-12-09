/**
 * @file Which list is open in the task folder (a tab each: todo, projects,
 * streaks, done), remembered in this browser. On a phone the map and each
 * list take the whole screen in turn, switched from a bar at the bottom.
 * Every `[data-view]` button switches; `[data-page]` are the lists.
 */

const KEY = 'warmind.view.v1';
const PAGES = ['todo', 'projects', 'streaks', 'completed'];

/**
 * @param {HTMLElement} app The page: `show-tasks` on it shows a list instead
 *   of the map (phones only; on a wider screen both are shown).
 * @returns {{ show: (view: string) => void }} Open a list, or the map.
 */
export function setupViews(app) {
    let page = 'todo';
    try {
        const saved = localStorage.getItem(KEY);
        if (PAGES.includes(saved)) page = saved;
    } catch {
        // Storage unavailable: the todo list
    }
    const buttons = [...app.querySelectorAll('[data-view]')];
    const pages = [...app.querySelectorAll('[data-page]')];

    const sync = () => {
        const onList = app.classList.contains('show-tasks');
        for (const b of buttons) {
            const view = b.dataset.view;
            const inBar = Boolean(b.closest('.mobile-tabs'));
            // In the folder, the open list; in the phone bar, what is on screen
            const current = inBar ? (view === 'map' ? !onList : onList && view === page) : view === page;
            b.classList.toggle('active', current);
            if (b.getAttribute('role') === 'tab') {
                b.setAttribute('aria-selected', String(current));
                b.tabIndex = current ? 0 : -1;
            } else if (current) b.setAttribute('aria-current', 'page');
            else b.removeAttribute('aria-current');
        }
        for (const p of pages) p.hidden = p.dataset.page !== page;
    };

    const show = (view) => {
        if (view === 'map') {
            app.classList.remove('show-tasks');
        } else if (PAGES.includes(view)) {
            page = view;
            app.classList.add('show-tasks');
            try {
                localStorage.setItem(KEY, page);
            } catch {
                // Not remembered, still works
            }
        }
        sync();
    };

    for (const b of buttons) b.addEventListener('click', () => show(b.dataset.view));
    // Arrow keys move along the folder's tabs
    app.querySelector('.folder-tabs')?.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = PAGES[(PAGES.indexOf(page) + step + PAGES.length) % PAGES.length];
        show(next);
        app.querySelector(`.folder-tab[data-view="${next}"]`)?.focus();
    });
    sync();
    return { show };
}
