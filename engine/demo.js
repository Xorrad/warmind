/**
 * @file Generated sample data for manual testing (the "demo" session).
 *
 * Produces a realistic, sizeable task list: open tasks spread from overdue
 * to months ahead, daily tasks in every streak state, and a long history of
 * completed tasks, and a project under way (some of its tasks done). Dates
 * are relative to `now`; everything else depends only on the seed, so the
 * same seed gives the same data set.
 */

import { createRng } from './rng.js';
import { createTask, dayKey, shiftDay } from './tasks.js';
import { createProject } from './projects.js';
import { uniqueMedal } from './medals.js';

const DAY = 24 * 60 * 60 * 1000;

const ACTIONS = ['Finish', 'Review', 'Submit', 'Read', 'Write', 'Prepare', 'Revise', 'Proofread', 'Outline', 'Practise'];
const SUBJECTS = [
    'IHM report',
    'linear algebra homework',
    'networks lab',
    'compilers project',
    'English essay',
    'statistics exercises',
    'database schema',
    'OS course notes',
    'history presentation',
    'internship cover letter',
    'graph theory problem set',
    'security CTF write-up',
];
const CHORES = [
    'Pay rent',
    'Book dentist appointment',
    'Renew bus pass',
    'Call the bank',
    'Back up laptop',
    'Clean the flat',
    'Buy groceries',
    'Return library books',
];

/**
 * Daily habits and the shape of their history: `days` back from today,
 * done with probability `rate`, with optional forced states for today and
 * yesterday so every streak display is covered.
 */
const HABITS = [
    { title: 'Anki flash cards', severity: 2, days: 45, rate: 1, today: true },
    { title: 'Duolingo', severity: 1, days: 120, rate: 1, today: false },
    { title: '30 min workout', severity: 3, days: 60, rate: 0.6, today: false },
    { title: 'Read 20 pages', severity: 2, days: 30, rate: 0.5, today: true, yesterday: false },
    { title: 'Journal', severity: 1, days: 0, rate: 0, today: false },
    { title: 'Practise guitar', severity: 2, days: 40, rate: 0.9, today: false, yesterday: false },
    { title: 'Meditate', severity: 1, days: 2, rate: 1, today: true },
    { title: 'Code kata', severity: 3, days: 90, rate: 0.75, today: true },
];

/**
 * The project under way: its tasks, and how many days from today each is
 * due, or was done (done: days ago; due is then in the past too).
 */
const PROJECT = {
    title: 'Graduation thesis',
    startedDaysAgo: 12,
    tasks: [
        { title: 'Pick the thesis subject', severity: 2, due: -8, done: 9 },
        { title: 'Read the related papers', severity: 3, due: -2, done: 3 },
        { title: 'Write the outline', severity: 3, due: 2 },
        { title: 'Draft the introduction', severity: 4, due: 6 },
        { title: 'Send the draft to the supervisor', severity: 5, due: 14 },
    ],
};

/**
 * Projects completed before: their medals, how many days ago each was won,
 * and the tasks it took.
 */
const PAST_PROJECTS = [
    { title: 'Move to the new flat', daysAgo: 4, tasks: ['Pack the books', 'Book the van', 'Cancel the internet', 'Clean the old flat'] },
    { title: 'Networks exam', daysAgo: 11, tasks: ['Revise routing', 'Do the past papers', 'Sit the exam'] },
    { title: 'Tax return', daysAgo: 19, tasks: ['Gather the payslips', 'Fill in the form', 'Send it'] },
    { title: 'Compilers project', daysAgo: 27, tasks: ['Write the lexer', 'Write the parser', 'Generate the code', 'Hand it in'] },
    { title: 'Spring cleaning', daysAgo: 38, tasks: ['Empty the cellar', 'Wash the windows'] },
    { title: 'Bike repair', daysAgo: 52, tasks: ['Order the chain', 'Fit the chain', 'True the wheel'] },
    { title: 'Internship applications', daysAgo: 67, tasks: ['Update the CV', 'Write the cover letter', 'Send five applications'] },
    { title: 'History presentation', daysAgo: 81, tasks: ['Pick the subject', 'Make the slides', 'Rehearse', 'Present it'] },
    { title: 'Learn to cook five dishes', daysAgo: 104, tasks: ['Risotto', 'Curry', 'Lasagne', 'Ramen', 'Tarte tatin'] },
    { title: 'Half marathon', daysAgo: 133, tasks: ['Run 10 km', 'Run 15 km', 'Run the race'] },
];

/**
 * The campaign of the demo mode (demo-mode.js), started without the new game
 * menu: a small map (quick to draw) and a few factions, with regiments on
 * every front, so there are battles to show from the first day.
 * @type {{ seed: string, setup: import('./setup.js').Setup }}
 */
export const DEMO_CAMPAIGN = {
    seed: 'warmind-demo',
    setup: { size: 'small', factions: 4, points: 85, difficulty: 'easy', placement: 'frontline', player: 0 },
};

/**
 * @param {{ now: Date, seed?: string, counts?: { todo?: number, completed?: number }, unsettledDays?: number,
 *   overdue?: boolean }} options
 *   `unsettledDays`: days ended and not settled yet, credited when the data is opened.
 *   `overdue`: some open tasks overdue or due today and tomorrow (by default); without, they are
 *   all due in two days or more, so the next days grant points (an overdue task loses the day).
 * @returns {{ tasks: import('./tasks.js').Task[], ledger: import('./tick.js').Ledger,
 *   projects: import('./projects.js').Project[], medals: import('./projects.js').Medal[],
 *   ceasefires: import('./ceasefire.js').Ceasefire[] }}
 */
export function generateDemoData({ now, seed = 'demo', counts = {}, unsettledDays = 2, overdue = true }) {
    const rng = createRng(seed);
    const todoCount = counts.todo ?? 30;
    const completedCount = counts.completed ?? 150;
    const tasks = [];
    let nextId = 0;
    const id = () => `demo-${nextId++}`;

    const title = () => (rng.chance(0.2) ? rng.pick(CHORES) : `${rng.pick(ACTIONS)} ${rng.pick(SUBJECTS)}`);
    // A time of day between 08:00 and 23:30, on the half hour
    const at = (base, dayOffset) => {
        const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset);
        d.setHours(rng.int(8, 23), rng.chance(0.5) ? 0 : 30, 0, 0);
        return d;
    };
    const make = (fields, createdAt) =>
        createTask({ title: title(), severity: rng.int(1, 5), recurring: false, ...fields }, { id: id(), now: createdAt });

    // Open tasks: a few overdue, some due today and tomorrow, most later on
    const spread = overdue
        ? [
              [0.1, () => -rng.int(1, 4)],
              [0.15, () => 0],
              [0.15, () => 1],
              [0.35, () => rng.int(2, 7)],
              [0.25, () => rng.int(8, 60)],
          ]
        : [
              [0.4, () => rng.int(2, 5)],
              [0.35, () => rng.int(6, 14)],
              [0.25, () => rng.int(15, 60)],
          ];
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59);
    let cumulative = 0;
    for (const [share, offset] of spread) {
        // Round the running total, so the parts always add up to todoCount
        const n = Math.round(todoCount * (cumulative + share)) - Math.round(todoCount * cumulative);
        cumulative += share;
        for (let i = 0; i < n; i++) {
            const days = offset();
            // "Due today" tasks stay ahead of now, so they are not overdue yet
            const due = days === 0 ? new Date(Math.min(now.getTime() + rng.int(1, 6) * 3600e3, endOfToday.getTime())) : at(now, days);
            const created = new Date(Math.min(now.getTime() - 3600e3, due.getTime() - rng.int(1, 10) * DAY));
            tasks.push(make({ dueAt: due.toISOString() }, created));
        }
    }

    // Daily tasks in every streak state
    const today = dayKey(now);
    for (const habit of HABITS) {
        let doneOn = [];
        for (let back = habit.days; back >= 1; back--) if (rng.next() < habit.rate) doneOn.push(shiftDay(today, -back));
        if (habit.yesterday === false) doneOn = doneOn.filter((d) => d !== shiftDay(today, -1));
        if (habit.today) doneOn.push(today);
        const created = new Date(now.getTime() - (Math.max(habit.days, 7) + 1) * DAY);
        tasks.push({
            ...createTask({ title: habit.title, severity: habit.severity, recurring: true }, { id: id(), now: created }),
            doneOn,
        });
    }

    // Completed history over the last ~6 months, about 15% finished late
    for (let i = 0; i < completedCount; i++) {
        const completedAt = new Date(now.getTime() - rng.range(0.05, 180) * DAY);
        const late = rng.chance(0.15);
        const due = new Date(completedAt.getTime() + (late ? -rng.range(0.1, 3) : rng.range(0.1, 10)) * DAY);
        const created = new Date(Math.min(completedAt.getTime(), due.getTime()) - rng.range(1, 14) * DAY);
        tasks.push({ ...make({ dueAt: due.toISOString() }, created), completedAt: completedAt.toISOString() });
    }

    // A project under way: two tasks done, three to go (the first one soon)
    const started = new Date(now.getTime() - PROJECT.startedDaysAgo * DAY);
    const project = createProject({ title: PROJECT.title }, { id: id(), now: started });
    for (const t of PROJECT.tasks) {
        const task = createTask(
            { title: t.title, severity: t.severity, recurring: false, dueAt: at(now, t.due).toISOString(), projectId: project.id },
            { id: id(), now: started },
        );
        const doneAt = t.done ? new Date(now.getTime() - t.done * DAY) : null;
        tasks.push(doneAt ? { ...task, completedAt: doneAt.toISOString() } : task);
    }

    // The medals of the projects completed before (the projects themselves are gone from the lists)
    const designs = [project.medal];
    const medals = PAST_PROJECTS.map((past, i) => {
        const design = uniqueMedal(`${seed}-medal-${i}`, designs);
        designs.push(design);
        return {
            id: `medal-past-${i}`,
            projectId: `past-${i}`,
            title: past.title,
            design,
            tasks: past.tasks.length,
            taskTitles: past.tasks,
            awardedOn: shiftDay(today, -past.daysAgo),
        };
    });

    // Last settled before the unsettled days (by default three days ago, so
    // opening the session credits two days). No ceasefire: the war is on, so units can move, attack and recruit
    // (and one can still be declared)
    return {
        tasks,
        ledger: { balance: 85, settledThrough: shiftDay(today, -1 - unsettledDays) },
        projects: [project],
        medals,
        ceasefires: [],
    };
}
