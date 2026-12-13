<?php

/**
 * Saved games: the player's tasks, points ledger and campaign, stored as one
 * JSON document per user.
 *
 *   GET  /api/save   { data, version, updatedAt }
 *   POST /api/save   { data, version } -> { version, updatedAt }
 *   POST /api/save/reset   forget it (a new game)
 *
 * `version` is the version the client's data is based on (0 for the first
 * save). If another save happened in between (another device), the answer
 * is 409 with the current save instead of overwriting it.
 *
 * The browser settles the days (points, enemy turns) with the game engine.
 * The server cannot replay the game, but it limits what a save may claim:
 * the last settled day never goes back nor past the player's today, the
 * points balance grows by at most MAX_POINTS_PER_DAY per newly settled day
 * (plus what each newly won medal's project pays; a new campaign may start
 * with its setup's points, up to MAX_STARTING_POINTS), tasks, projects and
 * medals cannot be dated in the future, and the ceasefires of days already
 * settled cannot be added nor moved (only ended early).
 */

declare(strict_types=1);

/** Largest save accepted, in bytes (a busy campaign is well under 100 KB). */
const MAX_SAVE_BYTES = 1024 * 1024;
/** Clock difference tolerated on client timestamps (ms). */
const SKEW_MS = 5 * 60 * 1000;
/**
 * Most points one settled day can give: base 5 + 0.2 per province (a map
 * has fewer than 200 provinces) + completion bonus 5 (engine/config.js
 * POINTS), with room to spare.
 */
const MAX_POINTS_PER_DAY = 60;
/** Longest ceasefire, in days (engine/config.js CEASEFIRE). */
const CEASEFIRE_MAX_DAYS = 21;
/** Most action points a new campaign may start with (engine/config.js SETUP.points.max). */
const MAX_STARTING_POINTS = 100;
/** Points a completed project pays per severity point of its tasks (engine/config.js PROJECTS). */
const PROJECT_POINTS_PER_SEVERITY = 5;

/**
 * Points the medals new in this save may bring: for each, what its project
 * pays (PROJECT_POINTS_PER_SEVERITY × the severity of each of its tasks, as
 * the save holds them), no more than the medal claims.
 */
function new_medal_points(stdClass $data, ?stdClass $stored): int
{
    $known = [];
    foreach (is_array($stored->medals ?? null) ? $stored->medals : [] as $m) {
        if ($m instanceof stdClass && is_string($m->id ?? null)) $known[$m->id] = true;
    }
    $severities = [];
    foreach ($data->tasks as $task) {
        if (!$task instanceof stdClass || !is_string($task->projectId ?? null)) continue;
        $severity = is_int($task->severity ?? null) ? max(1, min(5, $task->severity)) : 1;
        $severities[$task->projectId] = ($severities[$task->projectId] ?? 0) + $severity;
    }
    $points = 0;
    foreach (is_array($data->medals ?? null) ? $data->medals : [] as $m) {
        if (!$m instanceof stdClass || !is_string($m->id ?? null) || isset($known[$m->id]) || !is_string($m->projectId ?? null)) continue;
        $known[$m->id] = true;
        $claimed = is_int($m->points ?? null) ? max(0, $m->points) : 0;
        $points += min($claimed, PROJECT_POINTS_PER_SEVERITY * ($severities[$m->projectId] ?? 0));
    }
    return $points;
}

/**
 * The points a save may start a campaign with: when it brings a campaign the
 * stored save does not have (a new game), the starting points chosen in its
 * setup (`campaign.setup.points`), at most MAX_STARTING_POINTS; else 0.
 */
function starting_points(stdClass $data, ?stdClass $stored): int
{
    if (($stored->campaign ?? null) instanceof stdClass) return 0;
    $points = $data->campaign->setup->points ?? null;
    if (!is_int($points) && !is_float($points)) return 0;
    return (int) max(0, min(MAX_STARTING_POINTS, $points));
}

/**
 * Check the shape of a saved game; returns an error message or null.
 * Saves are decoded as objects (stdClass), so that {} stays {} when saved.
 */
function validate_save(mixed $data): ?string
{
    if (!$data instanceof stdClass) return 'The save must be an object.';
    if (!is_array($data->tasks ?? null)) return 'tasks must be a list.';
    foreach (['projects', 'medals', 'ceasefires'] as $list) {
        if (property_exists($data, $list) && !is_array($data->$list)) return "$list must be a list.";
    }
    $ledger = $data->ledger ?? null;
    if (!$ledger instanceof stdClass || !is_int($ledger->balance ?? null) && !is_float($ledger->balance ?? null)) {
        return 'ledger.balance must be a number.';
    }
    $settled = $ledger->settledThrough ?? null;
    if ($settled !== null && !(is_string($settled) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $settled))) {
        return 'ledger.settledThrough must be a date or null.';
    }
    $campaign = property_exists($data, 'campaign') ? $data->campaign : false;
    if ($campaign !== null && (!$campaign instanceof stdClass || !is_array($campaign->units ?? null) || !is_string($campaign->seed ?? null))) {
        return 'campaign must be null or have a seed and units.';
    }
    if (isset($data->timeZone) && !is_string($data->timeZone)) return 'timeZone must be a string.';
    // The onboarding tour's progress (engine/tutorial.js)
    if (isset($data->tutorial) && !$data->tutorial instanceof stdClass) return 'tutorial must be an object.';
    return null;
}

/** The player's date today ("YYYY-MM-DD"), in their time zone (UTC if unknown). */
function player_today(?string $timeZone, int $nowMs): string
{
    try {
        $zone = new DateTimeZone($timeZone ?: 'UTC');
    } catch (Exception) {
        $zone = new DateTimeZone('UTC');
    }
    return (new DateTimeImmutable('@' . intdiv($nowMs, 1000)))->setTimezone($zone)->format('Y-m-d');
}

/** Whole days from date $a to date $b ("YYYY-MM-DD"). */
function days_between(string $a, string $b): int
{
    return (int) round((strtotime("$b 12:00 UTC") - strtotime("$a 12:00 UTC")) / 86400);
}

/**
 * Bring a save sent by a client within what the game allows (see the file
 * comment). $stored is the current save, or null for a first save.
 */
function guard_save(stdClass $data, ?stdClass $stored, int $nowMs): stdClass
{
    $data = clone $data;
    $limit = $nowMs + SKEW_MS;
    $nowIso = gmdate('Y-m-d\TH:i:s', intdiv($nowMs, 1000)) . sprintf('.%03dZ', $nowMs % 1000);
    $notFuture = function (mixed $iso) use ($limit, $nowIso) {
        if (!is_string($iso)) return $iso;
        $t = strtotime($iso);
        return $t !== false && $t * 1000 > $limit ? $nowIso : $iso;
    };
    $data->tasks = array_map(function ($task) use ($notFuture) {
        if (!$task instanceof stdClass) return $task;
        $task = clone $task;
        if (property_exists($task, 'createdAt')) $task->createdAt = $notFuture($task->createdAt);
        if (isset($task->completedAt)) $task->completedAt = $notFuture($task->completedAt);
        return $task;
    }, $data->tasks);
    // Projects cannot be dated in the future either (nor their medals)
    if (is_array($data->projects ?? null)) {
        $data->projects = array_map(function ($project) use ($notFuture) {
            if (!$project instanceof stdClass) return $project;
            $project = clone $project;
            if (property_exists($project, 'createdAt')) $project->createdAt = $notFuture($project->createdAt);
            if (isset($project->completedAt)) $project->completedAt = $notFuture($project->completedAt);
            return $project;
        }, $data->projects);
    }
    if (is_array($data->medals ?? null)) {
        $today = player_today($data->timeZone ?? null, $nowMs);
        $data->medals = array_values(array_filter(
            $data->medals,
            fn ($medal) => !$medal instanceof stdClass || !is_string($medal->awardedOn ?? null) || $medal->awardedOn <= $today,
        ));
    }

    // The last settled day: never back, never past today (the browser
    // settles up to yesterday; today allows for a clock running ahead)
    $today = player_today($data->timeZone ?? null, $nowMs);
    $before = $stored->ledger->settledThrough ?? null;
    $claimed = $data->ledger->settledThrough ?? null;
    if ($claimed !== null && $claimed > $today) $claimed = $today;
    if ($before !== null && ($claimed === null || $claimed < $before)) $claimed = $before;

    // Points: a new game starts from zero, or from its campaign's starting
    // points; afterwards they grow only with newly settled days and newly
    // completed projects (spending lowers them, any amount)
    $newDays = $before !== null && $claimed !== null ? max(0, days_between($before, $claimed)) : 0;
    $max = $stored === null ? 0 : ($stored->ledger->balance ?? 0) + MAX_POINTS_PER_DAY * $newDays + new_medal_points($data, $stored);
    $max = max($max, starting_points($data, $stored));

    $data->ledger = (object) ['balance' => min($data->ledger->balance, $max), 'settledThrough' => $claimed];

    if (property_exists($data, 'ceasefires') || is_array($stored->ceasefires ?? null)) {
        $data->ceasefires = guard_ceasefires(
            is_array($data->ceasefires ?? null) ? $data->ceasefires : [],
            is_array($stored->ceasefires ?? null) ? $stored->ceasefires : [],
            $before,
            $today,
        );
    }
    return $data;
}

/** Whether $c is a well-formed ceasefire: { from, to, shifted } with to on or after from. */
function is_ceasefire(mixed $c): bool
{
    $date = fn ($d) => is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d);
    return $c instanceof stdClass && $date($c->from ?? null) && $date($c->to ?? null) && $c->to >= $c->from && is_array($c->shifted ?? []);
}

/**
 * The ceasefires a save may keep. Those over days already settled (up to
 * $before) stay as stored: they may only end earlier, never before $before.
 * The others are the client's, if no longer than CEASEFIRE_MAX_DAYS and
 * already stored or starting no earlier than the player's $today.
 * @param stdClass[] $sent
 * @param stdClass[] $stored
 * @return stdClass[]
 */
function guard_ceasefires(array $sent, array $stored, ?string $before, string $today): array
{
    $sent = array_values(array_filter($sent, 'is_ceasefire'));
    if ($before === null) $stored = [];
    $kept = [];
    foreach (array_filter($stored, 'is_ceasefire') as $old) {
        if ($old->from > $before) continue;
        $to = min($old->to, $before);
        foreach ($sent as $new) {
            if ($new->from === $old->from) $to = max($to, min($new->to, $old->to));
        }
        $kept[] = (object) ['from' => $old->from, 'to' => $to, 'shifted' => $old->shifted ?? []];
    }
    $known = array_map(fn ($c) => $c->from ?? null, $stored);
    foreach ($sent as $new) {
        if ($before !== null && $new->from <= $before) continue;
        if ($new->from < $today && !in_array($new->from, $known, true)) continue;
        if (days_between($new->from, $new->to) + 1 > CEASEFIRE_MAX_DAYS) continue;
        $kept[] = (object) ['from' => $new->from, 'to' => $new->to, 'shifted' => array_values(array_filter($new->shifted ?? [], 'is_string'))];
    }
    return $kept;
}

function save_row(PDO $db, int $userId): ?array
{
    return db_row($db, 'SELECT data, version, updated_at AS updatedAt FROM saves WHERE user_id = ?', [$userId]);
}

function save_view(?array $row): array
{
    return $row
        ? ['data' => json_decode($row['data']), 'version' => (int) $row['version'], 'updatedAt' => $row['updatedAt']]
        : ['data' => null, 'version' => 0, 'updatedAt' => null];
}

function save_load(PDO $db, array $config): never
{
    $user = require_user($db, $config);
    json_response(200, save_view(save_row($db, (int) $user['id'])));
}

/** Forget the user's saved game: their next load starts a new game (from version 0). */
function save_reset(PDO $db, array $config): never
{
    $user = require_user($db, $config);
    db_run($db, 'DELETE FROM saves WHERE user_id = ?', [(int) $user['id']]);
    json_response(204);
}

function save_store(PDO $db, array $config): never
{
    $user = require_user($db, $config);
    $userId = (int) $user['id'];
    $body = json_body(MAX_SAVE_BYTES + 64 * 1024, false);
    $version = $body->version ?? null;
    if (!is_int($version) || $version < 0) json_response(400, ['error' => 'version must be a whole number.']);
    $data = $body->data ?? null;
    $invalid = validate_save($data);
    if ($invalid) json_response(400, ['error' => $invalid]);

    $result = db_transaction($db, function () use ($db, $userId, $data, $version) {
        $row = save_row($db, $userId);
        $current = $row ? (int) $row['version'] : 0;
        if ($current !== $version) return ['conflict' => true];
        $json = json_encode(
            guard_save($data, $row ? json_decode($row['data']) : null, now_ms()),
            JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION,
        );
        if (strlen($json) > MAX_SAVE_BYTES) return ['tooLarge' => true];
        if ($row) {
            db_run($db, "UPDATE saves SET data = ?, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?", [
                $json,
                $userId,
            ]);
        } else {
            db_run($db, 'INSERT INTO saves (user_id, data, version) VALUES (?, ?, 1)', [$userId, $json]);
        }
        return save_row($db, $userId);
    });

    if (isset($result['conflict'])) {
        json_response(409, ['error' => 'Your game was saved elsewhere in the meantime.'] + save_view(save_row($db, $userId)));
    }
    if (isset($result['tooLarge'])) json_response(413, ['error' => 'This save is too large.']);
    json_response(200, ['version' => (int) $result['version'], 'updatedAt' => $result['updatedAt']]);
}
