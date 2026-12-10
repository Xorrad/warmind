# WarMind

> Discipline is the soul of an army.
> — George Washington

![WarMind: the task panel on the left, the campaign map on the right](docs/screenshot.jpg)

**Play it online: [warmind.wallball.fun](https://warmind.wallball.fun)**

## Contents

- [Introduction](#introduction)
- [Features](#features)
- [Difficulties](#difficulties)
- [Architecture](#architecture)
- [Usage](#usage)

## Introduction

WarMind is a website that turns a todo-list into a grand strategy game. The
user leads a faction in a country torn by civil war: finishing their real
homework, goals and daily habits earns the action points their army needs to
move, attack, resupply and recruit. Leaving tasks to rot costs points, and an
overdue task leaves the army without orders for the day.

IHM project (S7) for the year 2026-2027, made by:
- Aymeric Emond

The full report (creation, design, development and deployment) is in
[docs/plan.pdf](docs/plan.pdf).

## Features

### Tasks

Tasks have a title, a severity and a due date, and are sorted by how soon
they are due. Each one shows the points it would bring if it were completed
today.
- **Daily tasks** come back every day and count a *streak*.
- **Projects** group the tasks of a bigger goal, and award a unique medal
  when they are completed.

### Daily points

Each day that ends is *settled*: the user receives a base amount of points,
which grows with the size of their faction, minus a share for every
unfinished task (more for severe tasks and for tasks close to their due
date), plus a bonus for the tasks completed that day. Any overdue task sets
the points of the day to zero.

### Map

Every campaign has its own map, generated from a seed: irregular provinces
with terrains (plains, forests, hills, mountains, cities), mountain ranges,
rivers, lakes, coasts, towns, roads and highways, and names from several
invented cultures. The map has a political, a terrain and a culture view.

### Units

Units are drawn as military symbols, with a size (from a battalion to an
army), a strength and a motivation. Their orders cost action points:
- **Move** to a neighbouring province, more expensive across a river without
  a bridge.
- **Attack** an enemy province, possibly with units from several provinces.
- **Relocate** further along the roads, through the player's own land.
- **Strengthen** a weakened unit, **stack** units together or **split** them.
- **Recruit** new battalions in towns, ready the next day.

### Combat

A battle depends on the size, strength and motivation of both sides, on the
terrain, and on some luck. The odds are shown before attacking. Both sides
lose strength; the losers retreat, or are destroyed when they cannot.

### Enemies

The enemy factions earn points and play by the same rules as the player, once
a day. They break out of pockets, hold the provinces their supply goes
through, attack where the odds are good, recruit, and spread their troops
along the front.

### Encirclement

Units cut off from their faction's main territory are *encircled*: they lose
strength every day until they break out, or disappear.

### Daily report

When the user comes back, a report tells what happened while they were away
(points earned, battles, provinces won and lost), and the day can be replayed
on the map, one battle at a time.

### Ceasefire

For vacations: during a ceasefire, no points are earned or lost, nobody
attacks, streaks are kept, and the due dates of the tasks move back by its
length.

### Interface

- The interface is a general's desk: a wooden table, paper sheets, an
  atlas-style map, stamps and medals.
- Period music on a radio, and sounds for checking tasks, stamps and battles.
- Three languages: English, German and French.
- A colour-vision setting for colour-blind players.
- A layout for smartphones, with the map and the task lists in separate tabs.
- A **demo mode** in the settings: a sandbox kept in the browser, with sample
  tasks and a *Skip day* button, to show every feature without touching the
  real campaign.

## Difficulties

The hardest problem came from the hosting. The first back-end was a Node.js
server, which the shared host stopped: it does not allow programs that keep
running. The API was rewritten in PHP, which the host runs on each request,
keeping the same data, so the accounts and saves carried over. With no
program running on the server, the days are now settled in the browser when
the user comes back, and the server checks that each save is plausible.

Making the map readable took many iterations. Random provinces alone look
messy: the coasts, mountains, rivers, towns and roads had to make sense
together.

Finally, balancing the game took a lot of playing. Too many points made the
tasks useless, too few made the game frustrating, and the enemy AI was tuned
by simulating whole campaigns.

## Architecture

The interface is kept apart from the game rules:

```mermaid
flowchart LR
    subgraph Browser
        UI["client/<br>interface: task panel, map, popups"]
        Engine["engine/<br>game rules: map, points, orders,<br>combat, enemies, days"]
        UI -- "orders" --> Engine
        Engine -- "new state" --> UI
    end
    subgraph Server
        API["php/<br>accounts and saves"]
        DB[("SQLite")]
        API --> DB
    end
    UI -- "JSON over HTTPS" --> API
```

- `engine/`: the game, in pure JavaScript, with no access to the page or the
  network, so that it can be tested on its own.
- `client/`: the website (HTML, CSS and JavaScript modules, no framework).
- `php/`: the API (accounts, sessions, saves).
- `tests/`: the automated tests (Vitest).
- `scripts/`: building and deploying the website.
- `docs/`: the report and the mockups.

## Usage

The game is online at [warmind.wallball.fun](https://warmind.wallball.fun):
create an account, choose a faction and a map, and add your first tasks.

To run it locally, you need [Node.js](https://nodejs.org) 24 and
[PHP](https://www.php.net) 8.4 with the `pdo_sqlite` extension:

```sh
npm install
cp .env.example .env
npm run dev
```

Then open [localhost:3000](http://localhost:3000). Other commands:

| Command | What it does |
|---|---|
| `npm test` | Run the tests |
| `npm run lint` | Check the code with ESLint |
| `npm run format` | Format the code with Prettier |
| `npm run build` | Build the website folder to deploy |

Every push to `main` is checked and deployed automatically by GitHub Actions.
