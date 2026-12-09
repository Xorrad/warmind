/**
 * @file Dragging tasks into and out of projects: a one-off task (a row
 * marked draggable by tasks.js) dropped on a project joins it; dropped on
 * the todo list (or its tab), it leaves its project. Held over a tab of the
 * folder, a dragged task opens that list. While dragging, the place under the
 * pointer is outlined: green if the task may go there, red if not (dropping
 * there then says why). The edit popup does the same without a mouse.
 */

/** MIME type of a dragged task (its id). */
const TYPE = 'application/x-warmind-task';

/**
 * @param {HTMLElement} root Where the task rows and the drop places are (the sidebar).
 * @param {{
 *   openList: (name: string) => void,
 *   check: (taskId: string, projectId: string|null) => string|null|undefined,
 *   onMove: (taskId: string, projectId: string|null) => void,
 *   onRefused: (message: string) => void,
 * }} handlers check: why the task cannot go there (null if it can, undefined
 *   if it is there already).
 */
export function setupTaskDrag(root, { openList, check, onMove, onRefused }) {
    let dragged = null;
    let zone = null;
    /** The tab held over, and when it opens its list. */
    let hover = null;
    let timer = 0;
    const holdTab = (tab) => {
        if (tab === hover) return;
        clearTimeout(timer);
        hover = tab;
        if (tab) timer = setTimeout(() => openList(tab.dataset.view), 550);
    };

    /** The drop place under an element: a project, or the todo list (null). */
    const zoneOf = (el) => el?.closest?.('.project[data-project-id], [data-page="todo"], .folder-tab[data-view="todo"]') ?? null;
    const projectOf = (z) => (z.matches('.project') ? z.dataset.projectId : null);

    const mark = (z, state) => {
        if (zone && zone !== z) zone.classList.remove('drop-ok', 'drop-refused');
        zone = z;
        if (!z) return;
        z.classList.toggle('drop-ok', state === 'ok');
        z.classList.toggle('drop-refused', state === 'refused');
    };

    root.addEventListener('dragstart', (e) => {
        const row = e.target.closest?.('.task[draggable="true"]');
        if (!row) return;
        dragged = row.dataset.taskId;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(TYPE, dragged);
        // (some browsers only drag with a text type)
        e.dataTransfer.setData('text/plain', row.querySelector('.task-title')?.textContent ?? '');
        row.classList.add('dragging');
        root.classList.add('dragging-task');
    });

    root.addEventListener('dragover', (e) => {
        if (!dragged) return;
        holdTab(e.target.closest?.('.folder-tab') ?? null);
        const z = zoneOf(e.target);
        if (!z) return mark(null);
        const error = check(dragged, projectOf(z));
        if (error === undefined) return mark(null); // where it is already
        // Accepted either way (the outline tells), so a refused drop can say why
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        mark(z, error ? 'refused' : 'ok');
    });

    root.addEventListener('dragleave', (e) => {
        if (zone && !zone.contains(e.relatedTarget)) mark(null);
    });

    root.addEventListener('drop', (e) => {
        if (!dragged) return;
        const z = zoneOf(e.target);
        if (!z) return;
        e.preventDefault();
        const projectId = projectOf(z);
        const error = check(dragged, projectId);
        if (error) onRefused(error);
        else if (error === null) onMove(dragged, projectId);
        end();
    });

    function end() {
        holdTab(null);
        mark(null);
        root.querySelector('.task.dragging')?.classList.remove('dragging');
        root.classList.remove('dragging-task');
        dragged = null;
    }
    root.addEventListener('dragend', end);
}
